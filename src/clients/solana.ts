import type { DecodedSolanaSwap, SolanaPoolVerification } from '../types.js';

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

export const KNOWN_SOLANA_PROGRAMS: Record<string, string> = {
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: 'Raydium CLMM',
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': 'Raydium AMM v4',
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: 'Raydium CPMM',
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: 'Orca Whirlpool',
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: 'Meteora DLMM',
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: 'Meteora Dynamic Pools',
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: 'Meteora DAMM v2',
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: 'Jupiter Aggregator v6',
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: 'PumpSwap AMM',
  PhoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY: 'Phoenix DEX',
  '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P': 'Pump.fun Bonding Curve',
};

export function isValidSolanaAddress(address: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address.trim());
}

export function classifyDexPrograms(programIds: string[]): string {
  for (const id of programIds) {
    if (KNOWN_SOLANA_PROGRAMS[id]) {
      return KNOWN_SOLANA_PROGRAMS[id];
    }
  }
  return 'Solana DEX / Unknown';
}

/**
 * Pure parser that extracts a wallet's net swap (tokenIn -> tokenOut) from a
 * Solana `getParsedTransaction` JSON response using exact SPL token balance deltas
 * plus net native SOL lamport delta (adjusted for transaction fee).
 */
export function decodeSwapFromParsedTx(
  tx: any,
  walletAddress: string,
  signature: string
): DecodedSolanaSwap | null {
  if (!tx || !tx.meta || tx.meta.err) return null;

  const accountKeys: string[] = (tx.transaction?.message?.accountKeys ?? []).map((k: any) =>
    typeof k === 'string' ? k : String(k?.pubkey ?? '')
  );
  const walletIndex = accountKeys.indexOf(walletAddress);
  const feeLamports = Number(tx.meta.fee ?? 0);

  const deltas = new Map<string, number>();

  const preTokens: any[] = tx.meta.preTokenBalances ?? [];
  const postTokens: any[] = tx.meta.postTokenBalances ?? [];

  const preByKey = new Map<string, { mint: string; amount: number }>();
  for (const b of preTokens) {
    if (b?.owner !== walletAddress) continue;
    const key = `${b.accountIndex}:${b.mint}`;
    const amt = Number(b.uiTokenAmount?.uiAmountString ?? b.uiTokenAmount?.uiAmount ?? 0);
    preByKey.set(key, { mint: String(b.mint), amount: Number.isFinite(amt) ? amt : 0 });
  }

  const seenKeys = new Set<string>();
  for (const b of postTokens) {
    if (b?.owner !== walletAddress) continue;
    const key = `${b.accountIndex}:${b.mint}`;
    seenKeys.add(key);
    const postAmt = Number(b.uiTokenAmount?.uiAmountString ?? b.uiTokenAmount?.uiAmount ?? 0);
    const preAmt = preByKey.get(key)?.amount ?? 0;
    const diff = (Number.isFinite(postAmt) ? postAmt : 0) - preAmt;
    if (Math.abs(diff) > 1e-12) {
      const mint = String(b.mint);
      deltas.set(mint, (deltas.get(mint) ?? 0) + diff);
    }
  }

  for (const [key, entry] of preByKey.entries()) {
    if (seenKeys.has(key)) continue;
    if (Math.abs(entry.amount) > 1e-12) {
      deltas.set(entry.mint, (deltas.get(entry.mint) ?? 0) - entry.amount);
    }
  }

  // Native SOL change excluding network fee (only add if wallet did not exclusively move wrapped SOL)
  if (walletIndex >= 0 && Array.isArray(tx.meta.preBalances) && Array.isArray(tx.meta.postBalances)) {
    const preLamports = Number(tx.meta.preBalances[walletIndex] ?? 0);
    const postLamports = Number(tx.meta.postBalances[walletIndex] ?? 0);
    // Add fee back when wallet is fee payer (index 0)
    const feeAdjust = walletIndex === 0 ? feeLamports : 0;
    const solDiff = (postLamports - preLamports + feeAdjust) / 1e9;
    // Ignore tiny rent-only account creation noise (< 0.003 SOL)
    if (Math.abs(solDiff) > 0.003) {
      deltas.set(SOL_MINT, (deltas.get(SOL_MINT) ?? 0) + solDiff);
    }
  }

  const negatives: Array<{ mint: string; amount: number }> = [];
  const positives: Array<{ mint: string; amount: number }> = [];

  for (const [mint, diff] of deltas.entries()) {
    if (diff < -1e-9) negatives.push({ mint, amount: Math.abs(diff) });
    else if (diff > 1e-9) positives.push({ mint, amount: diff });
  }

  if (negatives.length === 0 || positives.length === 0) return null;

  // Pick largest magnitude outgoing and incoming leg
  negatives.sort((a, b) => b.amount - a.amount);
  positives.sort((a, b) => b.amount - a.amount);

  if (negatives[0].mint === positives[0].mint) return null;

  const programIdSet = new Set<string>();
  for (const ix of tx.transaction?.message?.instructions ?? []) {
    if (ix?.programId) programIdSet.add(String(ix.programId));
  }
  for (const inner of tx.meta.innerInstructions ?? []) {
    for (const ix of inner?.instructions ?? []) {
      if (ix?.programId) programIdSet.add(String(ix.programId));
    }
  }

  const programIds = [...programIdSet];
  const dexLabel = classifyDexPrograms(programIds);

  return {
    signature,
    slot: Number(tx.slot ?? 0),
    blockTime: Number(tx.blockTime ?? 0),
    dexLabel,
    programIds,
    tokenInMint: negatives[0].mint,
    tokenInAmount: negatives[0].amount,
    tokenOutMint: positives[0].mint,
    tokenOutAmount: positives[0].amount,
    feeLamports,
  };
}

export class SolanaRpcClient {
  private readonly rpcUrl: string;

  constructor(rpcUrl?: string) {
    this.rpcUrl = (rpcUrl ?? process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com').trim();
  }

  getRpcUrl(): string {
    return this.rpcUrl;
  }

  private async rpcCall<T>(method: string, params: unknown[] = []): Promise<T> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(this.rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 429 && attempt < 2) {
        await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        continue;
      }
      if (!res.ok) {
        lastError = new Error(`Solana RPC HTTP ${res.status}`);
        continue;
      }
      const json: any = await res.json();
      if (json?.error) {
        if (json.error.code === 429 && attempt < 2) {
          await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
          continue;
        }
        throw new Error(`Solana RPC error (${json.error.code}): ${json.error.message}`);
      }
      return json.result as T;
    }
    throw lastError ?? new Error('Solana RPC request failed');
  }

  async getSlot(): Promise<number> {
    return this.rpcCall<number>('getSlot');
  }

  async verifyPoolAccount(poolAddress: string): Promise<SolanaPoolVerification> {
    if (!isValidSolanaAddress(poolAddress)) {
      return {
        verifiedOnChain: false,
        slot: null,
        ownerProgram: null,
        protocolLabel: 'Invalid Solana address',
        lamports: null,
        dataLength: null,
        rpcUrl: this.rpcUrl,
        error: 'Address is not a valid base58 Solana public key',
      };
    }

    try {
      const result: any = await this.rpcCall('getAccountInfo', [
        poolAddress,
        { encoding: 'base64', dataSlice: { offset: 0, length: 0 } },
      ]);
      const slot = Number(result?.context?.slot ?? 0) || null;
      const value = result?.value;
      if (!value) {
        return {
          verifiedOnChain: false,
          slot,
          ownerProgram: null,
          protocolLabel: 'Account not found on Solana mainnet',
          lamports: null,
          dataLength: null,
          rpcUrl: this.rpcUrl,
        };
      }

      const ownerProgram = String(value.owner ?? '');
      const protocolLabel = KNOWN_SOLANA_PROGRAMS[ownerProgram] ?? `Program ${ownerProgram.slice(0, 8)}...`;

      return {
        verifiedOnChain: true,
        slot,
        ownerProgram,
        protocolLabel,
        lamports: Number(value.lamports ?? 0),
        dataLength: Number(value.space ?? 0),
        rpcUrl: this.rpcUrl,
      };
    } catch (err) {
      return {
        verifiedOnChain: false,
        slot: null,
        ownerProgram: null,
        protocolLabel: 'RPC lookup unavailable',
        lamports: null,
        dataLength: null,
        rpcUrl: this.rpcUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getWalletSwaps(walletAddress: string, limit = 12): Promise<{
    scannedSignatures: number;
    swaps: DecodedSolanaSwap[];
    notes: string[];
  }> {
    if (!isValidSolanaAddress(walletAddress)) {
      throw new Error('Invalid Solana wallet public key (expected base58 address).');
    }

    const clampedLimit = Math.max(1, Math.min(25, Math.round(limit)));
    const sigInfos = await this.rpcCall<Array<{ signature: string; err: unknown; blockTime: number | null }>>(
      'getSignaturesForAddress',
      [walletAddress, { limit: clampedLimit }]
    );

    const validSigs = (sigInfos ?? []).filter((s) => !s.err).map((s) => s.signature);
    const swaps: DecodedSolanaSwap[] = [];
    const notes: string[] = [];

    // Process gently in 2-tx batches to stay comfortably below public Solana RPC limits
    const batchSize = 2;
    for (let i = 0; i < validSigs.length; i += batchSize) {
      const batch = validSigs.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        batch.map(async (sig) => {
          try {
            const tx = await this.rpcCall<any>('getTransaction', [
              sig,
              { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' },
            ]);
            return decodeSwapFromParsedTx(tx, walletAddress, sig);
          } catch (err) {
            notes.push(
              `Skipped tx ${sig.slice(0, 10)}...: ${err instanceof Error ? err.message : String(err)}`
            );
            return null;
          }
        })
      );

      for (const decoded of batchResults) {
        if (decoded) swaps.push(decoded);
      }

      if (i + batchSize < validSigs.length) {
        await new Promise((r) => setTimeout(r, 420));
      }
    }

    return {
      scannedSignatures: validSigs.length,
      swaps,
      notes,
    };
  }
}

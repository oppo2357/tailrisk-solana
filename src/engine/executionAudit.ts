import { COINGECKO_ATTRIBUTION, CoinGeckoOnchainClient } from '../clients/coingecko.js';
import { SOL_MINT, SolanaRpcClient, USDC_MINT, USDT_MINT } from '../clients/solana.js';
import type {
  ApiTier,
  AuditedSwapRecord,
  OhlcvCandle,
  WalletExecutionAuditResult,
} from '../types.js';

const STABLE_MINTS = new Set([USDC_MINT, USDT_MINT]);

function findClosestCandle(candles: OhlcvCandle[], targetUnixSec: number): OhlcvCandle | null {
  if (candles.length === 0) return null;
  let best = candles[0];
  let bestDiff = Math.abs(candles[0].timestamp - targetUnixSec);
  for (const c of candles) {
    const diff = Math.abs(c.timestamp - targetUnixSec);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c;
    }
  }
  return best;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

/**
 * Pure execution slippage math:
 * - On a BUY of base token: paying MORE than marketRefPrice is positive slippage (cost to trader).
 * - On a SELL of base token: receiving LESS than marketRefPrice is positive slippage (cost to trader).
 */
export function computeExecutionSlippage(
  side: 'buy' | 'sell',
  realizedPriceUsd: number,
  marketRefPriceUsd: number,
  notionalUsd: number
): { slippageBps: number; hiddenCostUsd: number } {
  if (!(marketRefPriceUsd > 0) || !(realizedPriceUsd > 0) || !(notionalUsd > 0)) {
    return { slippageBps: 0, hiddenCostUsd: 0 };
  }
  const rawSlipFraction =
    side === 'buy'
      ? (realizedPriceUsd - marketRefPriceUsd) / marketRefPriceUsd
      : (marketRefPriceUsd - realizedPriceUsd) / marketRefPriceUsd;

  // Clamp extreme outlier artifacts caused by multi-hop or dust accounts
  const clamped = Math.max(-0.5, Math.min(0.5, rawSlipFraction));
  return {
    slippageBps: clamped * 10_000,
    hiddenCostUsd: notionalUsd * clamped,
  };
}

export async function auditSolanaWalletExecution(
  walletAddress: string,
  cg: CoinGeckoOnchainClient,
  solana: SolanaRpcClient,
  opts?: { limit?: number; apiKey?: string; tier?: ApiTier }
): Promise<WalletExecutionAuditResult> {
  const limit = Math.max(3, Math.min(20, Math.round(opts?.limit ?? 12)));
  const cgOpts = { apiKey: opts?.apiKey, tier: opts?.tier };

  const { scannedSignatures, swaps, notes } = await solana.getWalletSwaps(walletAddress, limit);

  // Collect all unique mints across decoded swaps
  const allMints = new Set<string>([SOL_MINT]);
  for (const s of swaps) {
    allMints.add(s.tokenInMint);
    allMints.add(s.tokenOutMint);
  }

  const spotPrices = await cg.getSimpleTokenPrices([...allMints], 'solana', cgOpts).catch(() => ({} as Record<string, number>));
  const solPriceUsd = spotPrices[SOL_MINT] ?? 100;

  // Cache top pool and OHLCV per non-stable token mint
  const topPoolCache = new Map<string, { address: string; symbol: string } | null>();
  const ohlcvCache = new Map<string, { source: 'coingecko_1m_ohlcv' | 'coingecko_1h_ohlcv'; candles: OhlcvCandle[] }>();

  const auditedSwaps: AuditedSwapRecord[] = [];
  const nowSec = Math.floor(Date.now() / 1000);

  for (const s of swaps) {
    const inIsStable = STABLE_MINTS.has(s.tokenInMint);
    const outIsStable = STABLE_MINTS.has(s.tokenOutMint);
    const inIsSol = s.tokenInMint === SOL_MINT;
    const outIsSol = s.tokenOutMint === SOL_MINT;

    // Identify the "target" base token vs quote token
    let side: 'buy' | 'sell';
    let targetMint: string;
    let targetAmount: number;
    let quoteMint: string;
    let quoteAmount: number;

    if (inIsStable || (inIsSol && !outIsStable)) {
      side = 'buy';
      targetMint = s.tokenOutMint;
      targetAmount = s.tokenOutAmount;
      quoteMint = s.tokenInMint;
      quoteAmount = s.tokenInAmount;
    } else {
      side = 'sell';
      targetMint = s.tokenInMint;
      targetAmount = s.tokenInAmount;
      quoteMint = s.tokenOutMint;
      quoteAmount = s.tokenOutAmount;
    }

    const quotePriceUsd = STABLE_MINTS.has(quoteMint)
      ? 1
      : quoteMint === SOL_MINT
        ? solPriceUsd
        : spotPrices[quoteMint] ?? 0;

    if (!(quotePriceUsd > 0) || !(targetAmount > 0)) {
      notes.push(`Skipped swap ${s.signature.slice(0, 10)}...: quote token ${quoteMint.slice(0, 6)} has no USD reference.`);
      continue;
    }

    const notionalUsd = quoteAmount * quotePriceUsd;
    if (notionalUsd < 0.05) continue;

    const realizedPriceUsd = notionalUsd / targetAmount;

    // Find primary Solana pool on CoinGecko for the target token
    if (!topPoolCache.has(targetMint)) {
      try {
        const pools = await cg.getTokenPools(targetMint, 'solana', 1, cgOpts);
        const healthy = pools.find(
          (p) =>
            p.baseTokenAddress === targetMint &&
            !p.anomalies.some((a) => a.code === 'INFLATED_RESERVE_SUSPECT')
        ) ?? pools.find((p) => p.baseTokenAddress === targetMint) ?? pools[0];
        topPoolCache.set(
          targetMint,
          healthy ? { address: healthy.address, symbol: healthy.baseSymbol } : null
        );
      } catch {
        topPoolCache.set(targetMint, null);
      }
    }

    const poolInfo = topPoolCache.get(targetMint);
    let marketRefPriceUsd = spotPrices[targetMint] ?? 0;
    let marketRefSource: 'coingecko_1m_ohlcv' | 'coingecko_1h_ohlcv' | 'coingecko_spot' = 'coingecko_spot';

    if (poolInfo && s.blockTime > 0) {
      const ageHours = (nowSec - s.blockTime) / 3600;
      const timeframe: 'minute' | 'hour' = ageHours <= 6 ? 'minute' : 'hour';
      const cacheKey = `${poolInfo.address}:${timeframe}:${Math.floor(s.blockTime / (timeframe === 'minute' ? 3600 : 86400))}`;

      if (!ohlcvCache.has(cacheKey)) {
        try {
          const beforeTs = s.blockTime + (timeframe === 'minute' ? 600 : 7200);
          const { candles } = await cg.getPoolOhlcv(
            poolInfo.address,
            timeframe,
            1,
            60,
            beforeTs,
            'solana',
            cgOpts
          );
          ohlcvCache.set(cacheKey, {
            source: timeframe === 'minute' ? 'coingecko_1m_ohlcv' : 'coingecko_1h_ohlcv',
            candles,
          });
        } catch {
          ohlcvCache.set(cacheKey, {
            source: timeframe === 'minute' ? 'coingecko_1m_ohlcv' : 'coingecko_1h_ohlcv',
            candles: [],
          });
        }
      }

      const cachedOhlcv = ohlcvCache.get(cacheKey);
      const match = cachedOhlcv ? findClosestCandle(cachedOhlcv.candles, s.blockTime) : null;
      if (match && match.close > 0) {
        // Typical VWAP proxy for the exact minute/hour candle: (H + L + C) / 3
        marketRefPriceUsd = (match.high + match.low + match.close) / 3;
        marketRefSource = cachedOhlcv!.source;
      }
    }

    if (!(marketRefPriceUsd > 0)) {
      notes.push(`No CoinGecko price benchmark available for mint ${targetMint.slice(0, 8)}...`);
      continue;
    }

    const { slippageBps, hiddenCostUsd } = computeExecutionSlippage(
      side,
      realizedPriceUsd,
      marketRefPriceUsd,
      notionalUsd
    );

    const networkFeeSol = s.feeLamports / 1e9;
    const networkFeeUsd = networkFeeSol * solPriceUsd;

    const quoteSymbol =
      quoteMint === USDC_MINT
        ? 'USDC'
        : quoteMint === USDT_MINT
          ? 'USDT'
          : quoteMint === SOL_MINT
            ? 'SOL'
            : quoteMint.slice(0, 5);
    const targetSymbol =
      targetMint === SOL_MINT
        ? 'SOL'
        : poolInfo?.symbol ?? targetMint.slice(0, 5);

    auditedSwaps.push({
      signature: s.signature,
      blockTime: s.blockTime,
      isoTime: s.blockTime > 0 ? new Date(s.blockTime * 1000).toISOString() : '',
      dexLabel: s.dexLabel,
      pairLabel: `${targetSymbol} / ${quoteSymbol}`,
      poolAddress: poolInfo?.address ?? '',
      side,
      tokenInSymbol: side === 'buy' ? quoteSymbol : targetSymbol,
      tokenInAmount: s.tokenInAmount,
      tokenOutSymbol: side === 'buy' ? targetSymbol : quoteSymbol,
      tokenOutAmount: s.tokenOutAmount,
      notionalUsd,
      realizedPriceUsd,
      marketRefPriceUsd,
      marketRefSource,
      slippageBps,
      hiddenCostUsd,
      networkFeeSol,
      networkFeeUsd,
    });
  }

  // Aggregate summary & per-DEX scorecard
  const totalNotionalUsd = auditedSwaps.reduce((a, x) => a + x.notionalUsd, 0);
  const totalHiddenSlippageUsd = auditedSwaps.reduce((a, x) => a + x.hiddenCostUsd, 0);
  const totalNetworkFeesUsd = auditedSwaps.reduce((a, x) => a + x.networkFeeUsd, 0);
  const totalExecutionDragUsd = totalHiddenSlippageUsd + totalNetworkFeesUsd;

  const slipList = auditedSwaps.map((x) => x.slippageBps);
  const volumeWeightedAvgSlippageBps =
    totalNotionalUsd > 0 ? (totalHiddenSlippageUsd / totalNotionalUsd) * 10_000 : 0;

  const dexMap = new Map<
    string,
    { swapCount: number; notionalUsd: number; totalHiddenCostUsd: number }
  >();
  for (const sw of auditedSwaps) {
    const cur = dexMap.get(sw.dexLabel) ?? { swapCount: 0, notionalUsd: 0, totalHiddenCostUsd: 0 };
    cur.swapCount++;
    cur.notionalUsd += sw.notionalUsd;
    cur.totalHiddenCostUsd += sw.hiddenCostUsd;
    dexMap.set(sw.dexLabel, cur);
  }

  const byDex = [...dexMap.entries()]
    .map(([dexLabel, agg]) => ({
      dexLabel,
      swapCount: agg.swapCount,
      notionalUsd: agg.notionalUsd,
      avgSlippageBps: agg.notionalUsd > 0 ? (agg.totalHiddenCostUsd / agg.notionalUsd) * 10_000 : 0,
      totalHiddenCostUsd: agg.totalHiddenCostUsd,
    }))
    .sort((a, b) => b.notionalUsd - a.notionalUsd);

  return {
    walletAddress,
    rpcUrl: solana.getRpcUrl(),
    scannedSignatures,
    decodedSwaps: swaps.length,
    auditedSwaps: auditedSwaps.length,
    solPriceUsd,
    summary: {
      totalNotionalUsd,
      totalHiddenSlippageUsd,
      totalNetworkFeesUsd,
      totalExecutionDragUsd,
      volumeWeightedAvgSlippageBps,
      medianSlippageBps: median(slipList),
      worstFillSlippageBps: slipList.length > 0 ? Math.max(...slipList) : null,
      bestFillSlippageBps: slipList.length > 0 ? Math.min(...slipList) : null,
    },
    byDex,
    swaps: auditedSwaps,
    notes,
    attribution: COINGECKO_ATTRIBUTION,
  };
}

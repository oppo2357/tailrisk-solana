#!/usr/bin/env node
import { CoinGeckoOnchainClient } from './clients/coingecko.js';
import { SOL_MINT, SolanaRpcClient } from './clients/solana.js';
import { simulateClmmBacktest } from './engine/clmm.js';
import { runDexStrategyBacktest } from './engine/backtest.js';
import { auditSolanaWalletExecution } from './engine/executionAudit.js';
import { fetchLiveSolanaRwaMonitor } from './engine/rwaMonitor.js';
import type { StrategyName } from './types.js';

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const command = argv[0] ?? 'help';
  const flags: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = 'true';
      }
    }
  }
  return { command, flags };
}

function printHelp(): void {
  console.log(`TailRisk Solana Quant CLI — Data by CoinGecko API + Solana RPC

Usage:
  npm run cli -- lp --pool <address> [--capital 10000] [--lower -15] [--upper 15] [--timeframe hour] [--limit 168]
  npm run cli -- backtest --pool <address> [--strategy ema_crossover|mean_reversion_zscore|donchian_breakout|vol_targeted_momentum] [--capital 10000] [--size 0.5] [--limit 240]
  npm run cli -- audit --wallet <solana_pubkey> [--limit 10]
  npm run cli -- rwa [--symbols NVDAx,TSLAx,CRCLx]
`);
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const cg = new CoinGeckoOnchainClient();
  const solana = new SolanaRpcClient();

  if (command === 'lp') {
    const poolAddr = flags.pool ?? 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
    const timeframe = (flags.timeframe === 'minute' || flags.timeframe === 'day' ? flags.timeframe : 'hour') as
      | 'minute'
      | 'hour'
      | 'day';
    const limit = Number(flags.limit ?? 168);
    const [pool, ohlcv, verify] = await Promise.all([
      cg.getPool(poolAddr),
      cg.getPoolOhlcv(poolAddr, timeframe, 1, limit),
      solana.verifyPoolAccount(poolAddr),
    ]);
    const res = simulateClmmBacktest(
      ohlcv.candles,
      pool,
      {
        capitalUsd: Number(flags.capital ?? 10_000),
        rangeLowerPct: Number(flags.lower ?? -15),
        rangeUpperPct: Number(flags.upper ?? 15),
      },
      verify
    );
    console.log(JSON.stringify({ pool: res.pool.name, dex: res.pool.dexId, onChain: res.onChainVerification, assumptions: res.assumptions, metrics: res.metrics, attribution: res.attribution }, null, 2));
    return;
  }

  if (command === 'backtest') {
    const poolAddr = flags.pool ?? 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
    const strategy = (flags.strategy ?? 'ema_crossover') as StrategyName;
    const limit = Number(flags.limit ?? 240);
    const [pool, ohlcv, solPrices] = await Promise.all([
      cg.getPool(poolAddr),
      cg.getPoolOhlcv(poolAddr, 'hour', 1, limit),
      cg.getSimpleTokenPrices([SOL_MINT]).catch(() => ({} as Record<string, number>)),
    ]);
    const res = runDexStrategyBacktest(ohlcv.candles, pool, {
      strategy,
      capitalUsd: Number(flags.capital ?? 10_000),
      positionSizeFraction: Number(flags.size ?? 0.5),
      priorityFeeSol: Number(flags.priority ?? 0.0005),
      solPriceUsd: solPrices[SOL_MINT] ?? 100,
      effectiveDepthFraction: 0.5,
    });
    console.log(JSON.stringify({ pool: res.pool.name, assumptions: res.assumptions, survivorship: res.survivorshipDiagnostics, metrics: res.metrics, attribution: res.attribution }, null, 2));
    return;
  }

  if (command === 'audit') {
    const wallet = flags.wallet;
    if (!wallet) {
      console.error('Error: --wallet <solana_pubkey> is required.');
      process.exit(1);
    }
    const res = await auditSolanaWalletExecution(wallet, cg, solana, { limit: Number(flags.limit ?? 10) });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'rwa') {
    const symbols = flags.symbols ? flags.symbols.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const res = await fetchLiveSolanaRwaMonitor(cg, { queries: symbols });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  printHelp();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

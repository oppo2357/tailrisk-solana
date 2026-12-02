import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCandleRangeOverlap,
  computeClmmLiquidity,
  evaluateClmmPositionAtPrice,
  simulateClmmBacktest,
} from '../src/engine/clmm.js';
import { estimateAmmSlippageBps, runDexStrategyBacktest } from '../src/engine/backtest.js';
import { computeExecutionSlippage } from '../src/engine/executionAudit.js';
import { buildRwaMonitorFromPools } from '../src/engine/rwaMonitor.js';
import { detectPoolAnomalies, inferPoolFeeRate } from '../src/clients/coingecko.js';
import { decodeSwapFromParsedTx, SOL_MINT, USDC_MINT } from '../src/clients/solana.js';
import type { OhlcvCandle, PoolSummary } from '../src/types.js';

function makeMockPool(overrides: Partial<PoolSummary> = {}): PoolSummary {
  return {
    id: 'solana_testpool',
    address: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
    name: 'SOL / USDC 0.04%',
    dexId: 'orca',
    baseSymbol: 'SOL',
    quoteSymbol: 'USDC',
    baseTokenAddress: SOL_MINT,
    quoteTokenAddress: USDC_MINT,
    basePriceUsd: 100,
    quotePriceUsd: 1,
    reserveUsd: 10_000_000,
    volume24hUsd: 25_000_000,
    priceChange24hPct: 2.5,
    txBuys24h: 1200,
    txSells24h: 1100,
    poolCreatedAt: '2024-01-01T00:00:00Z',
    inferredFeeRate: 0.0004,
    inferredFeeSource: 'pool_name',
    turnoverRatio24h: 2.5,
    anomalies: [],
    ...overrides,
  };
}

describe('CLMM Concentrated Liquidity Math', () => {
  it('matches exact textbook v2 Impermanent Loss (-5.719%) on a 2x price move for wide range', () => {
    const p0 = 100;
    const capital = 10_000;
    // Ultra-wide range approximates full-range v2 AMM
    const liq = computeClmmLiquidity(capital, p0, 1e-6, 1e9);
    const atEntry = evaluateClmmPositionAtPrice(liq.liquidityL, 1e-6, 1e9, p0);
    assert.ok(Math.abs(atEntry.lpValueUsd - capital) < 1e-4);

    const p2 = 200;
    const at2x = evaluateClmmPositionAtPrice(liq.liquidityL, 1e-6, 1e9, p2);
    const hodl2x = liq.initialBaseQty * p2 + liq.initialQuoteQty;
    const ilPct = ((at2x.lpValueUsd - hodl2x) / hodl2x) * 100;
    // Exact Uniswap v2 IL at k=2: 2*sqrt(2)/(1+2) - 1 = -5.7190958%
    assert.ok(Math.abs(ilPct - -5.7191) < 0.01, `Expected ~-5.7191%, got ${ilPct}`);
  });

  it('produces zero IL at entry price and converts to 100% quote above upper bound / 100% base below lower bound', () => {
    const liq = computeClmmLiquidity(10_000, 100, 85, 115);
    assert.ok(liq.capitalEfficiencyMultiplier > 10, '±15% CLMM range should give >10x capital efficiency');

    const atEntry = evaluateClmmPositionAtPrice(liq.liquidityL, 85, 115, 100);
    assert.ok(Math.abs(atEntry.lpValueUsd - 10_000) < 1e-6);

    const above = evaluateClmmPositionAtPrice(liq.liquidityL, 85, 115, 150);
    assert.equal(above.baseQty, 0);
    assert.equal(above.side, 'above_range_100pct_quote');
    assert.equal(above.inRange, false);

    const below = evaluateClmmPositionAtPrice(liq.liquidityL, 85, 115, 50);
    assert.equal(below.quoteQty, 0);
    assert.equal(below.side, 'below_range_100pct_base');
    assert.equal(below.inRange, false);
  });

  it('computes accurate candle range overlap fractions', () => {
    assert.equal(computeCandleRangeOverlap(90, 110, 85, 115), 1);
    assert.equal(computeCandleRangeOverlap(50, 80, 85, 115), 0);
    assert.ok(Math.abs(computeCandleRangeOverlap(80, 100, 90, 110) - 0.5) < 1e-9);
  });

  it('accrues zero fees while out of range and positive fees while in range', () => {
    const pool = makeMockPool();
    const outOfRangeCandles: OhlcvCandle[] = [
      { timestamp: 1_700_000_000, open: 100, high: 100, low: 100, close: 100, volumeUsd: 0 },
      { timestamp: 1_700_003_600, open: 140, high: 150, low: 130, close: 145, volumeUsd: 5_000_000 },
      { timestamp: 1_700_007_200, open: 145, high: 155, low: 135, close: 150, volumeUsd: 5_000_000 },
    ];
    const simOut = simulateClmmBacktest(outOfRangeCandles, pool, {
      capitalUsd: 10_000,
      rangeLowerPct: -10,
      rangeUpperPct: 10,
    });
    assert.equal(simOut.metrics.cumulativeFeesUsd, 0);
    assert.equal(simOut.metrics.endedInRange, false);
    assert.ok(simOut.metrics.impermanentLossUsd < 0);

    const inRangeCandles: OhlcvCandle[] = [
      { timestamp: 1_700_000_000, open: 100, high: 102, low: 98, close: 100, volumeUsd: 2_000_000 },
      { timestamp: 1_700_003_600, open: 100, high: 103, low: 97, close: 101, volumeUsd: 2_000_000 },
      { timestamp: 1_700_007_200, open: 101, high: 102, low: 99, close: 100, volumeUsd: 2_000_000 },
    ];
    const simIn = simulateClmmBacktest(inRangeCandles, pool, {
      capitalUsd: 10_000,
      rangeLowerPct: -10,
      rangeUpperPct: 10,
    });
    assert.ok(simIn.metrics.cumulativeFeesUsd > 0);
    assert.equal(simIn.metrics.timeInRangePct, 100);
    assert.ok(simIn.metrics.netVsHodlUsd > 0);
  });
});

describe('Pool Anomaly Detection & Fee Parsing', () => {
  it('parses fee tiers from pool names and falls back to DEX defaults', () => {
    assert.deepEqual(inferPoolFeeRate('SOL / USDC 0.04%', 'orca'), {
      feeRate: 0.0004,
      source: 'pool_name',
    });
    assert.deepEqual(inferPoolFeeRate('NVDAx / USDC', 'raydium-clmm'), {
      feeRate: 0.0025,
      source: 'dex_default',
    });
  });

  it('flags inflated-reserve spoofed pools and dead pools', () => {
    const spoofed = detectPoolAnomalies({
      reserveUsd: 2_300_000_000,
      volume24hUsd: 1_700_000,
      txBuys24h: 500,
      txSells24h: 500,
      inferredFeeSource: 'dex_default',
    });
    assert.ok(spoofed.some((a) => a.code === 'INFLATED_RESERVE_SUSPECT'));

    const dead = detectPoolAnomalies({
      reserveUsd: 800,
      volume24hUsd: 120,
      txBuys24h: 2,
      txSells24h: 3,
      inferredFeeSource: 'pool_name',
    });
    assert.ok(dead.some((a) => a.code === 'DEAD_OR_COLLAPSED_POOL'));
  });
});

describe('Survivorship-Bias-Free DEX Backtester', () => {
  it('scales AMM slippage monotonically with clip size and flags dead/rugged pools', () => {
    const s1 = estimateAmmSlippageBps(1_000, 100_000);
    const s2 = estimateAmmSlippageBps(10_000, 100_000);
    assert.ok(s2 > s1 * 5);

    // Construct a synthetic rally followed by a 95% rug collapse
    const candles: OhlcvCandle[] = [];
    for (let i = 0; i < 60; i++) {
      let price = 1.0;
      if (i < 25) price = 1.0 + i * 0.04; // steady climb to 2.0
      else if (i < 35) price = 2.0 - (i - 25) * 0.19; // collapse to 0.1
      else price = 0.08;
      candles.push({
        timestamp: 1_700_000_000 + i * 3600,
        open: price,
        high: price * 1.02,
        low: price * 0.98,
        close: price,
        volumeUsd: i >= 35 ? 0 : 10_000,
      });
    }

    const ruggedPool = makeMockPool({
      name: 'RUG / SOL',
      reserveUsd: 4_000,
      volume24hUsd: 200,
      basePriceUsd: 0.08,
    });

    const bt = runDexStrategyBacktest(candles, ruggedPool, {
      strategy: 'ema_crossover',
      capitalUsd: 5_000,
      positionSizeFraction: 0.5,
      priorityFeeSol: 0.001,
      solPriceUsd: 100,
      effectiveDepthFraction: 0.5,
    });

    assert.equal(bt.survivorshipDiagnostics.liquidityCollapseDetected, true);
    assert.ok(bt.survivorshipDiagnostics.peakToTroughPriceCollapsePct > 90);
    assert.ok(bt.survivorshipDiagnostics.zeroVolumeCandles >= 20);
    assert.ok(bt.metrics.netFinalEquityUsd <= bt.metrics.grossFinalEquityUsd);
  });
});

describe('Solana Tx Swap Decoder & Execution Slippage Math', () => {
  it('decodes SPL + SOL balance deltas from a parsed Solana transaction', () => {
    const wallet = 'E3yE42dQZCmwzsGBCZfFYPU9SaQjT5uR4WATdXDcf6tu';
    const fakeParsedTx = {
      slot: 476423486,
      blockTime: 1796180400,
      transaction: {
        message: {
          accountKeys: [{ pubkey: wallet }],
          instructions: [{ programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4' }],
        },
      },
      meta: {
        err: null,
        fee: 5000,
        preBalances: [2_000_000_000],
        postBalances: [1_999_995_000],
        preTokenBalances: [
          { accountIndex: 1, owner: wallet, mint: USDC_MINT, uiTokenAmount: { uiAmountString: '1000' } },
          { accountIndex: 2, owner: wallet, mint: SOL_MINT, uiTokenAmount: { uiAmountString: '0' } },
        ],
        postTokenBalances: [
          { accountIndex: 1, owner: wallet, mint: USDC_MINT, uiTokenAmount: { uiAmountString: '200' } },
          { accountIndex: 2, owner: wallet, mint: SOL_MINT, uiTokenAmount: { uiAmountString: '10' } },
        ],
        innerInstructions: [],
      },
    };

    const decoded = decodeSwapFromParsedTx(fakeParsedTx, wallet, 'testSig123');
    assert.ok(decoded);
    assert.equal(decoded.dexLabel, 'Jupiter Aggregator v6');
    assert.equal(decoded.tokenInMint, USDC_MINT);
    assert.equal(decoded.tokenInAmount, 800);
    assert.equal(decoded.tokenOutMint, SOL_MINT);
    assert.equal(decoded.tokenOutAmount, 10);
  });

  it('computes signed execution slippage correctly for buys and sells', () => {
    // Bought at $101 when market was $100 -> +100 bps slippage cost ($10 on $1000)
    const buySlip = computeExecutionSlippage('buy', 101, 100, 1000);
    assert.ok(Math.abs(buySlip.slippageBps - 100) < 1e-6);
    assert.ok(Math.abs(buySlip.hiddenCostUsd - 10) < 1e-6);

    // Sold at $98.5 when market was $100 -> +150 bps slippage cost ($15 on $1000)
    const sellSlip = computeExecutionSlippage('sell', 98.5, 100, 1000);
    assert.ok(Math.abs(sellSlip.slippageBps - 150) < 1e-6);
    assert.ok(Math.abs(sellSlip.hiddenCostUsd - 15) < 1e-6);
  });

  it('aggregates RWA venues, filters non-equity base tokens, and ranks best execution venue for $10k clip', () => {
    const p1 = makeMockPool({
      address: 'pool1',
      name: 'NVDAx / USDC 0.25%',
      dexId: 'raydium-clmm',
      baseSymbol: 'NVDAx',
      basePriceUsd: 180.5,
      reserveUsd: 2_500_000,
      volume24hUsd: 4_000_000,
      inferredFeeRate: 0.0025,
    });
    const p2 = makeMockPool({
      address: 'pool2',
      name: 'NVDAx / USDC 0.04%',
      dexId: 'orca',
      baseSymbol: 'NVDAx',
      basePriceUsd: 180.1,
      reserveUsd: 3_000_000,
      volume24hUsd: 1_500_000,
      inferredFeeRate: 0.0004,
    });
    const memecoinNoise = makeMockPool({
      address: 'pool3',
      name: 'WARREN / NVDAx',
      dexId: 'raydium',
      baseSymbol: 'WARREN',
      basePriceUsd: 0.05,
      reserveUsd: 120_000,
      volume24hUsd: 500_000,
    });
    const rwa = buildRwaMonitorFromPools([p1, p2, memecoinNoise], ['NVDAx']);
    assert.equal(rwa.assetCount, 1);
    assert.equal(rwa.assets[0].symbol, 'NVDAx');
    assert.equal(rwa.assets[0].venues[0].dexId, 'orca');
    assert.ok(rwa.assets[0].venueSpreadBps > 20);
  });
});

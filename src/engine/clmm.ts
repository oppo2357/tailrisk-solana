import { COINGECKO_ATTRIBUTION } from '../clients/coingecko.js';
import type {
  ClmmSimulationParams,
  ClmmSimulationResult,
  ClmmTimelinePoint,
  OhlcvCandle,
  PoolSummary,
  SolanaPoolVerification,
} from '../types.js';

export interface ClmmLiquidityState {
  liquidityL: number;
  initialBaseQty: number;
  initialQuoteQty: number;
  capitalEfficiencyMultiplier: number;
}

/**
 * Exact Uniswap v3 / Raydium CLMM / Orca Whirlpool virtual liquidity L
 * for an initial deposit of `capitalUsd` at spot price `p0` over `[pMin, pMax]`.
 */
export function computeClmmLiquidity(
  capitalUsd: number,
  p0: number,
  pMin: number,
  pMax: number
): ClmmLiquidityState {
  if (!(capitalUsd > 0) || !(p0 > 0) || !(pMin > 0) || !(pMax > pMin)) {
    throw new Error('Invalid CLMM parameters: require capitalUsd > 0, p0 > 0, and 0 < pMin < pMax.');
  }

  const sqrtP0 = Math.sqrt(p0);
  const sqrtPa = Math.sqrt(pMin);
  const sqrtPb = Math.sqrt(pMax);

  let liquidityL: number;
  let initialBaseQty: number;
  let initialQuoteQty: number;

  if (p0 <= pMin) {
    // 100% base asset deposited
    const denom = p0 * (1 / sqrtPa - 1 / sqrtPb);
    liquidityL = capitalUsd / denom;
    initialBaseQty = capitalUsd / p0;
    initialQuoteQty = 0;
  } else if (p0 >= pMax) {
    // 100% quote asset deposited
    const denom = sqrtPb - sqrtPa;
    liquidityL = capitalUsd / denom;
    initialBaseQty = 0;
    initialQuoteQty = capitalUsd;
  } else {
    const unitValue = p0 * (1 / sqrtP0 - 1 / sqrtPb) + (sqrtP0 - sqrtPa);
    liquidityL = capitalUsd / unitValue;
    initialBaseQty = liquidityL * (1 / sqrtP0 - 1 / sqrtPb);
    initialQuoteQty = liquidityL * (sqrtP0 - sqrtPa);
  }

  const fullRangeL = capitalUsd / (2 * sqrtP0);
  const capitalEfficiencyMultiplier = Math.max(1, liquidityL / fullRangeL);

  return {
    liquidityL,
    initialBaseQty,
    initialQuoteQty,
    capitalEfficiencyMultiplier,
  };
}

/**
 * Exact CLMM inventory and USD mark-to-market value at any price `price`.
 */
export function evaluateClmmPositionAtPrice(
  liquidityL: number,
  pMin: number,
  pMax: number,
  price: number
): {
  baseQty: number;
  quoteQty: number;
  lpValueUsd: number;
  inRange: boolean;
  side: 'in_range' | 'below_range_100pct_base' | 'above_range_100pct_quote';
} {
  const sqrtPa = Math.sqrt(pMin);
  const sqrtPb = Math.sqrt(pMax);

  if (price <= pMin) {
    const baseQty = liquidityL * (1 / sqrtPa - 1 / sqrtPb);
    return {
      baseQty,
      quoteQty: 0,
      lpValueUsd: baseQty * price,
      inRange: false,
      side: 'below_range_100pct_base',
    };
  }

  if (price >= pMax) {
    const quoteQty = liquidityL * (sqrtPb - sqrtPa);
    return {
      baseQty: 0,
      quoteQty,
      lpValueUsd: quoteQty,
      inRange: false,
      side: 'above_range_100pct_quote',
    };
  }

  const sqrtP = Math.sqrt(price);
  const baseQty = liquidityL * (1 / sqrtP - 1 / sqrtPb);
  const quoteQty = liquidityL * (sqrtP - sqrtPa);
  return {
    baseQty,
    quoteQty,
    lpValueUsd: baseQty * price + quoteQty,
    inRange: true,
    side: 'in_range',
  };
}

/**
 * Fraction of a candle's [low, high] trading range that overlaps [pMin, pMax].
 */
export function computeCandleRangeOverlap(
  candleLow: number,
  candleHigh: number,
  pMin: number,
  pMax: number
): number {
  const lo = Math.min(candleLow, candleHigh);
  const hi = Math.max(candleLow, candleHigh);
  if (hi <= lo) {
    return lo >= pMin && lo <= pMax ? 1 : 0;
  }
  const overlapStart = Math.max(lo, pMin);
  const overlapEnd = Math.min(hi, pMax);
  if (overlapEnd <= overlapStart) return 0;
  return Math.min(1, Math.max(0, (overlapEnd - overlapStart) / (hi - lo)));
}

export function simulateClmmBacktest(
  candles: OhlcvCandle[],
  pool: PoolSummary,
  params: ClmmSimulationParams,
  onChainVerification: SolanaPoolVerification | null = null
): ClmmSimulationResult {
  if (!Array.isArray(candles) || candles.length < 2) {
    throw new Error('Need at least 2 OHLCV candles to simulate CLMM LP performance.');
  }

  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const entryPrice = sorted[0].open > 0 ? sorted[0].open : sorted[0].close;

  const rangeLowerPct = params.rangeLowerPct ?? -15;
  const rangeUpperPct = params.rangeUpperPct ?? 15;

  const lowerPrice =
    params.lowerPrice && params.lowerPrice > 0
      ? params.lowerPrice
      : entryPrice * Math.max(0.01, 1 + rangeLowerPct / 100);
  const upperPrice =
    params.upperPrice && params.upperPrice > lowerPrice
      ? params.upperPrice
      : entryPrice * Math.max(1.01, 1 + rangeUpperPct / 100);

  if (!(lowerPrice > 0 && upperPrice > lowerPrice)) {
    throw new Error('Invalid price range: require 0 < lowerPrice < upperPrice.');
  }

  const capitalUsd = Math.max(10, params.capitalUsd);
  const feeRate =
    params.feeRateOverride && params.feeRateOverride > 0
      ? params.feeRateOverride
      : pool.inferredFeeRate;
  const feeRateSource =
    params.feeRateOverride && params.feeRateOverride > 0 ? 'override' : pool.inferredFeeSource;

  // Transparent pool active-liquidity model:
  // `activeLiquidityShareAssumption` (default 0.35) represents the share of pool reserve concentrated
  // around the active tick band with a baseline ~10x CLMM concentration factor (~3.5x effective full-range liquidity).
  const activeLiquidityShareAssumption = Math.min(
    1,
    Math.max(0.05, params.activeLiquidityShareAssumption ?? 0.35)
  );

  const liqState = computeClmmLiquidity(capitalUsd, entryPrice, lowerPrice, upperPrice);
  const effectiveCapitalMultiplier = Math.min(liqState.capitalEfficiencyMultiplier, 30);
  const poolBaseTvl = Math.max(pool.reserveUsd, capitalUsd);
  const effectivePoolActiveTvlUsd = poolBaseTvl * activeLiquidityShareAssumption * 10;
  const userVirtualCapital = capitalUsd * effectiveCapitalMultiplier;
  const userShareOfActiveLiquidity =
    userVirtualCapital / (effectivePoolActiveTvlUsd + userVirtualCapital);

  let cumulativeFeesUsd = 0;
  let totalOverlap = 0;
  let peakTotalValue = capitalUsd;
  let maxDrawdownPct = 0;

  const timeline: ClmmTimelinePoint[] = [];

  for (const c of sorted) {
    const overlap = computeCandleRangeOverlap(c.low, c.high, lowerPrice, upperPrice);
    totalOverlap += overlap;
    const candleFeeUsd = c.volumeUsd * feeRate * userShareOfActiveLiquidity * overlap;
    cumulativeFeesUsd += candleFeeUsd;

    const evalState = evaluateClmmPositionAtPrice(liqState.liquidityL, lowerPrice, upperPrice, c.close);
    const hodlValueUsd = liqState.initialBaseQty * c.close + liqState.initialQuoteQty;
    const impermanentLossUsd = evalState.lpValueUsd - hodlValueUsd;
    const impermanentLossPct = hodlValueUsd > 0 ? (impermanentLossUsd / hodlValueUsd) * 100 : 0;
    const lpTotalValueUsd = evalState.lpValueUsd + cumulativeFeesUsd;
    const netVsHodlUsd = lpTotalValueUsd - hodlValueUsd;

    if (lpTotalValueUsd > peakTotalValue) {
      peakTotalValue = lpTotalValueUsd;
    }
    const ddPct = peakTotalValue > 0 ? ((peakTotalValue - lpTotalValueUsd) / peakTotalValue) * 100 : 0;
    if (ddPct > maxDrawdownPct) {
      maxDrawdownPct = ddPct;
    }

    timeline.push({
      timestamp: c.timestamp,
      price: c.close,
      hodlValueUsd,
      lpValueExclFeesUsd: evalState.lpValueUsd,
      cumulativeFeesUsd,
      lpTotalValueUsd,
      impermanentLossUsd,
      impermanentLossPct,
      inRangeFraction: overlap,
      netVsHodlUsd,
    });
  }

  const lastPoint = timeline[timeline.length - 1];
  const lastEval = evaluateClmmPositionAtPrice(
    liqState.liquidityL,
    lowerPrice,
    upperPrice,
    lastPoint.price
  );

  const periodSeconds = Math.max(
    3600,
    sorted[sorted.length - 1].timestamp - sorted[0].timestamp +
      (sorted.length > 1 ? sorted[1].timestamp - sorted[0].timestamp : 3600)
  );
  const periodDays = periodSeconds / 86400;

  const netPnlUsd = lastPoint.lpTotalValueUsd - capitalUsd;
  const netPnlPct = (netPnlUsd / capitalUsd) * 100;
  const netVsHodlPct =
    lastPoint.hodlValueUsd > 0 ? (lastPoint.netVsHodlUsd / lastPoint.hodlValueUsd) * 100 : 0;
  const annualizedFeeAprPct = (cumulativeFeesUsd / capitalUsd) * (365 / periodDays) * 100;
  const annualizedNetAprPct = (netPnlUsd / capitalUsd) * (365 / periodDays) * 100;
  const timeInRangePct = (totalOverlap / sorted.length) * 100;

  const avgDailyFees = cumulativeFeesUsd / periodDays;
  const absIl = Math.abs(Math.min(0, lastPoint.impermanentLossUsd));
  const breakEvenDaysAtAvgFeeRate =
    avgDailyFees > 1e-6 ? absIl / avgDailyFees : absIl === 0 ? 0 : null;

  return {
    pool,
    onChainVerification,
    assumptions: {
      capitalUsd,
      entryPrice,
      lowerPrice,
      upperPrice,
      feeRate,
      feeRateBps: Math.round(feeRate * 10_000 * 100) / 100,
      feeRateSource,
      activeLiquidityShareAssumption,
      effectivePoolActiveTvlUsd,
      userShareOfActiveLiquidity,
      capitalEfficiencyMultiplier: liqState.capitalEfficiencyMultiplier,
      candleCount: sorted.length,
      periodDays,
    },
    metrics: {
      finalPrice: lastPoint.price,
      priceReturnPct: ((lastPoint.price - entryPrice) / entryPrice) * 100,
      hodlFinalUsd: lastPoint.hodlValueUsd,
      lpExclFeesFinalUsd: lastPoint.lpValueExclFeesUsd,
      cumulativeFeesUsd,
      lpTotalFinalUsd: lastPoint.lpTotalValueUsd,
      impermanentLossUsd: lastPoint.impermanentLossUsd,
      impermanentLossPct: lastPoint.impermanentLossPct,
      netPnlUsd,
      netPnlPct,
      netVsHodlUsd: lastPoint.netVsHodlUsd,
      netVsHodlPct,
      annualizedFeeAprPct,
      annualizedNetAprPct,
      timeInRangePct,
      maxDrawdownPct,
      breakEvenDaysAtAvgFeeRate,
      endedInRange: lastEval.inRange,
      endedSide: lastEval.side,
    },
    timeline,
    attribution: COINGECKO_ATTRIBUTION,
  };
}

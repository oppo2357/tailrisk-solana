import { COINGECKO_ATTRIBUTION } from '../clients/coingecko.js';
import type {
  BacktestEquityPoint,
  BacktestParams,
  BacktestResult,
  BacktestTrade,
  OhlcvCandle,
  PoolSummary,
} from '../types.js';

/**
 * Constant-product / liquidity-depth price impact model (in bps).
 * For an AMM pool with effective two-sided USD reserve R, one-sided quote depth is ~R/2,
 * so a trade of size Q incurs approximately Q / (R/2 + Q) price impact.
 * Capped at 9500 bps (95%) to model severe illiquidity without NaN/negative fills.
 */
export function estimateAmmSlippageBps(tradeUsd: number, effectiveReserveUsd: number): number {
  if (!(tradeUsd > 0)) return 0;
  if (!(effectiveReserveUsd > 0)) return 5000;
  const oneSidedDepth = effectiveReserveUsd / 2;
  const impactFraction = tradeUsd / (oneSidedDepth + tradeUsd);
  return Math.min(9500, Math.max(0, impactFraction * 10_000));
}

function computeEmaSeries(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = new Array(values.length).fill(0);
  if (values.length === 0) return out;
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function computeRollingStats(values: number[], idx: number, window: number): { mean: number; std: number } {
  const start = Math.max(0, idx - window + 1);
  const slice = values.slice(start, idx + 1);
  const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
  const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, slice.length);
  return { mean, std: Math.sqrt(variance) };
}

function computeRealizedVolAnnualized(
  closes: number[],
  idx: number,
  window: number,
  periodsPerYear: number
): number {
  const start = Math.max(1, idx - window + 1);
  const rets: number[] = [];
  for (let i = start; i <= idx; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) {
      rets.push(Math.log(closes[i] / closes[i - 1]));
    }
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (rMinus(b, mean)) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance) * Math.sqrt(periodsPerYear);
}

function rMinus(a: number, b: number): number {
  return a - b;
}

/**
 * Survivorship-bias-free DEX Strategy Backtester.
 * Strictly zero look-ahead: signal is evaluated on candle `t - 1` close and executed at candle `t` open.
 * Tracks BOTH Frictionless Gross Equity and Net-of-Friction Equity (DEX fee + depth slippage + Solana priority fee).
 */
export function runDexStrategyBacktest(
  candles: OhlcvCandle[],
  pool: PoolSummary,
  params: BacktestParams
): BacktestResult {
  if (!Array.isArray(candles) || candles.length < 15) {
    throw new Error('Need at least 15 OHLCV candles to run a strategy backtest.');
  }

  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const closes = sorted.map((c) => c.close);

  const capitalUsd = Math.max(50, params.capitalUsd);
  const positionSizeFraction = Math.min(1, Math.max(0.05, params.positionSizeFraction));
  const dexFeeBps =
    params.dexFeeBps !== undefined && params.dexFeeBps >= 0
      ? params.dexFeeBps
      : Math.round(pool.inferredFeeRate * 10_000 * 100) / 100;
  const dexFeeRate = dexFeeBps / 10_000;
  const priorityFeeSol = Math.max(0, params.priorityFeeSol);
  const solPriceUsd = Math.max(1, params.solPriceUsd);
  const priorityFeeUsdPerSwap = priorityFeeSol * solPriceUsd;
  const effectiveDepthFraction = Math.min(1, Math.max(0.05, params.effectiveDepthFraction));

  // Detect inflated-reserve suspect pools so slippage isn't falsely understated
  const hasInflatedReserve = pool.anomalies.some((a) => a.code === 'INFLATED_RESERVE_SUSPECT');
  const rawBaseReserve = hasInflatedReserve
    ? Math.max(pool.volume24hUsd * 0.5, 5_000)
    : Math.max(pool.reserveUsd, 500);
  const effectiveReserveUsd = rawBaseReserve * effectiveDepthFraction;

  // Estimate period frequency for annualization
  const medianStepSec =
    sorted.length > 2
      ? Math.max(60, sorted[1].timestamp - sorted[0].timestamp)
      : 3600;
  const periodsPerYear = (365 * 86400) / medianStepSec;
  const periodDays = Math.max(
    1 / 24,
    (sorted[sorted.length - 1].timestamp - sorted[0].timestamp + medianStepSec) / 86400
  );

  // Precompute indicators
  const fastPeriod = Math.max(2, Math.round(params.fastPeriod ?? 9));
  const slowPeriod = Math.max(fastPeriod + 1, Math.round(params.slowPeriod ?? 21));
  const zWindow = Math.max(5, Math.round(params.zWindow ?? 20));
  const zEntry = params.zEntry ?? -1.5;
  const zExit = params.zExit ?? 0.25;
  const channelPeriod = Math.max(4, Math.round(params.channelPeriod ?? 14));
  const maxVolAnnualized = params.maxVolAnnualized ?? 2.2;

  const emaFast = computeEmaSeries(closes, fastPeriod);
  const emaSlow = computeEmaSeries(closes, slowPeriod);

  // Survivorship diagnostics
  let runningPeakPrice = sorted[0].high;
  let peakToTroughPriceCollapsePct = 0;
  let zeroVolumeCandles = 0;
  for (const c of sorted) {
    if (c.high > runningPeakPrice) runningPeakPrice = c.high;
    if (runningPeakPrice > 0) {
      const collapse = ((runningPeakPrice - c.low) / runningPeakPrice) * 100;
      if (collapse > peakToTroughPriceCollapsePct) peakToTroughPriceCollapsePct = collapse;
    }
    if (c.volumeUsd <= 0) zeroVolumeCandles++;
  }

  const survivorshipWarnings: string[] = [];
  if (hasInflatedReserve) {
    survivorshipWarnings.push(
      `Pool flagged as INFLATED_RESERVE_SUSPECT; slippage model capped effective reserve at $${effectiveReserveUsd.toFixed(0)} based on 24h volume.`
    );
  }
  const liquidityCollapseDetected =
    peakToTroughPriceCollapsePct >= 75 ||
    pool.reserveUsd < 10_000 ||
    zeroVolumeCandles > sorted.length * 0.25;
  if (peakToTroughPriceCollapsePct >= 75) {
    survivorshipWarnings.push(
      `Severe drawdown/collapse detected (${peakToTroughPriceCollapsePct.toFixed(1)}% peak-to-trough). Slippage scaled dynamically with candle liquidity.`
    );
  }
  if (zeroVolumeCandles > 0) {
    survivorshipWarnings.push(
      `${zeroVolumeCandles} zero-volume candles encountered (${((zeroVolumeCandles / sorted.length) * 100).toFixed(1)}% of sample); illiquid exits incur extra depth penalty.`
    );
  }

  // Dual ledger: Gross (frictionless) vs Net (realistic on-chain execution)
  let netCash = capitalUsd;
  let netTokenQty = 0;
  let grossCash = capitalUsd;
  let grossTokenQty = 0;
  let entryNetCostBasis = 0;

  let totalDexFeesUsd = 0;
  let totalSlippageUsd = 0;
  let totalPriorityFeesUsd = 0;
  let maxSingleTradeImpactBps = 0;

  let tradeId = 0;
  let wins = 0;
  let losses = 0;
  let grossProfitSum = 0;
  let grossLossSum = 0;
  let candlesInPosition = 0;

  const trades: BacktestTrade[] = [];
  const equityCurve: BacktestEquityPoint[] = [];

  const firstPrice = sorted[0].open > 0 ? sorted[0].open : sorted[0].close;
  let peakNetEquity = capitalUsd;
  let maxDrawdownPct = 0;

  const warmup = Math.max(slowPeriod, zWindow, channelPeriod, 10);

  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const execPriceRaw = c.open > 0 ? c.open : c.close;

    // Evaluate signal STRICTLY on candle i - 1 (zero look-ahead)
    if (i >= warmup) {
      const prevIdx = i - 1;
      let wantLong: boolean | null = null;
      let reason = '';

      if (params.strategy === 'ema_crossover') {
        if (emaFast[prevIdx] > emaSlow[prevIdx] && netTokenQty === 0) {
          wantLong = true;
          reason = `EMA(${fastPeriod}) crossed above EMA(${slowPeriod})`;
        } else if (emaFast[prevIdx] < emaSlow[prevIdx] && netTokenQty > 0) {
          wantLong = false;
          reason = `EMA(${fastPeriod}) crossed below EMA(${slowPeriod})`;
        }
      } else if (params.strategy === 'mean_reversion_zscore') {
        const { mean, std } = computeRollingStats(closes, prevIdx, zWindow);
        const z = std > 1e-12 ? (closes[prevIdx] - mean) / std : 0;
        if (z <= zEntry && netTokenQty === 0) {
          wantLong = true;
          reason = `Z-score(${zWindow}) = ${z.toFixed(2)} <= ${zEntry}`;
        } else if (z >= zExit && netTokenQty > 0) {
          wantLong = false;
          reason = `Z-score(${zWindow}) = ${z.toFixed(2)} >= ${zExit}`;
        }
      } else if (params.strategy === 'donchian_breakout') {
        const prevWindow = sorted.slice(prevIdx - channelPeriod, prevIdx);
        const channelHigh = Math.max(...prevWindow.map((x) => x.high));
        const channelLow = Math.min(...prevWindow.map((x) => x.low));
        if (closes[prevIdx] > channelHigh && netTokenQty === 0) {
          wantLong = true;
          reason = `Breakout above ${channelPeriod}-bar high ($${channelHigh.toPrecision(4)})`;
        } else if (closes[prevIdx] < channelLow && netTokenQty > 0) {
          wantLong = false;
          reason = `Breakdown below ${channelPeriod}-bar low ($${channelLow.toPrecision(4)})`;
        }
      } else if (params.strategy === 'vol_targeted_momentum') {
        const vol = computeRealizedVolAnnualized(closes, prevIdx, Math.min(20, zWindow), periodsPerYear);
        const mom = closes[prevIdx - Math.min(8, fastPeriod)] > 0
          ? closes[prevIdx] / closes[prevIdx - Math.min(8, fastPeriod)] - 1
          : 0;
        if (mom > 0.015 && vol <= maxVolAnnualized && netTokenQty === 0) {
          wantLong = true;
          reason = `Momentum +${(mom * 100).toFixed(1)}% within vol cap (${(vol * 100).toFixed(0)}%)`;
        } else if ((mom < -0.01 || vol > maxVolAnnualized * 1.35) && netTokenQty > 0) {
          wantLong = false;
          reason =
            vol > maxVolAnnualized * 1.35
              ? `Volatility regime breach (${(vol * 100).toFixed(0)}%)`
              : `Momentum turned negative (${(mom * 100).toFixed(1)}%)`;
        }
      }

      // Scale local reserve downward during historical price collapses or zero-volume candles
      const priceRatio = Math.min(1.5, Math.max(0.05, execPriceRaw / Math.max(1e-12, pool.basePriceUsd || firstPrice)));
      const localReserve =
        c.volumeUsd <= 0
          ? Math.max(250, effectiveReserveUsd * priceRatio * 0.25)
          : Math.max(500, effectiveReserveUsd * priceRatio);

      if (wantLong === true && netCash > priorityFeeUsdPerSwap + 5) {
        const grossNotional = grossCash * positionSizeFraction;
        grossTokenQty = grossNotional / execPriceRaw;
        grossCash -= grossNotional;

        const targetNotional = Math.min(netCash - priorityFeeUsdPerSwap, netCash * positionSizeFraction);
        if (targetNotional > 1) {
          const slippageBps = estimateAmmSlippageBps(targetNotional, localReserve);
          if (slippageBps > maxSingleTradeImpactBps) maxSingleTradeImpactBps = slippageBps;

          const dexFeeUsd = targetNotional * dexFeeRate;
          const afterFeeNotional = Math.max(0, targetNotional - dexFeeUsd);
          const executedPrice = execPriceRaw * (1 + slippageBps / 10_000);
          const slippageUsd = afterFeeNotional * (1 - execPriceRaw / executedPrice);

          netTokenQty = afterFeeNotional / executedPrice;
          netCash -= targetNotional + priorityFeeUsdPerSwap;
          entryNetCostBasis = targetNotional + priorityFeeUsdPerSwap;

          totalDexFeesUsd += dexFeeUsd;
          totalSlippageUsd += slippageUsd;
          totalPriorityFeesUsd += priorityFeeUsdPerSwap;

          tradeId++;
          trades.push({
            id: tradeId,
            side: 'buy',
            timestamp: c.timestamp,
            signalPrice: execPriceRaw,
            executedPrice,
            notionalUsd: targetNotional,
            dexFeeUsd,
            slippageBps,
            slippageUsd,
            priorityFeeUsd: priorityFeeUsdPerSwap,
            totalFrictionUsd: dexFeeUsd + slippageUsd + priorityFeeUsdPerSwap,
            pnlNetUsd: null,
            reason,
            liquidityWarning:
              slippageBps > 200
                ? `High entry impact (${slippageBps.toFixed(0)} bps vs $${localReserve.toFixed(0)} est. depth)`
                : undefined,
          });
        }
      } else if (wantLong === false && netTokenQty > 0) {
        // Gross exit
        grossCash += grossTokenQty * execPriceRaw;
        grossTokenQty = 0;

        // Net exit
        const rawProceeds = netTokenQty * execPriceRaw;
        const slippageBps = estimateAmmSlippageBps(rawProceeds, localReserve);
        if (slippageBps > maxSingleTradeImpactBps) maxSingleTradeImpactBps = slippageBps;

        const executedPrice = execPriceRaw * Math.max(0.05, 1 - slippageBps / 10_000);
        const slippedProceeds = netTokenQty * executedPrice;
        const slippageUsd = Math.max(0, rawProceeds - slippedProceeds);
        const dexFeeUsd = slippedProceeds * dexFeeRate;
        const netProceeds = Math.max(0, slippedProceeds - dexFeeUsd - priorityFeeUsdPerSwap);
        const pnlNetUsd = netProceeds - entryNetCostBasis;

        netCash += netProceeds;
        netTokenQty = 0;

        totalDexFeesUsd += dexFeeUsd;
        totalSlippageUsd += slippageUsd;
        totalPriorityFeesUsd += priorityFeeUsdPerSwap;

        if (pnlNetUsd >= 0) {
          wins++;
          grossProfitSum += pnlNetUsd;
        } else {
          losses++;
          grossLossSum += Math.abs(pnlNetUsd);
        }

        tradeId++;
        trades.push({
          id: tradeId,
          side: 'sell',
          timestamp: c.timestamp,
          signalPrice: execPriceRaw,
          executedPrice,
          notionalUsd: rawProceeds,
          dexFeeUsd,
          slippageBps,
          slippageUsd,
          priorityFeeUsd: priorityFeeUsdPerSwap,
          totalFrictionUsd: dexFeeUsd + slippageUsd + priorityFeeUsdPerSwap,
          pnlNetUsd,
          reason,
          liquidityWarning:
            slippageBps > 200
              ? `High exit impact (${slippageBps.toFixed(0)} bps — potential exit trap)`
              : undefined,
        });
      }
    }

    if (netTokenQty > 0) candlesInPosition++;

    const netEquityUsd = netCash + netTokenQty * c.close;
    const grossEquityUsd = grossCash + grossTokenQty * c.close;
    const buyHoldEquityUsd = capitalUsd * (c.close / firstPrice);

    if (netEquityUsd > peakNetEquity) peakNetEquity = netEquityUsd;
    const ddPct = peakNetEquity > 0 ? ((peakNetEquity - netEquityUsd) / peakNetEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    equityCurve.push({
      timestamp: c.timestamp,
      price: c.close,
      grossEquityUsd,
      netEquityUsd,
      buyHoldEquityUsd,
      drawdownPct: ddPct,
      inPosition: netTokenQty > 0,
    });
  }

  // Risk-adjusted return ratios from net equity curve
  const periodReturns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].netEquityUsd;
    const curr = equityCurve[i].netEquityUsd;
    if (prev > 0) periodReturns.push((curr - prev) / prev);
  }
  const meanRet =
    periodReturns.length > 0
      ? periodReturns.reduce((a, b) => a + b, 0) / periodReturns.length
      : 0;
  const stdRet =
    periodReturns.length > 1
      ? Math.sqrt(
          periodReturns.reduce((a, r) => a + (r - meanRet) ** 2, 0) / (periodReturns.length - 1)
        )
      : 0;
  const downsideRets = periodReturns.filter((r) => r < 0);
  const downsideStd =
    downsideRets.length > 0
      ? Math.sqrt(downsideRets.reduce((a, r) => a + r * r, 0) / periodReturns.length)
      : 0;

  const annualizedSharpe = stdRet > 1e-12 ? (meanRet / stdRet) * Math.sqrt(periodsPerYear) : 0;
  const annualizedSortino =
    downsideStd > 1e-12 ? (meanRet / downsideStd) * Math.sqrt(periodsPerYear) : 0;

  const lastEq = equityCurve[equityCurve.length - 1];
  const grossReturnPct = ((lastEq.grossEquityUsd - capitalUsd) / capitalUsd) * 100;
  const netReturnPct = ((lastEq.netEquityUsd - capitalUsd) / capitalUsd) * 100;
  const buyHoldReturnPct = ((lastEq.buyHoldEquityUsd - capitalUsd) / capitalUsd) * 100;
  const totalFrictionUsd = totalDexFeesUsd + totalSlippageUsd + totalPriorityFeesUsd;
  const roundTrips = wins + losses;

  return {
    pool,
    assumptions: {
      strategy: params.strategy,
      capitalUsd,
      positionSizeFraction,
      dexFeeBps,
      priorityFeeSol,
      priorityFeeUsdPerSwap,
      effectiveDepthFraction,
      effectiveReserveUsd,
      noLookaheadExecution: 'Signals computed on candle t-1 close; fills executed at candle t open with depth-scaled AMM slippage.',
      candleCount: sorted.length,
      periodDays,
    },
    survivorshipDiagnostics: {
      peakToTroughPriceCollapsePct,
      zeroVolumeCandles,
      liquidityCollapseDetected,
      maxSingleTradeImpactBps,
      warnings: survivorshipWarnings,
    },
    metrics: {
      grossFinalEquityUsd: lastEq.grossEquityUsd,
      grossReturnPct,
      netFinalEquityUsd: lastEq.netEquityUsd,
      netReturnPct,
      buyHoldFinalEquityUsd: lastEq.buyHoldEquityUsd,
      buyHoldReturnPct,
      excessReturnVsBuyHoldPct: netReturnPct - buyHoldReturnPct,
      totalDexFeesUsd,
      totalSlippageUsd,
      totalPriorityFeesUsd,
      totalFrictionUsd,
      frictionDragPct: (totalFrictionUsd / capitalUsd) * 100,
      tradeCount: trades.length,
      roundTrips,
      winRatePct: roundTrips > 0 ? (wins / roundTrips) * 100 : 0,
      profitFactor: grossLossSum > 1e-9 ? grossProfitSum / grossLossSum : grossProfitSum > 0 ? 99 : null,
      maxDrawdownPct,
      annualizedSharpe,
      annualizedSortino,
      exposurePct: (candlesInPosition / sorted.length) * 100,
    },
    trades,
    equityCurve,
    attribution: COINGECKO_ATTRIBUTION,
  };
}

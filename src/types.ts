export type ApiTier = 'pro' | 'demo' | 'public';

export interface OhlcvCandle {
  /** Unix timestamp in seconds (UTC) */
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Pool USD volume during the candle */
  volumeUsd: number;
}

export interface PoolAnomaly {
  code:
    | 'INFLATED_RESERVE_SUSPECT'
    | 'EXTREME_TURNOVER_WASH_RISK'
    | 'THIN_LIQUIDITY'
    | 'DEAD_OR_COLLAPSED_POOL'
    | 'MISSING_FEE_METADATA';
  severity: 'info' | 'warn' | 'critical';
  message: string;
}

export interface PoolSummary {
  id: string;
  address: string;
  name: string;
  dexId: string;
  baseSymbol: string;
  quoteSymbol: string;
  baseTokenAddress: string;
  quoteTokenAddress: string;
  basePriceUsd: number;
  quotePriceUsd: number;
  reserveUsd: number;
  volume24hUsd: number;
  priceChange24hPct: number;
  txBuys24h: number;
  txSells24h: number;
  poolCreatedAt: string | null;
  inferredFeeRate: number;
  inferredFeeSource: 'pool_name' | 'dex_default';
  turnoverRatio24h: number;
  anomalies: PoolAnomaly[];
}

export interface PoolTrade {
  txHash: string;
  blockTimestamp: string;
  unixTimestamp: number;
  kind: 'buy' | 'sell';
  volumeUsd: number;
  fromTokenAmount: number;
  toTokenAmount: number;
  priceFromUsd: number;
  priceToUsd: number;
  txFromAddress: string;
}

export interface SolanaPoolVerification {
  verifiedOnChain: boolean;
  slot: number | null;
  ownerProgram: string | null;
  protocolLabel: string;
  lamports: number | null;
  dataLength: number | null;
  rpcUrl: string;
  error?: string;
}

export interface ClmmSimulationParams {
  capitalUsd: number;
  /** Lower bound as a percentage offset from entry price (e.g. -15 for -15%) if lowerPrice omitted */
  rangeLowerPct?: number;
  /** Upper bound as a percentage offset from entry price (e.g. +15 for +15%) if upperPrice omitted */
  rangeUpperPct?: number;
  /** Explicit absolute lower bound price (USD) */
  lowerPrice?: number;
  /** Explicit absolute upper bound price (USD) */
  upperPrice?: number;
  /** Override pool fee rate as decimal (e.g. 0.0025 = 25 bps) */
  feeRateOverride?: number;
  /**
   * Fraction of total pool reserve assumed active in the same tick range.
   * Defaults to 0.35 (35% of pool TVL concentrated near spot) — transparently disclosed.
   */
  activeLiquidityShareAssumption?: number;
}

export interface ClmmTimelinePoint {
  timestamp: number;
  price: number;
  hodlValueUsd: number;
  lpValueExclFeesUsd: number;
  cumulativeFeesUsd: number;
  lpTotalValueUsd: number;
  impermanentLossUsd: number;
  impermanentLossPct: number;
  inRangeFraction: number;
  netVsHodlUsd: number;
}

export interface ClmmSimulationResult {
  pool: PoolSummary;
  onChainVerification: SolanaPoolVerification | null;
  assumptions: {
    capitalUsd: number;
    entryPrice: number;
    lowerPrice: number;
    upperPrice: number;
    feeRate: number;
    feeRateBps: number;
    feeRateSource: 'override' | 'pool_name' | 'dex_default';
    activeLiquidityShareAssumption: number;
    effectivePoolActiveTvlUsd: number;
    userShareOfActiveLiquidity: number;
    capitalEfficiencyMultiplier: number;
    candleCount: number;
    periodDays: number;
  };
  metrics: {
    finalPrice: number;
    priceReturnPct: number;
    hodlFinalUsd: number;
    lpExclFeesFinalUsd: number;
    cumulativeFeesUsd: number;
    lpTotalFinalUsd: number;
    impermanentLossUsd: number;
    impermanentLossPct: number;
    netPnlUsd: number;
    netPnlPct: number;
    netVsHodlUsd: number;
    netVsHodlPct: number;
    annualizedFeeAprPct: number;
    annualizedNetAprPct: number;
    timeInRangePct: number;
    maxDrawdownPct: number;
    breakEvenDaysAtAvgFeeRate: number | null;
    endedInRange: boolean;
    endedSide: 'in_range' | 'below_range_100pct_base' | 'above_range_100pct_quote';
  };
  timeline: ClmmTimelinePoint[];
  attribution: string;
}

export type StrategyName =
  | 'ema_crossover'
  | 'mean_reversion_zscore'
  | 'donchian_breakout'
  | 'vol_targeted_momentum';

export interface BacktestParams {
  strategy: StrategyName;
  capitalUsd: number;
  /** Fraction of equity deployed per entry (0.1 to 1.0) */
  positionSizeFraction: number;
  /** Override DEX swap fee in bps (defaults to pool inferred fee) */
  dexFeeBps?: number;
  /** Solana priority fee + Jito tip per swap in SOL */
  priorityFeeSol: number;
  /** SOL/USD price used to value priority fees */
  solPriceUsd: number;
  /** Multiplier applied to constant-product pool reserve depth (default 0.5 = half reserve is quote-side) */
  effectiveDepthFraction: number;
  /** Strategy-specific tuning parameters */
  fastPeriod?: number;
  slowPeriod?: number;
  zWindow?: number;
  zEntry?: number;
  zExit?: number;
  channelPeriod?: number;
  maxVolAnnualized?: number;
}

export interface BacktestTrade {
  id: number;
  side: 'buy' | 'sell';
  timestamp: number;
  signalPrice: number;
  executedPrice: number;
  notionalUsd: number;
  dexFeeUsd: number;
  slippageBps: number;
  slippageUsd: number;
  priorityFeeUsd: number;
  totalFrictionUsd: number;
  pnlNetUsd: number | null;
  reason: string;
  liquidityWarning?: string;
}

export interface BacktestEquityPoint {
  timestamp: number;
  price: number;
  grossEquityUsd: number;
  netEquityUsd: number;
  buyHoldEquityUsd: number;
  drawdownPct: number;
  inPosition: boolean;
}

export interface BacktestResult {
  pool: PoolSummary;
  assumptions: {
    strategy: StrategyName;
    capitalUsd: number;
    positionSizeFraction: number;
    dexFeeBps: number;
    priorityFeeSol: number;
    priorityFeeUsdPerSwap: number;
    effectiveDepthFraction: number;
    effectiveReserveUsd: number;
    noLookaheadExecution: string;
    candleCount: number;
    periodDays: number;
  };
  survivorshipDiagnostics: {
    peakToTroughPriceCollapsePct: number;
    zeroVolumeCandles: number;
    liquidityCollapseDetected: boolean;
    maxSingleTradeImpactBps: number;
    warnings: string[];
  };
  metrics: {
    grossFinalEquityUsd: number;
    grossReturnPct: number;
    netFinalEquityUsd: number;
    netReturnPct: number;
    buyHoldFinalEquityUsd: number;
    buyHoldReturnPct: number;
    excessReturnVsBuyHoldPct: number;
    totalDexFeesUsd: number;
    totalSlippageUsd: number;
    totalPriorityFeesUsd: number;
    totalFrictionUsd: number;
    frictionDragPct: number;
    tradeCount: number;
    roundTrips: number;
    winRatePct: number;
    profitFactor: number | null;
    maxDrawdownPct: number;
    annualizedSharpe: number;
    annualizedSortino: number;
    exposurePct: number;
  };
  trades: BacktestTrade[];
  equityCurve: BacktestEquityPoint[];
  attribution: string;
}

export interface DecodedSolanaSwap {
  signature: string;
  slot: number;
  blockTime: number;
  dexLabel: string;
  programIds: string[];
  tokenInMint: string;
  tokenInAmount: number;
  tokenOutMint: string;
  tokenOutAmount: number;
  feeLamports: number;
}

export interface AuditedSwapRecord {
  signature: string;
  blockTime: number;
  isoTime: string;
  dexLabel: string;
  pairLabel: string;
  poolAddress: string;
  side: 'buy' | 'sell';
  tokenInSymbol: string;
  tokenInAmount: number;
  tokenOutSymbol: string;
  tokenOutAmount: number;
  notionalUsd: number;
  realizedPriceUsd: number;
  marketRefPriceUsd: number;
  marketRefSource: 'coingecko_1m_ohlcv' | 'coingecko_1h_ohlcv' | 'coingecko_spot';
  slippageBps: number;
  hiddenCostUsd: number;
  networkFeeSol: number;
  networkFeeUsd: number;
}

export interface WalletExecutionAuditResult {
  walletAddress: string;
  rpcUrl: string;
  scannedSignatures: number;
  decodedSwaps: number;
  auditedSwaps: number;
  solPriceUsd: number;
  summary: {
    totalNotionalUsd: number;
    totalHiddenSlippageUsd: number;
    totalNetworkFeesUsd: number;
    totalExecutionDragUsd: number;
    volumeWeightedAvgSlippageBps: number;
    medianSlippageBps: number;
    worstFillSlippageBps: number | null;
    bestFillSlippageBps: number | null;
  };
  byDex: Array<{
    dexLabel: string;
    swapCount: number;
    notionalUsd: number;
    avgSlippageBps: number;
    totalHiddenCostUsd: number;
  }>;
  swaps: AuditedSwapRecord[];
  notes: string[];
  attribution: string;
}

export interface RwaAssetVenue {
  poolAddress: string;
  poolName: string;
  dexId: string;
  priceUsd: number;
  reserveUsd: number;
  volume24hUsd: number;
  turnoverRatio24h: number;
  inferredFeeBps: number;
  impact1kBps: number;
  impact10kBps: number;
  impact50kBps: number;
  anomalies: PoolAnomaly[];
}

export interface RwaAssetMonitorRow {
  symbol: string;
  baseTokenAddress: string;
  medianPriceUsd: number;
  minPriceUsd: number;
  maxPriceUsd: number;
  venueSpreadBps: number;
  totalReserveUsd: number;
  totalVolume24hUsd: number;
  bestVenueFor10k: string;
  bestVenueImpact10kBps: number;
  venues: RwaAssetVenue[];
}

export interface RwaMonitorResult {
  timestamp: string;
  assetCount: number;
  totalTrackedTvlUsd: number;
  totalTrackedVolume24hUsd: number;
  assets: RwaAssetMonitorRow[];
  attribution: string;
}

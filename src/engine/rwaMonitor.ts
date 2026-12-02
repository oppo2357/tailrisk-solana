import { COINGECKO_ATTRIBUTION, CoinGeckoOnchainClient } from '../clients/coingecko.js';
import { estimateAmmSlippageBps } from './backtest.js';
import type {
  ApiTier,
  PoolSummary,
  RwaAssetMonitorRow,
  RwaAssetVenue,
  RwaMonitorResult,
} from '../types.js';

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

const DEFAULT_RWA_QUERIES = ['NVDAx', 'TSLAx', 'CRCLx', 'AAPLx', 'SPYx', 'BRK.Bx', 'MSTRx', 'COINx'];

export function buildRwaMonitorFromPools(
  pools: PoolSummary[],
  allowedSymbols?: string[]
): RwaMonitorResult {
  const allowSet = allowedSymbols
    ? new Set(allowedSymbols.map((s) => s.toUpperCase()))
    : null;

  // Deduplicate pools by address and keep genuine Solana tokenized stock pools (basePriceUsd > 0, reserve > $5k)
  const uniquePools = new Map<string, PoolSummary>();
  for (const p of pools) {
    if (!p.address || p.basePriceUsd <= 0) continue;
    if (p.reserveUsd < 5_000) continue;
    if (p.anomalies.some((a) => a.code === 'INFLATED_RESERVE_SUSPECT')) continue;
    const upperBase = p.baseSymbol.toUpperCase();
    const isTokenizedEquitySymbol = upperBase.endsWith('X') || (allowSet !== null && allowSet.has(upperBase));
    if (!isTokenizedEquitySymbol) continue;
    uniquePools.set(p.address, p);
  }

  // Group by normalized base symbol (e.g. NVDAx, TSLAx)
  const bySymbol = new Map<string, PoolSummary[]>();
  for (const p of uniquePools.values()) {
    const sym = p.baseSymbol.toUpperCase();
    const list = bySymbol.get(sym) ?? [];
    list.push(p);
    bySymbol.set(sym, list);
  }

  const assets: RwaAssetMonitorRow[] = [];

  for (const [, group] of bySymbol.entries()) {
    const venues: RwaAssetVenue[] = group
      .map((p) => {
        const feeBps = Math.round(p.inferredFeeRate * 10_000 * 100) / 100;
        const impact1kBps = feeBps + estimateAmmSlippageBps(1_000, p.reserveUsd);
        const impact10kBps = feeBps + estimateAmmSlippageBps(10_000, p.reserveUsd);
        const impact50kBps = feeBps + estimateAmmSlippageBps(50_000, p.reserveUsd);
        return {
          poolAddress: p.address,
          poolName: p.name,
          dexId: p.dexId,
          priceUsd: p.basePriceUsd,
          reserveUsd: p.reserveUsd,
          volume24hUsd: p.volume24hUsd,
          turnoverRatio24h: p.turnoverRatio24h,
          inferredFeeBps: feeBps,
          impact1kBps,
          impact10kBps,
          impact50kBps,
          anomalies: p.anomalies,
        };
      })
      .sort((a, b) => a.impact10kBps - b.impact10kBps);

    if (venues.length === 0) continue;

    const prices = venues.map((v) => v.priceUsd).filter((x) => x > 0);
    const med = median(prices);
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    const venueSpreadBps = med > 0 ? ((maxP - minP) / med) * 10_000 : 0;

    const totalReserveUsd = venues.reduce((a, v) => a + v.reserveUsd, 0);
    const totalVolume24hUsd = venues.reduce((a, v) => a + v.volume24hUsd, 0);
    const best = venues[0];

    assets.push({
      symbol: group[0].baseSymbol,
      baseTokenAddress: group[0].baseTokenAddress,
      medianPriceUsd: med,
      minPriceUsd: minP,
      maxPriceUsd: maxP,
      venueSpreadBps,
      totalReserveUsd,
      totalVolume24hUsd,
      bestVenueFor10k: `${best.dexId} (${best.poolName})`,
      bestVenueImpact10kBps: best.impact10kBps,
      venues,
    });
  }

  assets.sort((a, b) => b.totalVolume24hUsd - a.totalVolume24hUsd);

  return {
    timestamp: new Date().toISOString(),
    assetCount: assets.length,
    totalTrackedTvlUsd: assets.reduce((a, r) => a + r.totalReserveUsd, 0),
    totalTrackedVolume24hUsd: assets.reduce((a, r) => a + r.totalVolume24hUsd, 0),
    assets,
    attribution: COINGECKO_ATTRIBUTION,
  };
}

export async function fetchLiveSolanaRwaMonitor(
  cg: CoinGeckoOnchainClient,
  opts?: { queries?: string[]; apiKey?: string; tier?: ApiTier }
): Promise<RwaMonitorResult> {
  const queries = opts?.queries && opts.queries.length > 0 ? opts.queries : DEFAULT_RWA_QUERIES;
  const cgOpts = { apiKey: opts?.apiKey, tier: opts?.tier };

  const allPools: PoolSummary[] = [];
  const primarySearch = await cg.searchPools('xStock', 'solana', 1, cgOpts).catch(() => []);
  allPools.push(...primarySearch);

  for (const q of queries.slice(0, 6)) {
    const list = await cg.searchPools(q, 'solana', 1, cgOpts).catch(() => []);
    allPools.push(...list.slice(0, 6));
    await new Promise((r) => setTimeout(r, 220));
  }

  return buildRwaMonitorFromPools(allPools, queries);
}

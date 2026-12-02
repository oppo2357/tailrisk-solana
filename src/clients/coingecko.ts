import type {
  ApiTier,
  OhlcvCandle,
  PoolAnomaly,
  PoolSummary,
  PoolTrade,
} from '../types.js';

export const COINGECKO_ATTRIBUTION = 'Data by CoinGecko API (https://www.coingecko.com/en/api)';

export interface CoinGeckoClientConfig {
  apiKey?: string;
  tier?: ApiTier;
  cacheTtlMs?: number;
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const DEX_DEFAULT_FEE_RATES: Record<string, number> = {
  orca: 0.0004,
  'orca-whirlpool': 0.0004,
  'raydium-clmm': 0.0025,
  raydium: 0.0025,
  'raydium-cpmm': 0.0025,
  meteora: 0.002,
  'meteora-dlmm': 0.002,
  'meteora-damm-v2': 0.0025,
  pumpswap: 0.0025,
  phoenix: 0.0005,
  openbook: 0.0004,
};

export function inferPoolFeeRate(
  poolName: string,
  dexId: string
): { feeRate: number; source: 'pool_name' | 'dex_default' } {
  const pctMatch = poolName.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pctMatch) {
    const parsedPct = Number.parseFloat(pctMatch[1]);
    if (Number.isFinite(parsedPct) && parsedPct > 0 && parsedPct <= 10) {
      return { feeRate: parsedPct / 100, source: 'pool_name' };
    }
  }
  const normalizedDex = dexId.toLowerCase();
  for (const [key, rate] of Object.entries(DEX_DEFAULT_FEE_RATES)) {
    if (normalizedDex.includes(key)) {
      return { feeRate: rate, source: 'dex_default' };
    }
  }
  return { feeRate: 0.0025, source: 'dex_default' };
}

export function detectPoolAnomalies(pool: {
  reserveUsd: number;
  volume24hUsd: number;
  txBuys24h: number;
  txSells24h: number;
  inferredFeeSource: 'pool_name' | 'dex_default';
}): PoolAnomaly[] {
  const anomalies: PoolAnomaly[] = [];
  const totalTx = pool.txBuys24h + pool.txSells24h;
  const turnover = pool.reserveUsd > 0 ? pool.volume24hUsd / pool.reserveUsd : 0;

  if (pool.reserveUsd >= 50_000_000 && turnover < 0.02) {
    anomalies.push({
      code: 'INFLATED_RESERVE_SUSPECT',
      severity: 'critical',
      message: `Reported TVL ($${(pool.reserveUsd / 1e6).toFixed(1)}M) is extreme relative to 24h volume ($${(pool.volume24hUsd / 1e6).toFixed(2)}M, turnover ${(turnover * 100).toFixed(3)}%). Common pattern in inflated-supply or spoofed-reserve pools.`,
    });
  }

  if (pool.reserveUsd > 0 && turnover > 60 && totalTx > 20) {
    anomalies.push({
      code: 'EXTREME_TURNOVER_WASH_RISK',
      severity: 'warn',
      message: `24h Volume/TVL turnover is ${turnover.toFixed(1)}x. Verify organic order flow before extrapolating fee APR.`,
    });
  }

  if (pool.reserveUsd > 0 && pool.reserveUsd < 2_500 && pool.volume24hUsd < 500) {
    anomalies.push({
      code: 'DEAD_OR_COLLAPSED_POOL',
      severity: 'critical',
      message: `Pool has collapsed/near-zero depth ($${pool.reserveUsd.toFixed(0)} TVL, $${pool.volume24hUsd.toFixed(0)} 24h vol). High exit-trap risk.`,
    });
  } else if (pool.reserveUsd > 0 && pool.reserveUsd < 25_000) {
    anomalies.push({
      code: 'THIN_LIQUIDITY',
      severity: 'warn',
      message: `Thin pool reserve ($${pool.reserveUsd.toFixed(0)}). Clip sizes above $${Math.max(250, Math.round(pool.reserveUsd * 0.02))} will incur severe price impact.`,
    });
  }

  if (pool.inferredFeeSource === 'dex_default') {
    anomalies.push({
      code: 'MISSING_FEE_METADATA',
      severity: 'info',
      message: 'Pool name omits explicit fee tier; using DEX protocol default fee rate (overrideable in assumptions).',
    });
  }

  return anomalies;
}

function parseNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const n = Number.parseFloat(val);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function stripNetworkPrefix(idOrAddr: string, network = 'solana'): string {
  const prefix = `${network}_`;
  return idOrAddr.startsWith(prefix) ? idOrAddr.slice(prefix.length) : idOrAddr;
}

function parsePoolRecord(raw: any): PoolSummary {
  const attr = raw?.attributes ?? {};
  const rel = raw?.relationships ?? {};
  const name = String(attr.name ?? 'UNKNOWN / UNKNOWN');
  const [rawBase, rawQuote] = name.split('/').map((s: string) => s.trim());
  const baseSymbol = (rawBase || 'BASE').split(/\s+/)[0];
  const quoteSymbol = (rawQuote || 'QUOTE').split(/\s+/)[0];
  const dexId = String(rel?.dex?.data?.id ?? 'solana-dex');
  const baseTokenAddress = stripNetworkPrefix(String(rel?.base_token?.data?.id ?? ''));
  const quoteTokenAddress = stripNetworkPrefix(String(rel?.quote_token?.data?.id ?? ''));
  const address = String(attr.address ?? stripNetworkPrefix(String(raw?.id ?? '')));

  const reserveUsd = parseNumber(attr.reserve_in_usd, 0);
  const volume24hUsd = parseNumber(attr.volume_usd?.h24, 0);
  const basePriceUsd = parseNumber(attr.base_token_price_usd, 0);
  const quotePriceUsd = parseNumber(attr.quote_token_price_usd, 0);
  const priceChange24hPct = parseNumber(attr.price_change_percentage?.h24, 0);
  const txBuys24h = parseNumber(attr.transactions?.h24?.buys, 0);
  const txSells24h = parseNumber(attr.transactions?.h24?.sells, 0);

  const { feeRate, source } = inferPoolFeeRate(name, dexId);
  const turnoverRatio24h = reserveUsd > 0 ? volume24hUsd / reserveUsd : 0;

  const anomalies = detectPoolAnomalies({
    reserveUsd,
    volume24hUsd,
    txBuys24h,
    txSells24h,
    inferredFeeSource: source,
  });

  return {
    id: String(raw?.id ?? `solana_${address}`),
    address,
    name,
    dexId,
    baseSymbol,
    quoteSymbol,
    baseTokenAddress,
    quoteTokenAddress,
    basePriceUsd,
    quotePriceUsd,
    reserveUsd,
    volume24hUsd,
    priceChange24hPct,
    txBuys24h,
    txSells24h,
    poolCreatedAt: typeof attr.pool_created_at === 'string' ? attr.pool_created_at : null,
    inferredFeeRate: feeRate,
    inferredFeeSource: source,
    turnoverRatio24h,
    anomalies,
  };
}

export class CoinGeckoOnchainClient {
  private readonly apiKey: string;
  private readonly tier: ApiTier;
  private readonly cacheTtlMs: number;
  private readonly cache = new Map<string, CacheEntry<any>>();

  constructor(config: CoinGeckoClientConfig = {}) {
    this.apiKey = (config.apiKey ?? process.env.COINGECKO_API_KEY ?? '').trim();
    const envTier = (config.tier ?? process.env.COINGECKO_API_TIER ?? '').trim().toLowerCase();
    if (this.apiKey && (envTier === 'pro' || envTier === 'analyst' || envTier === 'lite')) {
      this.tier = 'pro';
    } else if (this.apiKey && envTier === 'demo') {
      this.tier = 'demo';
    } else if (this.apiKey) {
      this.tier = 'pro';
    } else {
      this.tier = 'public';
    }
    this.cacheTtlMs = config.cacheTtlMs ?? 180_000;
  }

  getActiveTier(): ApiTier {
    return this.tier;
  }

  private buildRequest(path: string, overrideKey?: string, overrideTier?: ApiTier): {
    url: string;
    headers: Record<string, string>;
    usedTier: ApiTier;
  } {
    const key = (overrideKey ?? this.apiKey).trim();
    const tier: ApiTier = key
      ? overrideTier ?? (this.tier === 'public' ? 'pro' : this.tier)
      : 'public';

    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'TailRisk-Solana-Quant/1.0',
    };

    if (tier === 'pro' && key) {
      headers['x-cg-pro-api-key'] = key;
      return {
        url: `https://pro-api.coingecko.com/api/v3/onchain${cleanPath}`,
        headers,
        usedTier: 'pro',
      };
    }

    if (tier === 'demo' && key) {
      headers['x-cg-demo-api-key'] = key;
      return {
        url: `https://api.coingecko.com/api/v3/onchain${cleanPath}`,
        headers,
        usedTier: 'demo',
      };
    }

    return {
      url: `https://api.geckoterminal.com/api/v2${cleanPath}`,
      headers,
      usedTier: 'public',
    };
  }

  private async fetchJson<T>(
    path: string,
    opts?: { apiKey?: string; tier?: ApiTier; ttlMs?: number }
  ): Promise<T> {
    const req = this.buildRequest(path, opts?.apiKey, opts?.tier);
    const cacheKey = `${req.usedTier}:${req.url}`;
    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value as T;
    }

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(req.url, {
          headers: req.headers,
          signal: AbortSignal.timeout(15_000),
        });

        if (response.status === 429 && attempt < 2) {
          const retryAfterSec = Number.parseInt(response.headers.get('retry-after') ?? '2', 10);
          await new Promise((r) => setTimeout(r, Math.min(5000, Math.max(1000, retryAfterSec * 1000))));
          continue;
        }

        // Graceful fallback to public CoinGecko/GeckoTerminal v2 endpoint if a user provided a demo key on pro tier
        if ((response.status === 401 || response.status === 403) && req.usedTier !== 'public') {
          const fallbackUrl = `https://api.geckoterminal.com/api/v2${path.startsWith('/') ? path : `/${path}`}`;
          const fbRes = await fetch(fallbackUrl, {
            headers: { Accept: 'application/json', 'User-Agent': 'TailRisk-Solana-Quant/1.0' },
            signal: AbortSignal.timeout(15_000),
          });
          if (fbRes.ok) {
            const fbData = (await fbRes.json()) as T;
            this.cache.set(cacheKey, {
              expiresAt: Date.now() + (opts?.ttlMs ?? this.cacheTtlMs),
              value: fbData,
            });
            return fbData;
          }
        }

        if (!response.ok) {
          const bodyText = await response.text().catch(() => '');
          throw new Error(`CoinGecko Onchain API HTTP ${response.status}: ${bodyText.slice(0, 180)}`);
        }

        const data = (await response.json()) as T;
        this.cache.set(cacheKey, {
          expiresAt: Date.now() + (opts?.ttlMs ?? this.cacheTtlMs),
          value: data,
        });
        return data;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        }
      }
    }

    throw lastError ?? new Error('CoinGecko Onchain API request failed');
  }

  async getTrendingPools(
    network = 'solana',
    page = 1,
    opts?: { apiKey?: string; tier?: ApiTier }
  ): Promise<PoolSummary[]> {
    const json = await this.fetchJson<any>(`/networks/${network}/trending_pools?page=${page}`, opts);
    const items: any[] = Array.isArray(json?.data) ? json.data : [];
    return items.map(parsePoolRecord);
  }

  async searchPools(
    query: string,
    network = 'solana',
    page = 1,
    opts?: { apiKey?: string; tier?: ApiTier }
  ): Promise<PoolSummary[]> {
    const encoded = encodeURIComponent(query.trim());
    const json = await this.fetchJson<any>(
      `/search/pools?query=${encoded}&network=${encodeURIComponent(network)}&page=${page}`,
      opts
    );
    const items: any[] = Array.isArray(json?.data) ? json.data : [];
    return items.map(parsePoolRecord);
  }

  async getPool(
    poolAddress: string,
    network = 'solana',
    opts?: { apiKey?: string; tier?: ApiTier }
  ): Promise<PoolSummary> {
    const cleanAddr = stripNetworkPrefix(poolAddress.trim(), network);
    const json = await this.fetchJson<any>(
      `/networks/${network}/pools/${encodeURIComponent(cleanAddr)}`,
      opts
    );
    if (!json?.data) {
      throw new Error(`Pool not found on CoinGecko Onchain API: ${cleanAddr}`);
    }
    return parsePoolRecord(json.data);
  }

  async getTokenPools(
    tokenAddress: string,
    network = 'solana',
    page = 1,
    opts?: { apiKey?: string; tier?: ApiTier }
  ): Promise<PoolSummary[]> {
    const cleanAddr = stripNetworkPrefix(tokenAddress.trim(), network);
    const json = await this.fetchJson<any>(
      `/networks/${network}/tokens/${encodeURIComponent(cleanAddr)}/pools?page=${page}`,
      opts
    );
    const items: any[] = Array.isArray(json?.data) ? json.data : [];
    return items.map(parsePoolRecord);
  }

  async getPoolOhlcv(
    poolAddress: string,
    timeframe: 'minute' | 'hour' | 'day' = 'hour',
    aggregate = 1,
    limit = 168,
    beforeTimestamp?: number,
    network = 'solana',
    opts?: { apiKey?: string; tier?: ApiTier }
  ): Promise<{ candles: OhlcvCandle[]; baseSymbol: string; quoteSymbol: string }> {
    const cleanAddr = stripNetworkPrefix(poolAddress.trim(), network);
    const clampedLimit = Math.max(10, Math.min(1000, Math.round(limit)));
    let qs = `?aggregate=${aggregate}&limit=${clampedLimit}&currency=usd`;
    if (beforeTimestamp && Number.isFinite(beforeTimestamp)) {
      qs += `&before_timestamp=${Math.floor(beforeTimestamp)}`;
    }

    const json = await this.fetchJson<any>(
      `/networks/${network}/pools/${encodeURIComponent(cleanAddr)}/ohlcv/${timeframe}${qs}`,
      { ...opts, ttlMs: 60_000 }
    );

    const rawList: any[] = json?.data?.attributes?.ohlcv_list ?? [];
    const candles: OhlcvCandle[] = rawList
      .filter((row) => Array.isArray(row) && row.length >= 6)
      .map((row) => ({
        timestamp: Number(row[0]),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
        volumeUsd: Math.max(0, Number(row[5])),
      }))
      .filter((c) => Number.isFinite(c.timestamp) && Number.isFinite(c.close) && c.close > 0)
      .sort((a, b) => a.timestamp - b.timestamp);

    return {
      candles,
      baseSymbol: String(json?.meta?.base?.symbol ?? 'BASE'),
      quoteSymbol: String(json?.meta?.quote?.symbol ?? 'QUOTE'),
    };
  }

  async getPoolTrades(
    poolAddress: string,
    network = 'solana',
    opts?: { apiKey?: string; tier?: ApiTier }
  ): Promise<PoolTrade[]> {
    const cleanAddr = stripNetworkPrefix(poolAddress.trim(), network);
    const json = await this.fetchJson<any>(
      `/networks/${network}/pools/${encodeURIComponent(cleanAddr)}/trades`,
      { ...opts, ttlMs: 20_000 }
    );
    const items: any[] = Array.isArray(json?.data) ? json.data : [];
    return items.map((item) => {
      const a = item?.attributes ?? {};
      const blockTimestamp = String(a.block_timestamp ?? '');
      const unixTimestamp = blockTimestamp ? Math.floor(Date.parse(blockTimestamp) / 1000) : 0;
      return {
        txHash: String(a.tx_hash ?? ''),
        blockTimestamp,
        unixTimestamp,
        kind: a.kind === 'sell' ? 'sell' : 'buy',
        volumeUsd: parseNumber(a.volume_in_usd, 0),
        fromTokenAmount: parseNumber(a.from_token_amount, 0),
        toTokenAmount: parseNumber(a.to_token_amount, 0),
        priceFromUsd: parseNumber(a.price_from_in_usd, 0),
        priceToUsd: parseNumber(a.price_to_in_usd, 0),
        txFromAddress: String(a.tx_from_address ?? ''),
      };
    });
  }

  async getSimpleTokenPrices(
    tokenAddresses: string[],
    network = 'solana',
    opts?: { apiKey?: string; tier?: ApiTier }
  ): Promise<Record<string, number>> {
    const unique = [...new Set(tokenAddresses.map((a) => stripNetworkPrefix(a.trim(), network)).filter(Boolean))];
    if (unique.length === 0) return {};
    const joined = unique.slice(0, 30).join(',');
    const json = await this.fetchJson<any>(
      `/simple/networks/${network}/token_price/${encodeURIComponent(joined)}`,
      { ...opts, ttlMs: 30_000 }
    );
    const rawMap = json?.data?.attributes?.token_prices ?? {};
    const result: Record<string, number> = {};
    for (const [mint, val] of Object.entries(rawMap)) {
      const n = parseNumber(val, 0);
      if (n > 0) result[mint] = n;
    }
    return result;
  }
}

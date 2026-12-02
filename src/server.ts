import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COINGECKO_ATTRIBUTION, CoinGeckoOnchainClient } from './clients/coingecko.js';
import { SOL_MINT, SolanaRpcClient, isValidSolanaAddress } from './clients/solana.js';
import { simulateClmmBacktest } from './engine/clmm.js';
import { runDexStrategyBacktest } from './engine/backtest.js';
import { auditSolanaWalletExecution } from './engine/executionAudit.js';
import { fetchLiveSolanaRwaMonitor } from './engine/rwaMonitor.js';
import type { ApiTier, StrategyName } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = fs.existsSync(path.resolve(__dirname, '..', 'public'))
  ? path.resolve(__dirname, '..')
  : path.resolve(__dirname, '..', '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');

function loadEnvFile(): void {
  const envPath = path.join(PROJECT_ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

const cgClient = new CoinGeckoOnchainClient();
const solanaClient = new SolanaRpcClient();

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-coingecko-key, x-coingecko-tier',
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1_000_000) {
      throw new Error('Request body exceeds 1 MB limit');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function extractCgOverrides(req: http.IncomingMessage): { apiKey?: string; tier?: ApiTier } {
  const rawKey = req.headers['x-coingecko-key'];
  const rawTier = req.headers['x-coingecko-tier'];
  const apiKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : undefined;
  const tierVal = typeof rawTier === 'string' ? rawTier.trim().toLowerCase() : '';
  const tier: ApiTier | undefined =
    tierVal === 'pro' || tierVal === 'demo' || tierVal === 'public' ? tierVal : undefined;
  return { apiKey, tier };
}

function serveStaticFile(reqPath: string, res: http.ServerResponse): boolean {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return false;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
  });
  fs.createReadStream(resolved).pipe(res);
  return true;
}

const VALID_STRATEGIES = new Set<StrategyName>([
  'ema_crossover',
  'mean_reversion_zscore',
  'donchian_breakout',
  'vol_targeted_momentum',
]);

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  const pathname = url.pathname;
  const cgOpts = extractCgOverrides(req);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, x-coingecko-key, x-coingecko-tier',
    });
    res.end();
    return;
  }

  if (pathname === '/actions.json' && req.method === 'GET') {
    sendJson(res, 200, {
      rules: [
        { pathPattern: '/api/actions/*', apiPath: '/api/actions/*' },
      ],
    });
    return;
  }

  if (pathname === '/api/actions/lp-check' && req.method === 'GET') {
    const poolAddr = url.searchParams.get('pool') ?? 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
    const pool = await cgClient.getPool(poolAddr, 'solana', cgOpts);
    sendJson(res, 200, {
      type: 'action',
      title: `TailRisk LP Risk Snapshot: ${pool.name}`,
      icon: 'https://www.coingecko.com/favicon.ico',
      description: `DEX: ${pool.dexId} | TVL: $${Math.round(pool.reserveUsd).toLocaleString()} | 24h Vol: $${Math.round(pool.volume24hUsd).toLocaleString()} | Est. Fee: ${(pool.inferredFeeRate * 100).toFixed(2)}%. ${COINGECKO_ATTRIBUTION}`,
      label: 'Inspect in TailRisk',
      links: {
        actions: [
          {
            label: 'Simulate ±15% CLMM LP ($10k)',
            href: `/api/lp/simulate`,
          },
        ],
      },
    });
    return;
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    const [slot, solPrices] = await Promise.all([
      solanaClient.getSlot().catch(() => null),
      cgClient.getSimpleTokenPrices([SOL_MINT], 'solana', cgOpts).catch(() => ({} as Record<string, number>)),
    ]);
    sendJson(res, 200, {
      status: 'ok',
      service: 'TailRisk Solana Quant Workstation',
      coingeckoTier: cgOpts.apiKey ? (cgOpts.tier ?? 'pro') : cgClient.getActiveTier(),
      solanaMainnetSlot: slot,
      solanaRpcUrl: solanaClient.getRpcUrl(),
      solPriceUsd: solPrices[SOL_MINT] ?? null,
      attribution: COINGECKO_ATTRIBUTION,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  if (pathname === '/api/pools/trending' && req.method === 'GET') {
    const pools = await cgClient.getTrendingPools('solana', 1, cgOpts);
    sendJson(res, 200, {
      pools,
      attribution: COINGECKO_ATTRIBUTION,
    });
    return;
  }

  if (pathname === '/api/pools/search' && req.method === 'GET') {
    const q = (url.searchParams.get('q') ?? '').trim();
    if (!q) {
      sendJson(res, 400, { error: 'Query parameter `q` is required.' });
      return;
    }
    const pools = await cgClient.searchPools(q, 'solana', 1, cgOpts);
    sendJson(res, 200, {
      query: q,
      pools,
      attribution: COINGECKO_ATTRIBUTION,
    });
    return;
  }

  if (pathname === '/api/pools/compare' && req.method === 'GET') {
    const token = (url.searchParams.get('token') ?? '').trim();
    if (!token) {
      sendJson(res, 400, { error: 'Query parameter `token` (Solana mint address) is required.' });
      return;
    }
    const pools = await cgClient.getTokenPools(token, 'solana', 1, cgOpts);
    const ranked = pools
      .filter((p) => p.reserveUsd > 1_000)
      .sort((a, b) => {
        const aFlag = a.anomalies.some((x) => x.code === 'INFLATED_RESERVE_SUSPECT') ? 1 : 0;
        const bFlag = b.anomalies.some((x) => x.code === 'INFLATED_RESERVE_SUSPECT') ? 1 : 0;
        if (aFlag !== bFlag) return aFlag - bFlag;
        return b.volume24hUsd - a.volume24hUsd;
      });
    sendJson(res, 200, {
      tokenAddress: token,
      pools: ranked,
      attribution: COINGECKO_ATTRIBUTION,
    });
    return;
  }

  if (pathname === '/api/pools/recent-traders' && req.method === 'GET') {
    const defaultLiquidPool = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
    const poolAddr = (url.searchParams.get('pool') ?? defaultLiquidPool).trim();
    let trades = await cgClient.getPoolTrades(poolAddr, 'solana', cgOpts).catch(() => []);
    let sourcePool = poolAddr;
    if (trades.length < 2 && poolAddr !== defaultLiquidPool) {
      trades = await cgClient.getPoolTrades(defaultLiquidPool, 'solana', cgOpts).catch(() => []);
      sourcePool = defaultLiquidPool;
    }
    const seen = new Set<string>();
    const traders = trades
      .filter((t) => t.txFromAddress && isValidSolanaAddress(t.txFromAddress))
      .sort((a, b) => b.volumeUsd - a.volumeUsd)
      .filter((t) => {
        if (seen.has(t.txFromAddress)) return false;
        seen.add(t.txFromAddress);
        return true;
      })
      .slice(0, 8)
      .map((t) => ({
        walletAddress: t.txFromAddress,
        lastTxHash: t.txHash,
        lastTradeUsd: t.volumeUsd,
        lastTradeKind: t.kind,
        blockTimestamp: t.blockTimestamp,
      }));
    sendJson(res, 200, {
      poolAddress: sourcePool,
      traders,
      attribution: COINGECKO_ATTRIBUTION,
    });
    return;
  }

  if (pathname === '/api/lp/simulate' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const poolAddress = String(body.poolAddress ?? '').trim();
    if (!poolAddress) {
      sendJson(res, 400, { error: '`poolAddress` is required.' });
      return;
    }

    const timeframe: 'minute' | 'hour' | 'day' =
      body.timeframe === 'minute' || body.timeframe === 'day' ? body.timeframe : 'hour';
    const aggregate = Number(body.aggregate ?? 1) || 1;
    const limit = Math.max(24, Math.min(500, Number(body.limit ?? 168) || 168));

    const [pool, ohlcv, onChainVerification] = await Promise.all([
      cgClient.getPool(poolAddress, 'solana', cgOpts),
      cgClient.getPoolOhlcv(poolAddress, timeframe, aggregate, limit, undefined, 'solana', cgOpts),
      solanaClient.verifyPoolAccount(poolAddress),
    ]);

    const result = simulateClmmBacktest(
      ohlcv.candles,
      pool,
      {
        capitalUsd: Number(body.capitalUsd ?? 10_000),
        rangeLowerPct: body.rangeLowerPct !== undefined ? Number(body.rangeLowerPct) : -15,
        rangeUpperPct: body.rangeUpperPct !== undefined ? Number(body.rangeUpperPct) : 15,
        lowerPrice: body.lowerPrice !== undefined ? Number(body.lowerPrice) : undefined,
        upperPrice: body.upperPrice !== undefined ? Number(body.upperPrice) : undefined,
        feeRateOverride:
          body.feeRateBps !== undefined && Number(body.feeRateBps) > 0
            ? Number(body.feeRateBps) / 10_000
            : undefined,
        activeLiquidityShareAssumption:
          body.activeLiquidityShareAssumption !== undefined
            ? Number(body.activeLiquidityShareAssumption)
            : 0.35,
      },
      onChainVerification
    );

    // Optionally also fetch sibling pools for the same base token for side-by-side comparison
    const siblingPools = pool.baseTokenAddress
      ? await cgClient
          .getTokenPools(pool.baseTokenAddress, 'solana', 1, cgOpts)
          .then((list) =>
            list
              .filter((p) => p.address !== pool.address && p.reserveUsd >= 5_000)
              .slice(0, 5)
          )
          .catch(() => [])
      : [];

    sendJson(res, 200, { ...result, siblingPools });
    return;
  }

  if (pathname === '/api/backtest/run' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const poolAddress = String(body.poolAddress ?? '').trim();
    if (!poolAddress) {
      sendJson(res, 400, { error: '`poolAddress` is required.' });
      return;
    }

    const strategyRaw = String(body.strategy ?? 'ema_crossover') as StrategyName;
    const strategy: StrategyName = VALID_STRATEGIES.has(strategyRaw)
      ? strategyRaw
      : 'ema_crossover';

    const timeframe: 'minute' | 'hour' | 'day' =
      body.timeframe === 'minute' || body.timeframe === 'day' ? body.timeframe : 'hour';
    const aggregate = Number(body.aggregate ?? 1) || 1;
    const limit = Math.max(30, Math.min(720, Number(body.limit ?? 240) || 240));

    const [pool, ohlcv, solPrices] = await Promise.all([
      cgClient.getPool(poolAddress, 'solana', cgOpts),
      cgClient.getPoolOhlcv(poolAddress, timeframe, aggregate, limit, undefined, 'solana', cgOpts),
      cgClient.getSimpleTokenPrices([SOL_MINT], 'solana', cgOpts).catch(() => ({} as Record<string, number>)),
    ]);

    const result = runDexStrategyBacktest(ohlcv.candles, pool, {
      strategy,
      capitalUsd: Number(body.capitalUsd ?? 10_000),
      positionSizeFraction: Number(body.positionSizeFraction ?? 0.5),
      dexFeeBps: body.dexFeeBps !== undefined ? Number(body.dexFeeBps) : undefined,
      priorityFeeSol: Number(body.priorityFeeSol ?? 0.0005),
      solPriceUsd: solPrices[SOL_MINT] ?? 100,
      effectiveDepthFraction: Number(body.effectiveDepthFraction ?? 0.5),
      fastPeriod: body.fastPeriod !== undefined ? Number(body.fastPeriod) : undefined,
      slowPeriod: body.slowPeriod !== undefined ? Number(body.slowPeriod) : undefined,
      zWindow: body.zWindow !== undefined ? Number(body.zWindow) : undefined,
      zEntry: body.zEntry !== undefined ? Number(body.zEntry) : undefined,
      zExit: body.zExit !== undefined ? Number(body.zExit) : undefined,
      channelPeriod: body.channelPeriod !== undefined ? Number(body.channelPeriod) : undefined,
      maxVolAnnualized: body.maxVolAnnualized !== undefined ? Number(body.maxVolAnnualized) : undefined,
    });

    sendJson(res, 200, result);
    return;
  }

  if (pathname === '/api/audit/wallet' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const walletAddress = String(body.walletAddress ?? '').trim();
    if (!isValidSolanaAddress(walletAddress)) {
      sendJson(res, 400, { error: 'Provide a valid base58 Solana wallet address.' });
      return;
    }
    const limit = Math.max(3, Math.min(20, Number(body.limit ?? 10) || 10));
    const result = await auditSolanaWalletExecution(walletAddress, cgClient, solanaClient, {
      limit,
      ...cgOpts,
    });
    sendJson(res, 200, result);
    return;
  }

  if (pathname === '/api/rwa/monitor' && req.method === 'GET') {
    const qParam = (url.searchParams.get('symbols') ?? '').trim();
    const queries = qParam
      ? qParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 10)
      : undefined;
    const result = await fetchLiveSolanaRwaMonitor(cgClient, { queries, ...cgOpts });
    sendJson(res, 200, result);
    return;
  }

  sendJson(res, 404, { error: `Unknown endpoint: ${req.method} ${pathname}` });
}

export function createServer(): http.Server {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname.startsWith('/api/') || url.pathname === '/actions.json') {
        await handleApi(req, res, url);
        return;
      }

      if (req.method === 'GET' && serveStaticFile(url.pathname, res)) {
        return;
      }

      // SPA fallback
      if (req.method === 'GET' && serveStaticFile('/index.html', res)) {
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: message });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 3080);
  const host = process.env.HOST ?? '0.0.0.0';
  const server = createServer();
  server.listen(port, host, () => {
    console.log(
      `[TailRisk] Listening on http://${host}:${port} | CoinGecko tier: ${cgClient.getActiveTier()} | Solana RPC: ${solanaClient.getRpcUrl()}`
    );
  });
}

# TailRisk — Solana Quantitative LP Planner, Backtester & Execution Auditor

> **Live Demo**: https://tailrisk-solana-262249810904.us-central1.run.app  
> **Data by [CoinGecko API](https://www.coingecko.com/en/api)** · Verified against **Solana Mainnet JSON-RPC**

**TailRisk** is an open-source quantitative risk, LP planning, survivorship-bias-free backtesting, and on-chain swap execution auditing workstation for Solana's long-tail DEX and tokenized equity (`xStocks` / RWA) markets.

Built from scratch for the **Superteam × CoinGecko Long Tail Hackathon (Trading & Financial Markets Track)** with **zero mock numbers**, **zero look-ahead bias**, **transparent assumption disclosure**, and a **100% deterministic unit-tested math engine**.

---

## Live Screenshots

### 1. CLMM LP Planner (Raydium CLMM / Orca Whirlpool / Meteora)
Exact Uniswap v3 / Raydium CLMM virtual-liquidity equations over historical CoinGecko OHLCV, paired with live Solana mainnet account verification and cross-DEX sibling pool comparison.

![TailRisk CLMM LP Planner](docs/screenshots/01-clmm-lp-planner.png)

### 2. Survivorship-Bias-Free DEX Strategy Backtester
Zero look-ahead execution (`t-1` close signal → `t` open fill) plotting **Gross (Frictionless)** vs. **Net (After DEX Fees + Depth-Aware AMM Slippage + Solana Priority Fees)** equity curves, underwater drawdown, and collapsed/rugged pool diagnostics.

![TailRisk DEX Strategy Backtester](docs/screenshots/02-dex-backtester.png)

### 3. Solana Mainnet Wallet Swap Execution Auditor
Connect Phantom/Solflare, paste any Solana mainnet address, or discover live recent swappers directly from CoinGecko pool trades. Decodes real SPL + native SOL balance deltas via Solana JSON-RPC and benchmarks each fill against CoinGecko historical OHLCV at the exact block timestamp.

![TailRisk Solana Wallet Execution Auditor](docs/screenshots/03-wallet-execution-audit.png)

### 4. Solana Tokenized Equities (`xStocks` / RWA) Spread & Execution Impact Monitor
Live cross-venue price dispersion and realistic all-in clip-size slippage ($1k / $10k / $50k) across Solana tokenized stock pools (`NVDAx`, `TSLAx`, `CRCLx`, `BRK.Bx`, `AAPLx`, `SPYx`, etc.).

![TailRisk Solana xStocks RWA Monitor](docs/screenshots/04-solana-rwa-monitor.png)

---

## Why TailRisk?

Most DeFi calculators show optimistic fee APRs and frictionless backtests that break on real Solana long-tail pools:

1. **Spoofed / Inflated-Reserve Pools**: Long-tail Solana pools frequently report multi-billion-dollar reserves alongside negligible 24h turnover. TailRisk's `detectPoolAnomalies()` guard automatically flags `INFLATED_RESERVE_SUSPECT`, `EXTREME_TURNOVER_WASH_RISK`, `THIN_LIQUIDITY`, and `DEAD_OR_COLLAPSED_POOL` conditions and caps effective AMM depth conservatively.
2. **Hidden Backtest Friction**: Strategies that appear profitable on candle closes frequently bleed 3–10% to AMM price impact and DEX swap fees on mid-cap and tokenized-equity pools. TailRisk surfaces Gross vs. Net PnL, total friction waterfall (DEX fees / AMM slippage / Solana priority fees), and every modeling assumption directly beside every result.
3. **Real Wallet Execution Cost**: Traders rarely know how many basis points they lose to slippage across Jupiter, Raydium, Orca, and Meteora. TailRisk decodes confirmed mainnet swaps straight from Solana RPC and measures realized fill price against CoinGecko's historical market benchmark.

---

## Quick Start

### Prerequisites
- Node.js **>= 20** (tested on Node.js 22 LTS)
- Zero external runtime dependencies (uses Node.js built-in `http`, `fetch`, and `node:test`)

### 1. Install & Test
```bash
git clone https://github.com/oppo2357/tailrisk-solana.git
cd tailrisk-solana
cp .env.example .env
npm install
npm test
```

### 2. Run the Web Workstation
```bash
npm run dev
# Open http://localhost:3080
```

TailRisk works **immediately out of the box** using CoinGecko's public on-chain endpoints (zero key needed). To use your **CoinGecko Analyst / Lite / Pro API key** (500 RPM, deeper history), either set `COINGECKO_API_KEY` + `COINGECKO_API_TIER=pro` in `.env` or click **API Key** in the top navigation bar (session-memory only; never stored or logged).

### 3. Run the Headless Quantitative CLI
```bash
# CLMM LP simulation on Orca SOL/USDC (±10% range, $10,000 capital, 72 hourly bars)
npm run cli -- lp --pool Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE --capital 10000 --lower -10 --upper 10 --limit 72

# Friction-aware EMA crossover backtest on Raydium CLMM NVDAx/USDC (tokenized NVIDIA stock)
npm run cli -- backtest --pool 49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6 --strategy ema_crossover --capital 10000 --limit 168

# Audit real Solana mainnet swaps for any wallet address
npm run cli -- audit --wallet <SOLANA_PUBLIC_KEY> --limit 12

# Scan Solana tokenized stocks (xStocks) venue spreads & $10k clip execution impact
npm run cli -- rwa --symbols NVDAx,TSLAx,CRCLx,AAPLx,SPYx
```

---

## How CoinGecko API is Used

All market, liquidity, OHLCV, trade, and tokenized-equity data is sourced live via `src/clients/coingecko.ts`, which supports CoinGecko Pro/Analyst (`https://pro-api.coingecko.com/api/v3/onchain/...` with `x-cg-pro-api-key`), Demo (`https://api.coingecko.com/api/v3/onchain/...`), and zero-key public fallback (`https://api.geckoterminal.com/api/v2/...`):

| CoinGecko Onchain Endpoint | TailRisk Module | Purpose |
|---|---|---|
| `/networks/solana/trending_pools` | Pool Finder | Discovers active Solana pools with live anomaly screening |
| `/search/pools?network=solana` | Pool Finder & RWA Monitor | Searches 51M+ on-chain tokens & Solana tokenized equities (`NVDAx`, `TSLAx`, `CRCLx`, `BRK.Bx`, etc.) |
| `/networks/solana/pools/{address}` | CLMM Planner & Backtester | Retrieves exact TVL (`reserve_in_usd`), 24h volume, base/quote prices, tx counts, and fee metadata |
| `/networks/solana/tokens/{address}/pools` | Cross-DEX Comparator & Auditor | Compares Raydium CLMM, Orca Whirlpool, and Meteora DLMM pools for the same pair |
| `/networks/solana/pools/{address}/ohlcv/{timeframe}` | CLMM, Backtester & Execution Auditor | Supplies minute/hour/day OHLCV + candle USD volume for exact range overlap, zero-lookahead backtests, and timestamped swap benchmarks |
| `/networks/solana/pools/{address}/trades` | Live Swapper Discovery | Surfaces real recent Solana mainnet traders (`tx_from_address`) for 1-click execution audits |
| `/simple/networks/solana/token_price/{addresses}` | Backtester & Auditor | Live SOL & SPL token USD valuation for priority gas and swap notional accounting |

Every screen, chart footer, CLI output, JSON export, and CSV export displays **Data by CoinGecko API** attribution.

---

## How Solana is Used

1. **Direct Solana Mainnet JSON-RPC Pool Verification (`src/clients/solana.ts`)**: Calls `getSlot` and `getAccountInfo` against Solana mainnet (`https://api.mainnet-beta.solana.com` or custom `SOLANA_RPC_URL`) to verify that every simulated pool exists on-chain and matches a known DEX program (`whirLb...` Orca Whirlpool, `CAMMCz...` Raydium CLMM, `LBUZKh...` Meteora DLMM, `675kPX...` Raydium AMM v4, `CPMMoo...` Raydium CPMM).
2. **Live On-Chain Swap Balance-Delta Decoding**: Calls `getSignaturesForAddress` + `getTransaction` (`encoding: "jsonParsed"`, `maxSupportedTransactionVersion: 0`) to compute exact per-wallet SPL `preTokenBalances`/`postTokenBalances` and native SOL lamport deltas (net of transaction fees), tagging the executing DEX router (`Jupiter Aggregator v6`, `Meteora DLMM`, `Raydium CLMM`, `Orca Whirlpool`, `PumpSwap`).
3. **Browser Wallet Connect**: Native `window.solana` (Phantom / Solflare) wallet connection in the Wallet Execution Audit tab.
4. **Solana Actions / Blinks Metadata**: Exposes `/actions.json` and `/api/actions/lp-check?pool=<address>` returning Solana Actions-compliant LP risk snapshots.

---

## Quantitative Formulas & Model Transparency

### Concentrated Liquidity (CLMM) Math (`src/engine/clmm.ts`)
For capital $V_0$ deployed at entry price $P_0 \in (P_a, P_b)$:
- Virtual liquidity: $L = \frac{V_0}{2\sqrt{P_0} - \frac{P_0}{\sqrt{P_b}} - \sqrt{P_a}}$
- In-range inventory at price $P$: $x(P) = L\left(\frac{1}{\sqrt{P}} - \frac{1}{\sqrt{P_b}}\right)$, $y(P) = L(\sqrt{P} - \sqrt{P_a})$
- Candle range overlap: $\text{overlap} = \frac{\max(0, \min(H_c, P_b) - \max(L_c, P_a))}{H_c - L_c}$
- Impermanent Loss: $\text{IL}(P) = V_{\text{LP}}(P) - V_{\text{HODL}}(P) \le 0$ (verified against the exact analytical v2 identity $-5.719\%$ at $2\times$ price move in `tests/engine.test.ts`).

### Constant-Product Depth Slippage Model (`src/engine/backtest.ts`)
For trade notional $Q$ against effective two-sided pool reserve $R_{\text{eff}}$:
- Price impact: $\text{slippage\_bps} = 10000 \cdot \frac{Q}{R_{\text{eff}} / 2 + Q}$
- Zero look-ahead guarantee: strategy indicators evaluate strictly on candle $t-1$ close and execute on candle $t$ open.

---

## Project Structure

```text
tailrisk-solana/
├── src/
│   ├── types.ts                  # Shared TypeScript domain interfaces
│   ├── clients/
│   │   ├── coingecko.ts          # CoinGecko Onchain Pro/Demo/Public client + anomaly guard
│   │   └── solana.ts             # Direct Solana Mainnet JSON-RPC client & swap decoder
│   ├── engine/
│   │   ├── clmm.ts               # Exact CLMM liquidity, IL, overlap & fee simulator
│   │   ├── backtest.ts           # Survivorship-bias-free DEX strategy backtester
│   │   ├── executionAudit.ts     # Wallet swap execution-quality & slippage auditor
│   │   └── rwaMonitor.ts         # Solana xStocks / RWA cross-venue spread monitor
│   ├── server.ts                 # Zero-dependency HTTP API, Solana Actions & static host
│   └── cli.ts                    # Headless quantitative CLI
├── public/                       # Institutional Quant Workstation UI (HTML/CSS/Canvas JS)
├── tests/
│   └── engine.test.ts            # Deterministic math & decoder unit tests (10/10 passing)
├── docs/screenshots/             # Live real-data screenshots
├── .env.example                  # Clean template (zero secrets)
└── LICENSE                       # MIT
```

---

## License

MIT License — see [LICENSE](LICENSE). Built from scratch starting December 1, 2026.

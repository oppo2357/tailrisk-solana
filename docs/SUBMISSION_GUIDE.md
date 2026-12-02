# Superteam × CoinGecko Long Tail Hackathon — Submission Package

- **Track**: Trading & Financial Markets with CoinGecko Data
- **Listing URL**: https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/
- **Deadline**: December 15, 2026, 23:59 UTC (Winner announcement: December 22, 2026)
- **Prizes**: 1st $3,000 USDC + Lite API ($5,988) · 2nd $2,000 USDC + Lite API · 3rd $1,250 USDC + Lite API

---

## Pre-Submission Checklist

- [x] Built from scratch starting December 1, 2026
- [x] Meaningful core use of CoinGecko Onchain API (7 endpoints, supports Analyst/Pro `x-cg-pro-api-key`, Demo, and zero-key fallback)
- [x] Meaningful Solana integration (live Mainnet JSON-RPC pool program verification, SPL + native SOL balance-delta swap decoding, Phantom/Solflare wallet connect, Solana Actions `/actions.json` + `/api/actions/lp-check`)
- [x] Zero leaked API keys (`.env` gitignored, `.env.example` clean, UI session key stays in memory only)
- [x] `"Data by CoinGecko API"` attribution displayed on header, every chart/table footer, CLI outputs, and JSON/CSV exports
- [x] 4 real-data screenshots committed in `docs/screenshots/`
- [x] Deterministic unit test suite (`npm test` -> 10/10 passing)
- [x] Multi-stage `Dockerfile` ready for 1-command Google Cloud Run live deployment

---

## 1-Command Cloud Run Live Deploy (Optional, Uses GCP Free/Credit Tier)

```bash
gcloud run deploy tailrisk-solana \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars="COINGECKO_API_TIER=pro,COINGECKO_API_KEY=<YOUR_ANALYST_KEY>,SOLANA_RPC_URL=https://api.mainnet-beta.solana.com"
```

---

## 2.5-Minute Demo Video Script (YouTube / Loom / X)

1. **0:00–0:25 — Problem**: Most DeFi LP calculators and DEX backtesters hide two fatal risks on Solana long-tail pools: spoofed/inflated reserves and massive AMM slippage drag. Meet **TailRisk**, powered by CoinGecko API + Solana Mainnet RPC.
2. **0:25–1:05 — CLMM LP Planner**: Show live Orca `SOL/USDC` simulation (±12%, $10k, 7d CoinGecko OHLCV). Highlight live Solana Mainnet RPC account verification (`Orca Whirlpool`, slot, 653 bytes), exact IL vs. Fee accrual chart, active price corridor band, and our Pool Anomaly Guard catching a `$2.3B` spoofed `MONERO/SOL` pool in the sibling table.
3. **1:05–1:45 — Survivorship-Free DEX Backtester**: Switch to `NVDAx/USDC` (Raydium CLMM tokenized NVIDIA stock). Run EMA Crossover (zero look-ahead `t-1 -> t`). Point straight at the gap between **Gross (+7.35%)** and **Net (+0.32%)** — **-$695.80 (-6.96%)** eaten by DEX fees and AMM price impact, with full CSV trade ledger export.
4. **1:45–2:15 — Solana Mainnet Wallet Execution Auditor**: Click "Discover Live Active Mainnet Swappers" (powered by CoinGecko pool trades), click a live trader, decode real Solana RPC balance deltas (`getTransaction`), and compare realized fill prices against CoinGecko historical OHLCV in bps.
5. **2:15–2:40 — Solana xStocks / RWA Spread Monitor & CLI**: Show live cross-venue price dispersion and $1k/$10k/$50k execution impact across `NVDAx`, `TSLAx`, `CRCLx`, `SPYx`, `BRK.Bx`, plus a 5-second flash of `npm test` (10/10 passing) and the headless CLI.

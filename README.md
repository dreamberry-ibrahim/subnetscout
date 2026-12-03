---
title: SubnetScout
emoji: 🧭
colorFrom: indigo
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# 🧭 SubnetScout — Bittensor Subnet Explorer & Health Analyzer

**Every Bittensor subnet, scored live from the chain.**

SubnetScout is a web app that reads the Bittensor blockchain directly and
turns raw on-chain state into something anyone can understand in seconds:
which subnets are earning the network's emission, where the liquidity sits,
how healthy each subnet is, and why. No API key, no wallet, no account —
just the chain, read live.

Built for the **2026 Bittensor Global Hackathon** (Federation, on HackQuest).

> 🎥 **Demo video:** _link to be added at submission_
>
> 🌐 **Live demo:** _link to be added at submission_

---

## What it does

| Feature | Description |
|---|---|
| 📋 **Network Brief** | A plain-language summary of the whole network — subnet count, emission leader, aggregate pool reserves, average health, newest subnet — generated from the live snapshot. |
| 🌐 **Subnet Explorer** | All ~133 subnets in one table: emission share, EMA price, spot price, dTAO pool reserve, neurons, UID capacity, max validators, tempo and age. Sortable and filterable. |
| ❤️ **Health Score** | A transparent, rule-based 0–100 score (with letter grade and a per-component breakdown) for every subnet, computed only from live on-chain data. Formula below — no black box. |
| 🔎 **Subnet Detail** | Click any subnet for its full metric set, health breakdown bars, and a plain-language explanation of its score. |
| 🔌 **JSON API** | `/api/subnets`, `/api/subnet/:netuid`, `/api/brief`, `/api/health` — the same live data for other tools to build on. |

## How it reads the chain (no API key, no SDK)

Most Bittensor dashboards depend on a third-party indexer API — usually
behind an API key. SubnetScout instead talks to the chain itself through
the **official public Finney entrypoint** (`wss://entrypoint-finney.opentensor.ai:443`)
using raw WebSocket JSON-RPC from zero-dependency Node:

1. **Storage keys are computed locally.** A pure-JS xxhash64 implementation
   produces the standard twox128 pallet/item prefixes for `SubtensorModule`
   storage (verified against known test vectors).
2. **Maps are listed and fetched in bulk** with `state_getKeysPaged` and
   `state_queryStorageAt`: `NetworksAdded`, `Tempo`, `SubnetworkN`,
   `MaxAllowedUids`, `MaxAllowedValidators`, `NetworkRegisteredAt`,
   `SubnetTAO`, `SubnetAlphaIn`, `SubnetAlphaOut`, `SubnetMovingPrice`.
3. **Values are SCALE-decoded by hand** (u16 / u64 / the 128-bit fixed-point
   used by `SubnetMovingPrice`, raw ÷ 2³² — verified against live pool spot
   prices).
4. Snapshots are cached server-side for ~2 minutes; if the chain endpoint
   hiccups, the last good snapshot is served and clearly flagged as stale.

The only third-party call is the TAO/USD reference price from CoinGecko's
free public API (no key; fail-soft — the app works without it).

Everything is **read-only**: no wallet connection, no keys, no signing, no
transactions.

## The health score

Each subnet scores 0–100 across five components, all from live chain data:

| Component | Weight | Signal |
|---|---|---|
| Emission weight | 30 | Share of network emission. Under dTAO, emission follows a subnet's EMA price (`SubnetMovingPrice`); share = subnet EMA ÷ Σ EMA. Log-scaled vs the leader. |
| Liquidity | 25 | TAO reserve in the subnet's dTAO pool (`SubnetTAO`). Log-scaled vs the largest pool. |
| Participation | 20 | How full the subnet is: registered neurons (`SubnetworkN`) ÷ its UID capacity (`MaxAllowedUids`). |
| Validator slots | 15 | `MaxAllowedValidators` vs the network maximum — room for decentralized validation. |
| Maturity | 10 | Age in blocks since `NetworkRegisteredAt`, vs the oldest subnet. |

Grades: **A** ≥ 75 · **B** ≥ 60 · **C** ≥ 45 · **D** ≥ 30 · **E** < 30.
Log scaling is used for emission and liquidity because both are heavily
skewed — a linear scale would crush every small subnet to ~0.

## Tech stack

- **Node.js (≥ 22), zero dependencies** — one `node server.js`, nothing to install.
- Vanilla HTML/CSS/JS frontend (no build step).
- Bittensor chain via public WebSocket RPC + CoinGecko free price API.

## Run it

```bash
git clone <this repo>
cd subnet-scout
node server.js
# → http://localhost:3000
```

Optional configuration (copy `.env.example` to `.env`):

| Variable | Purpose |
|---|---|
| `PORT` | Port to serve on (default `3000`) |
| `BITTENSOR_RPC_URL` | Custom Bittensor WebSocket RPC endpoint (defaults to the public Finney entrypoint) |

## Screenshots

| |
|---|
| ![Subnet explorer](docs/screenshot-explorer.png) _Network brief, leaders and the live subnet table_ |

## Roadmap

- Historical snapshots: emission/price/health trends per subnet
- Subnet identity names from the on-chain identity registry
- Metagraph drill-down: top validators and miners per subnet
- Alerts (Telegram/Discord) when a subnet's health or emission share moves sharply
- Optional Taostats API enrichment when a key is provided

## License

MIT

---

*Not financial advice. All data is read live from the Bittensor chain; TAO/USD reference price by CoinGecko.*

# RAILER — Arc USDC Rails

Institutional-grade **USDC infrastructure on Arc Mainnet**: settlement rails, staking yield, x402 HTTP-402 payments, self-hosted banking APIs, a C++ exchange matching engine, and on-chain games funded by a **public prize pool**.

Built for the Nairobi Stock Exchange-style institutional market, B2C fintechs, and everyday users across Africa and Europe. One asset, one chain: **USDC on Arc**.

- Live site (GitHub Pages): https://sdeac2026-dotcom.github.io/RAILER/
- Repository: https://github.com/sdeac2026-dotcom/RAILER

## Why Arc

Arc is Circle's purpose-built blockchain for stablecoin settlement. Verified facts used throughout this repo (sources: docs.arc.io, Chainstack docs, Dwellir):

| Property | Value |
| --- | --- |
| Mainnet chain ID | `5042` (testnet `5042002`) |
| Native gas token | USDC — gas is paid in USDC, no second token |
| Native / ERC-20 decimals | 18 (native) / 6 (ERC-20 interface) |
| Public RPC | `https://rpc.mainnet.arc.io` (wss available) |
| Explorer | https://explorer.arc.io (testnet: explorer.testnet.arc.io) |
| Fee floor | 20 Gwei — about 0.00042 USDC for a 21,000-gas transfer |
| Block time / finality | ~0.5 s blocks, deterministic finality under 1 s, no reorgs |
| Consensus / execution | Malachite (Tendermint BFT) + Reth |
| Native certificates | `arc_getCertificate` JSON-RPC method |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` |

USDC as gas means the "gas token problem" disappears: wallets hold one balance, and fees come out of it. See `docs/ARC-INTEGRATION.md` for the 18-vs-6-decimal gotcha and deployment steps.

## Architecture

```
                       ┌──────────────────────────────┐
                       │        ui/ (React + TS)       │
                       │  on-ramp · stake · games ·    │
                       │  x402 demo · audit viewer     │
                       └──────────────┬───────────────┘
                                      │ HTTPS (API keys)
              ┌───────────────────────┴───────────────────────┐
              │            api/rails (Rust, axum)             │
              │  accounts · transfers · settlement · on-ramp  │
              │  hash-chained audit ledger (bounded memory)   │
              └───────┬───────────────────────┬───────────────┘
                      │                       │
        ┌─────────────▼──────────┐   ┌─────────▼──────────────┐
        │ exchange/matching-engine│   │ api/facilitator (TS)   │
        │ C++ order book,         │   │ x402: HTTP 402 +       │
        │ price-time priority     │   │ EIP-712 signed USDC    │
              │                                       │
              └───────────────┬───────────────────────┘
                              ▼
                 ┌────────────────────────────┐
                 │   Arc Mainnet (chain 5042) │
                 │  contracts/ (Solidity)     │
                 │  StakingVault · Escrow ·   │
                 │  PrizePool · MathGame ·    │
                 │  WordGame · Attestations   │
                 └────────────────────────────┘
```

## Module map

| Path | Language | What it does |
| --- | --- | --- |
| `contracts/` | Solidity (Foundry) | Staking vault, settlement escrow, public prize pool, math + word games, attestation registry |
| `api/rails/` | Rust (axum) | Banking rails REST API: accounts, transfers, settlement, on-ramp quotes, hash-chained audit ledger |
| `api/facilitator/` | TypeScript (viem) | x402 payment facilitator: HTTP 402 negotiation, EIP-712 verification, on-chain USDC settlement |
| `api/sdk/` | Python | Client SDK for the rails API (retries, idempotency, context-managed sessions) |
| `exchange/matching-engine/` | C++17 | Price-time-priority order book for exchange operators (NSE-style workflows) |
| `ui/` | TypeScript (React + Vite) | Operator/retail console: on-ramp, staking, games, x402, audit |
| `docs/` (site) | HTML/CSS/JS | GitHub Pages live dashboard — no build step |
| `tools/` | Python | Word-list Merkle builder (word game), on-chain audit export |

## Quickstart

```bash
# contracts (Foundry) — tests included
cd contracts && forge install foundry-rs/forge-std --no-commit && forge test

# banking rails (Rust)
cd api/rails && cargo run          # listens on :8787

# x402 facilitator (TypeScript)
cd api/facilitator && npm install && npm run build && npm start

# python SDK
cd api/sdk && pip install requests && python -c "import arcusdc; print('ok')"

# matching engine (C++)
cd exchange/matching-engine && cmake -B build && cmake --build build && ./build/engine --smoke

# web console (React)
cd ui && npm install && npm run dev

# static site: open docs/index.html, or enable GitHub Pages (main /docs)
```

Environment variables (never commit secrets): `RAILS_API_KEYS`, `ARC_RPC_URL`, `FACILITATOR_KEY`, `USDC_ADDRESS`. See `SECURITY.md`.

## Theme

Yellow `#FFD60A` · Gold `#D4AF37` · White `#FFFFFF` · Black `#0A0A0C` · Deep blue `#0A1F44` — applied across `ui/` and the Pages site.

## Auditability and safety

- Every contract action emits an event; `tools/audit_export.py` turns on-chain logs into JSONL.
- Rails keeps a hash-chained, bounded (max 10,000 entries) audit log — `GET /v1/audit/head`.
- `AttestationRegistry.sol` records app-level attestations; Arc additionally ships native certificates (`arc_getCertificate`).
- Memory discipline: bounded structures and timer cleanup in every service (see `SECURITY.md`).
- CI runs Foundry tests, cargo test, tsc, python compile, CMake smoke on every push.

## Documentation

`docs/ARCHITECTURE.md` · `docs/ARC-INTEGRATION.md` · `docs/X402.md` · `docs/BANKING-RAILS.md` · `docs/AUDITABILITY.md` · `docs/GAMES.md` · `docs/DEVELOPERS.md`

## Roadmap

1. FIX adapter for exchange operators (NSE-class workflows)
2. Webhooks for settlement events
3. Arc native certificate bridging into the audit ledger
4. Multi-currency on-ramp (EURC) via CCTP

## License

MIT — see `LICENSE`. Arc is a product of Circle; this project is independent and not affiliated.

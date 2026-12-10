# RAILER — Arc USDC Rails

Production-grade **USDC infrastructure on Arc Mainnet**: settlement rails, staking yield, x402 HTTP-402 payments, self-hosted banking APIs with real PSP integrations, a C++ exchange matching engine, and on-chain games funded by a **public prize pool**.

Built for the Nairobi Stock Exchange-style institutional market, B2C fintechs, and everyday users across Africa and Europe. One asset, one chain: **USDC on Arc**.

- Live site (GitHub Pages): https://sdeac2026-dotcom.github.io/RAILER/
- Repository: https://github.com/sdeac2026-dotcom/RAILER
- Production runbook: `PRODUCTION.md`

## Why Arc

Arc is Circle's purpose-built blockchain for stablecoin settlement. Verified facts used throughout this repo (sources: docs.arc.io, Chainstack docs, Dwellir):

| Property | Value |
| --- | --- |
| Mainnet chain ID | `5042` (testnet `5042002`) |
| Native gas token | USDC — gas is paid in USDC, no second token |
| Native / ERC-20 decimals | 18 (native) / 6 (ERC-20 interface) |
| Canonical USDC (ERC-20) | `0x3600000000000000000000000000000000000000` |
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
                       │  x402 probe · accounts        │
                       └──────────────┬───────────────┘
                                      │ HTTPS (API keys)
              ┌───────────────────────┴───────────────────────┐
              │     api/rails (Node 22+, TS, node:sqlite)     │
              │  accounts · KYC · transfers · settlement      │
              │  on-ramp: M-Pesa Daraja · Paystack · Stripe   │
              │  live FX (fail-closed) · hash-chained ledger  │
              └───────┬───────────────────────┬───────────────┘
                      │                       │
        ┌─────────────▼──────────┐   ┌─────────▼──────────────┐
        │ exchange/matching-engine│   │ api/facilitator (TS)   │
        │ C++ order book,         │   │ x402: HTTP 402 +       │
        │ price-time priority     │   │ EIP-712 signed USDC,   │
        │                         │   │ receipt-confirmed      │
        │                         │   │ settlement             │
        └───────────────┬─────────┘   └────────────┬───────────┘
                        └────────────┬─────────────┘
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

| Path | Language | What it does | Tests |
| --- | --- | --- | --- |
| `contracts/` | Solidity (Foundry) | Staking vault, settlement escrow, public prize pool, math + word games, attestation registry; SafeERC20; chain-id + decimals guards on deploy | 15 forge tests |
| `api/rails/` | TypeScript (node:sqlite, viem) | Banking rails: durable SQLite ledger, hash-chained audit, KYC gate, idempotent transfers, on-chain settlement, live FX (fail-closed), M-Pesa/Paystack/Stripe on-ramp + signature-verified webhooks. **Business layer**: partner tiers (sandbox→institutional), self-service signup, per-tier RPM + daily on-ramp caps, tiered FX spread (75/50/35/25 bps) | 26 tests |
| `api/facilitator/` | TypeScript (viem) | x402 facilitator: 402 negotiation, EIP-712 verification on-chain, nonce replay protection, receipt-confirmed settlement; refuses to start without full config | 8 tests (2 E2E on anvil) |
| `api/sdk/` | Python | Client SDK: retries, idempotency, context-managed sessions, **x402 payer signing** (pure-stdlib secp256k1 + EIP-712, cross-verified against the facilitator), `signup()` / `me()` / `products()` / key lifecycle | 14 pytest |
| `exchange/matching-engine/` | C++17 | Price-time-priority order book, RAII, header-only | smoke + interactive |
| `ui/` | TypeScript (React + Vite) | Operator console wired to rails only — no demo mode | tsc strict + build |
| `docs/` (site) | HTML/CSS/JS | GitHub Pages live dashboard — no build step | — |
| `tools/` | Python | Merkle dictionary builder, on-chain audit export, **offline audit-chain verifier** | self-test |

## Quickstart

```bash
make check      # verify toolchains
make all        # build + test every module

# or individually:
make contracts          # forge build + test (15 tests)
make rails              # tsc + node:test (16 tests)
make facilitator        # tsc + node:test (8 tests)
make facilitator-e2e    # + EIP-712 E2E on a local anvil
make sdk                # pytest (9 tests)
make engine             # g++ smoke
make ui                 # production build

make deploy-local       # full contract stack on a local anvil (chain 5042)
```

## Production

Every service fails closed — missing env vars stop the boot, unreachable FX
means 503 (never a stale quote), missing settlement key means transfers stay
`pending` (never fake-settled), and the facilitator has no verify-only mode.

```bash
cp .env.rails.example api/rails/.env        # fill in real values
cp .env.facilitator.example api/facilitator/.env
# then follow PRODUCTION.md
```

Environment variables (never commit secrets): `RAILS_API_KEYS`, `RAILS_DB`,
`RAILS_SETTLEMENT_KEY`, `ARC_RPC_URL`, `USDC_ADDRESS`, `PAY_TO`,
`FACILITATOR_KEY`, `MPESA_*`, `PAYSTACK_*`, `STRIPE_*`. Full inventory in
`SECURITY.md`.

## Theme

Yellow `#FFD60A` · Gold `#D4AF37` · White `#FFFFFF` · Black `#0A0A0C` · Deep blue `#0A1F44` — applied across `ui/` and the Pages site.

## Auditability and safety

- Every contract action emits an event; `tools/audit_export.py` turns on-chain logs into JSONL.
- Rails keeps a durable hash-chained audit ledger in SQLite — `GET /v1/audit/head`, verified offline by `tools/audit_verify.py`.
- `AttestationRegistry.sol` records app-level attestations; Arc additionally ships native certificates (`arc_getCertificate`).
- Memory discipline: bounded structures and timer cleanup in every service (see `SECURITY.md`).
- CI runs the full matrix — Foundry, both TS services, pytest, g++, Vite build — on every push and PR.

## Selling access (business layer)

- `GET /v1/products` — public catalog: tiers (rpm, daily on-ramp cap, FX spread bps) and every product with its entry gate.
- `POST /v1/partners/signup` — self-service, no auth; starts at sandbox; returns a **one-time** API key (SHA-256 stored).
- `GET /v1/me` — your tier, limits, usage today, entitled products.
- `POST /v1/partners/:id/keys`, `POST /v1/keys/revoke` — key lifecycle (self-serve within limits).
- Operator: `GET /v1/partners`, `POST /v1/partners/:id/tier`, `POST /v1/partners/:id/status`.
- Anyone without a key still pays per request via x402 (no account, no signup).

Commercial figures (spread bps, caps) are engineering defaults; the business-system design document marks them as proposals for approval.

## Documentation

`PRODUCTION.md` · `docs/ARCHITECTURE.md` · `docs/ARC-INTEGRATION.md` · `docs/X402.md` · `docs/BANKING-RAILS.md` · `docs/AUDITABILITY.md` · `docs/GAMES.md` · `docs/DEVELOPERS.md`

## Roadmap

1. FIX adapter for exchange operators (NSE-class workflows)
2. Arc native certificate bridging into the audit ledger
3. Multi-currency on-ramp (EURC) via CCTP

## License

MIT — see `LICENSE`. Arc is a product of Circle; this project is independent and not affiliated.

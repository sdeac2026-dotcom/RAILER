# Architecture

RAILER is a monorepo of independent services around one ledger of record: **Arc Mainnet (chain 5042)**, where USDC is both the settlement asset and the gas token.

```
                    ┌────────────────────────┐
                    │   ui/  (React + TS)    │
                    │ on-ramp·stake·games·402│
                    └───────────┬────────────┘
                                │ HTTPS, bearer API keys
                    ┌───────────▼────────────┐
                    │  api/rails (Rust/axum) │
                    │ accounts · transfers   │
                    │ anchoring · on-ramp    │
                    │ hash-chained audit log │
                    └───┬───────────────┬────┘
                        │               │
      ┌─────────────────▼──┐      ┌─────▼─────────────────┐
      │ exchange/          │      │ api/facilitator (TS)  │
      │ matching-engine    │      │ x402: 402 + EIP-712   │
      │ (C++ order book)   │      │ verify + settle       │
      └────────────────────┘      └─────┬─────────────────┘
                                        │ transferFrom (ERC-20 USDC)
                            ┌───────────▼────────────────┐
                            │  Arc Mainnet · contracts/ │
                            │  Vault Escrow PrizePool   │
                            │  MathGame WordGame        │
                            │  AttestationRegistry      │
                            └───────────────────────────┘
```

## Module boundaries

| Module | Owns | Never does |
| --- | --- | --- |
| `contracts/` | On-chain state, payouts, escrow locks, attestations | Key management, off-chain quoting |
| `api/rails` | Off-chain accounts, idempotent transfers, audit chain, on-ramp quotes | Hold private keys of customers |
| `api/facilitator` | x402 verification + pull settlement | Custody beyond the facilitator allowance |
| `exchange/matching-engine` | Price-time-priority matching | Settlement (delegates to escrow) |
| `ui/` | Presentation + demo mode | Business rules (all math server/chain-side) |

## Data flows

**Retail on-ramp (B2C).** The console asks `rails` for a quote (`GET /v1/onramp/quote?fiat=KES&amount=1000`); rails applies its FX table minus 1% fee; the acquisition provider delivers USDC; rails credits the account (`POST /v1/accounts/:id/credit`); the ledger entry lands in the hash-chained audit log.

**Institutional settlement.** An operator books a transfer with an `Idempotency-Key` header, then anchors it on-chain via `SettlementEscrow.create(ref, payee, amount, ttl)`. `POST /v1/transfers/:id/settle { onchain_tx }` records the Arc transaction hash; the transfer becomes `anchored`. `tools/audit_export.py` can later export the matching on-chain events as JSONL.

**x402 machine payments.** An agent requests a paid resource; the facilitator replies `402` with `X-PAYMENT-Requirements`; the agent re-sends with `X-PAYMENT` (base64url EIP-712-signed Payment); the facilitator verifies the signature, expiry, amount, chain and asset, then settles with an ERC-20 `transferFrom(payer, payTo, amount)` on Arc and returns `200`.

**Games.** Sponsors fund rounds (`PrizePool.contribute`, `MathGame.openRound`, `WordGame.openPuzzle`); players submit answers/words; the contracts verify on-chain (`_apply`, `MerkleProof.verify` + letter fitting) and pay winners from the round fund in the same transaction.

## Deployment topology

- One `rails` instance per environment; API keys via `RAILS_API_KEYS` (comma-separated).
- One `facilitator` per paying domain; `FACILITATOR_KEY` env only, never committed; payers grant it an ERC-20 allowance.
- Contracts deployed once via `contracts/script/Deploy.arc.s.sol`; addresses recorded in the deploy log and pinned in the UI via env.
- The Pages site (`docs/`) is static; it probes the public RPC and falls back to simulation.

## Failure and safety model

- Off-chain transfers are idempotent; replays return the original record.
- Escrow funds revert to the payer after expiry (`revoke`), or release on payee confirmation (`confirm`).
- Every mutation appends to the rails audit chain (`sha256(prev ‖ seq ‖ kind ‖ payload)`); heads are pollable via `/v1/audit/head`.
- History is bounded (10,000 entries) — memory stays flat under load.

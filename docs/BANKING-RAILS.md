# Banking rails

`api/rails` is the self-hosted REST layer institutions point their systems at — the same surface the React console and the Python SDK use. Rust/axum, one binary, no database required for evaluation (the ledger is in-memory with a bounded, hash-chained audit log; swap in Postgres for production persistence).

## Authentication

`Authorization: Bearer <key>`. Keys are configured at boot via `RAILS_API_KEYS` (comma-separated) and stored only as SHA-256 digests; comparisons are constant-time. Missing the variable allows a single `dev-key` for local development and prints a loud warning — never in production.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | liveness (no auth) |
| POST | `/v1/accounts` | create account `{ "label": "…" }` |
| GET | `/v1/accounts` | list accounts |
| GET | `/v1/accounts/:id` | fetch one account |
| POST | `/v1/accounts/:id/credit` | on-ramp credit `{ "amount_micro": … }` |
| POST | `/v1/transfers` | book transfer, `Idempotency-Key` header respected |
| GET | `/v1/transfers` | list recent transfers (bounded) |
| GET | `/v1/transfers/:id` | fetch one transfer |
| POST | `/v1/transfers/:id/settle` | anchor on Arc: `{ "onchain_tx": "0x…" }` |
| GET | `/v1/audit/head` | audit chain head `{ seq, head, total_events }` |
| POST | `/v1/attestations` | append attestation `{ subject, data_hash, uri }` |
| GET | `/v1/onramp/quote?fiat=KES&amount=1000` | USDC quote after 1% fee |

Amounts are micro-USDC (6 decimals) integers. Errors are `{ "error": "…" }` with 400/401/404/409.

## Idempotency

Supply `Idempotency-Key: <uuid>` on `POST /v1/transfers`. A replayed key returns the original record verbatim — safe retries across network blinks. The Python SDK generates keys automatically.

## Settlement lifecycle

```
booked ──settle(onchain_tx)──▶ anchored
```

`anchored` means the matching Arc transaction (typically `SettlementEscrow.create/confirm` or a direct ERC-20 transfer) is recorded on the transfer. The on-chain events remain the ledger of record; `tools/audit_export.py` mirrors them to JSONL for archiving.

## On-ramp quotes

`GET /v1/onramp/quote` applies a fixed FX table (KES 129, NGN 1550, EUR 0.92, USD 1) minus a 1% acquisition fee, returning USDC to 6 decimals. Swap the table for a live feed in production; the shape stays the same.

## NSE-style integration (roadmap)

The matching engine (`exchange/matching-engine`, C++) gives exchange operators a price-time-priority book today; the planned FIX adapter maps New Order / Cancel to the engine and Allocation/Settlement instructions to `SettlementEscrow`, so DvP completes on Arc with the escrow holding USDC until both legs confirm.

## Memory discipline

Ledger history and transfer storage are ring buffers capped at 10,000 entries — memory stays flat no matter how long the process runs. Shutdown is graceful (`ctrl_c` → drain). See `SECURITY.md` for the full checklist.

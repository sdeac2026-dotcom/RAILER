# Security policy

## Secrets

- All credentials live in environment variables: `RAILS_API_KEYS`, `RAILS_DB`, `RAILS_SETTLEMENT_KEY`, `ARC_RPC_URL`, `USDC_ADDRESS`, `PAY_TO`, `FACILITATOR_KEY`, `MPESA_*`, `PAYSTACK_*`, `STRIPE_*`. None are ever committed.
- `.env` and `*.key` are gitignored. If a secret lands in a commit or a chat, treat it as burned: revoke it immediately and issue a new one.
- Never paste tokens into chat, tickets, or logs. If someone pastes one to you, tell them to revoke it — do not forward it.
- Rails stores API keys only as SHA-256 digests and compares them in constant time (`crypto.timingSafeEqual`).
- The facilitator key grants pull-settlement power (ERC-20 `transferFrom` within payer allowances). Keep it in a dedicated hot wallet with a small allowance ceiling.
- PSP webhook endpoints authenticate with provider signatures: Paystack HMAC-SHA512, Stripe v1 signed webhooks (5-minute window, timing-safe), M-Pesa callback URL secrecy.

## Partner API keys

- Partner keys (`rk_…`) are generated server-side (24 random bytes), returned once, and stored only as SHA-256 hashes — the same discipline as env keys.
- Key comparison is constant-time over digests (`crypto.timingSafeEqual`).
- Suspending or revoking a partner atomically revokes every active key in the same transaction.
- Rate limiting is per-partner fixed-window; caps are per-UTC-day and enforced before any PSP call.

## Fail-closed design

- Rails and the facilitator refuse to start with incomplete configuration — no defaults for secrets, no verify-only mode.
- FX quotes return 503 when the provider is unreachable; there is no fallback rate.
- Transfers stay `pending` unless an on-chain settlement receipt confirms; failures reverse atomically.
- On-ramp credits are exactly-once per provider reference (`creditOnRamp` guards the order state).
- The deploy script refuses non-Arc chains and non-6-decimal "USDC".

## Memory-safety checklist (no leaks)

- **TypeScript (rails)** — SQLite in WAL mode with transactions; graceful shutdown drains in-flight requests. No unbounded structures: history lives in the DB, not RAM.
- **TypeScript (facilitator)** — the nonce map is TTL-swept and hard-capped (10,000); the sweeper timer is `unref()`'d; fetches abort on timeout.
- **TypeScript (UI)** — every `setInterval` is cleared on unmount; requests use `AbortSignal.timeout`.
- **Python** — `requests.Session` is context-managed and always closed; the SDK works as a `with` block.
- **C++** — STL containers only, RAII, zero raw `new`/`delete`; the book's index is cleaned on every fill/cancel.
- **Solidity** — checks-effects-interactions; `nonReentrant` on all payout paths; `SafeERC20` on every token movement; overflow-checked arithmetic (0.8.x).

## Dependencies

Deliberately tiny: `viem`, `forge-std`, `requests`, `pycryptodome`, and Node's built-ins (`node:http`, `node:sqlite`, `node:crypto`). Contracts import no external Solidity libraries — every line is auditable in-tree.

## Auditing

- On-chain: every mutation emits an event; export via `tools/audit_export.py` (JSONL + SHA-256 manifest).
- Off-chain: hash-chained ledger in SQLite, head at `GET /v1/audit/head`; verify the full chain offline with `tools/audit_verify.py --db <RAILS_DB>`.
- Run `make all` before trusting any deployment (CI does this on every push).
- Commission an independent audit before moving real value; publish the report in this repository.

## Reporting

Open a GitHub security advisory on this repository. Do not open public issues for exploitable findings.

# Security policy

## Secrets

- All credentials live in environment variables: `RAILS_API_KEYS`, `ARC_RPC_URL`, `USDC_ADDRESS`, `PAY_TO`, `FACILITATOR_KEY`. None are ever committed.
- `.env` and `*.key` are gitignored. If a secret lands in a commit or a chat, treat it as burned: revoke it immediately and issue a new one.
- Never paste tokens into chat, tickets, or logs. If someone pastes one to you, tell them to revoke it — do not forward it.
- Rails stores API keys only as SHA-256 digests and compares them in constant time (`subtle`).
- The facilitator key grants pull-settlement power (ERC-20 `transferFrom` within payer allowances). Keep it in a dedicated hot wallet with a small allowance ceiling.

## Memory-safety checklist (no leaks)

- **Rust** — ownership + RAII; no `unsafe`. Bounded ring buffers (`VecDeque`, capped at 10,000) so rails memory stays flat under load. Graceful shutdown drains in-flight requests.
- **TypeScript** — every `setInterval` is either `unref()`'d (facilitator sweeper) or cleared on hide (Pages site). Fetches abort on timeout (`AbortController` / `AbortSignal.timeout`). The nonce map is hard-capped and swept.
- **Python** — `requests.Session` is context-managed and always closed; the SDK works as a `with` block.
- **C++** — STL containers only, RAII, zero raw `new`/`delete`; the book's index is cleaned on every fill/cancel.
- **Solidity** — checks-effects-interactions; `nonReentrant` on all payout paths; loops are bounded by caller-supplied arrays with overflow-checked arithmetic (0.8.x).

## Dependencies

Deliberately tiny: `viem`, `axum/tokio`, `forge-std`, `requests`, `pycryptodome`. Contracts import no external Solidity libraries — every line is auditable in-tree.

## Auditing

- On-chain: every mutation emits an event; export via `tools/audit_export.py` (JSONL + SHA-256 manifest).
- Off-chain: hash-chained ledger, head at `GET /v1/audit/head`; sample it periodically to detect retroactive edits.
- Run `forge test`, `cargo test`, `tsc`, and `./build/engine --smoke` before trusting any deployment (CI does this on every push).
- Commission an independent audit before moving real value; publish the report in this repository.

## Reporting

Open a GitHub security advisory on this repository. Do not open public issues for exploitable findings.

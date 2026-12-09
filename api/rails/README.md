# rails — banking rails API

Rust · axum · port 8787. Institutional accounts, idempotent transfers, on-chain anchoring, on-ramp quotes, and a hash-chained audit ledger. See `docs/BANKING-RAILS.md` for the full contract.

## Run

```bash
RAILS_API_KEYS="change-me-1,change-me-2" cargo run --release
```

## Try it

```bash
KEY=change-me-1
curl -s -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
     -d '{"label":"nse-member"}' http://127.0.0.1:8787/v1/accounts

curl -s -H "Authorization: Bearer $KEY" \
     "http://127.0.0.1:8787/v1/onramp/quote?fiat=KES&amount=10000"

curl -s -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
     -H "Idempotency-Key: 7b2f" \
     -d '{"from":"acct_00000001","to":"acct_00000002","amount_micro":2500000,"memo":"T+0 leg"}' \
     http://127.0.0.1:8787/v1/transfers

curl -s -H "Authorization: Bearer $KEY" http://127.0.0.1:8787/v1/audit/head
```

## Notes

- Amounts are micro-USDC integers (6 decimals) — the ERC-20 profile on Arc.
- History and transfer storage are ring buffers capped at 10,000 entries: flat memory, forever.
- The ledger is in-memory for evaluation; persist the audit chain to Postgres for production.
- `cargo test` runs the unit tests; `cargo fmt` before committing.

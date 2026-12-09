# rails — banking API on Arc Mainnet (Node/TS, node:sqlite, viem)

Institutional accounts, KYC-gated idempotent transfers, on-chain settlement,
live fail-closed FX, M-Pesa/Paystack/Stripe on-ramp adapters, and a durable
hash-chained audit ledger. Port from the original Rust design to Node 22+
(`node:sqlite`) with identical semantics; see docs/BANKING-RAILS.md.

## Fail-fast configuration

The service refuses to start unless every required variable is present:

| Variable | Required | Purpose |
| --- | --- | --- |
| `RAILS_API_KEYS` | yes | comma-separated bearer keys (stored as SHA-256 digests) |
| `RAILS_DB` | yes | SQLite path (WAL). `:memory:` only in tests |
| `ARC_RPC_URL` | yes | Arc RPC (`https://rpc.mainnet.arc.io`) |
| `USDC_ADDRESS` | yes | canonical `0x3600000000000000000000000000000000000000` |
| `PAY_TO` | yes | treasury address for settlement legs |
| `RAILS_PORT` | no (8787) | listen port |
| `RAILS_SETTLEMENT_KEY` | no | hot-wallet key for on-chain legs; absent = transfers stay `pending` (never silently settled) |
| `RAILS_KYC_REQUIRED` | no (true) | reject transfers/on-ramp for un-KYC'd accounts |
| `FX_URL` | no | live FX provider (exchangerate-api format) |
| `MPESA_*`, `PAYSTACK_*`, `STRIPE_*` | no | complete blocks enable the respective adapter |

## Run

```bash
cp ../../.env.rails.example .env  # fill in real values
npm install && npm run build
set -a; source .env; set +a
npm start
```

## Test

```bash
npm test          # 16 tests: ledger, FX fail-closed, adapters, webhooks, HTTP
```

## Endpoints

See docs/BANKING-RAILS.md for the full contract: `/health`, `/v1/accounts`,
`/v1/accounts/:id/kyc`, `/v1/transfers` (Idempotency-Key), `/v1/onramp/quote`,
`/v1/onramp/{mpesa,paystack,stripe}`, `/webhooks/{mpesa,paystack,stripe}`,
`/v1/audit/head`, `/v1/audit`.

## Audit verification

```bash
python3 ../../tools/audit_verify.py --db <RAILS_DB>
```

re-computes every hash link offline.

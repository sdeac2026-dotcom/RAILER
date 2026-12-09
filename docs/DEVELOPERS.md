# Developers

One repo, five languages, one chain. Each module builds and runs independently.

## Layout

```
contracts/            Solidity + Foundry (src, script, test)
api/rails/            Rust service (axum)
api/facilitator/      TypeScript x402 service (viem, node:http)
api/sdk/              Python client package (arcusdc)
exchange/matching-engine/   C++17 header-only book + CLI
ui/                   React + TypeScript + Vite
docs/                 engineering docs + static Pages site
tools/                python utilities (merkle builder, audit export)
```

## Quickstarts

```bash
# Solidity — unit tests for vault math, games, escrow
cd contracts && forge install foundry-rs/forge-std --no-commit && forge test

# Rust — banking rails on :8787
cd api/rails && RAILS_API_KEYS=dev-key cargo run

# TypeScript — x402 facilitator on :8080 (verify-only without a key)
cd api/facilitator && npm install && npm run build && npm start

# Python — SDK against rails
cd api/sdk && pip install -e . && python - <<'PY'
from arcusdc import ArcUSDCClient
with ArcUSDCClient("http://127.0.0.1:8787", "dev-key") as c:
    print(c.create_account("demo"))
    print(c.onramp_quote("KES", 1000))
PY

# C++ — matching engine smoke + interactive book
cd exchange/matching-engine && cmake -B build && cmake --build build
./build/engine --smoke && ./build/engine

# React console on :5173 (proxies /v1 to rails)
cd ui && npm install && npm run dev
```

## Ports

| Service | Port |
| --- | --- |
| rails | 8787 |
| facilitator | 8080 |
| ui dev server | 5173 |

## Environment

| Variable | Used by | Meaning |
| --- | --- | --- |
| `RAILS_API_KEYS` | rails | comma-separated bearer keys (SHA-256 stored) |
| `ARC_RPC_URL` | facilitator, tools | Arc JSON-RPC (default public mainnet) |
| `USDC_ADDRESS` | facilitator, deploy script | canonical USDC ERC-20 on Arc |
| `PAY_TO` | facilitator | treasury for x402 receipts |
| `FACILITATOR_KEY` | facilitator | hex private key, env only |
| `VITE_API_BASE` | ui | rails base URL; empty = demo mode |

## Style rules

- Rust: `rustfmt` defaults; no `unsafe`.
- TypeScript: strict mode; no `any` in exported signatures.
- Python: stdlib + `requests` only; type hints; sessions always closed.
- C++: C++17, STL only, RAII — no raw `new`/`delete`.
- Solidity: 0.8.24, checks-effects-interactions, `nonReentrant` on payout paths, events on every mutation.

## Troubleshooting

- **403 from GitHub writes** — plugin authorization is read-only; use a properly scoped credential and never paste tokens in chat.
- **facilitator 402 loop** — you are seeing the negotiation working; attach `X-PAYMENT` to complete it.
- **ui shows demo data** — set `VITE_API_BASE=http://127.0.0.1:8787` and restart `npm run dev`.
- **`forge test` can't find Test** — run `forge install foundry-rs/forge-std --no-commit` first.

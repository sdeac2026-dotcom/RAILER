# RAILER — production runbook

This is what "production ready" means for this repo: every service fails
closed, every secret comes from the environment, every state change is either
on-chain or in a hash-chained ledger, and every module has a test suite that
must pass before deploy.

## 1. Contracts → Arc Mainnet (chain 5042)

```bash
export ARC_RPC_URL=https://rpc.mainnet.arc.io
export OWNER=0x<operations address>
export OPERATOR=0x<rounds operator>          # optional, defaults to OWNER
export YIELD_DISTRIBUTOR=0x<revenue wallet>  # optional, defaults to OWNER
cd contracts
forge script script/Deploy.arc.s.sol --rpc-url $ARC_RPC_URL --broadcast
```

The script hard-fails unless: chain id is 5042/5042002, and the token at
`USDC_ADDRESS` (default: canonical `0x360000…0000`) reports 6 decimals.
Rehearse first with `make deploy-local` (full stack on a local anvil).

Record the deployed addresses from the run log; they are the contract
governance surface. Funding: USDC for gas (18 decimals native) and round
funding via ERC-20 (6 decimals).

## 2. Rails (banking API)

```bash
cd api/rails
cp ../../.env.rails.example .env   # fill in: API keys, DB path, RPC, addresses, PSP blocks
npm ci && npm run build
set -a; source .env; set +a
npm start                          # listens :8787
```

- SQLite ledger in WAL mode; survives restarts (verified by test + smoke).
- `RAILS_SETTLEMENT_KEY` absent ⇒ transfers stay `pending` — never fake-settled.
- FX quotes fail closed (503) when the provider is unreachable — no fallback rate.
- KYC is enforced before transfers and on-ramp when `RAILS_KYC_REQUIRED=true` (default).

Systemd unit sketch:

```ini
[Unit]
Description=RAILER rails
After=network-online.target

[Service]
EnvironmentFile=/etc/railer/rails.env
ExecStart=/usr/bin/node /opt/railer/api/rails/dist/server.js
Restart=always
User=railer

[Install]
WantedBy=multi-user.target
```

## 3. Facilitator (x402)

```bash
cd api/facilitator
cp ../../.env.facilitator.example .env   # FACILITATOR_KEY is REQUIRED
npm ci && npm run build
set -a; source .env; set +a
npm start    # self-check: chain id + USDC decimals, then listens :8080
```

The hot wallet needs native USDC for gas and payer ERC-20 allowances to pull
from. Keep the allowance ceiling small.

## 4. UI console

```bash
cd ui
VITE_API_BASE=https://rails.example.com \
VITE_X402_URL=https://facilitator.example.com \
npm ci && npm run build    # static dist/ behind any TLS terminator
```

No demo mode: without `VITE_API_BASE` the console says so instead of showing
numbers. The marketing site on GitHub Pages is separate (docs/).

## 5. Exchange engine

```bash
cd exchange/matching-engine
cmake -B build && cmake --build build
./build/engine --smoke
```

## 6. Verification before every release

```bash
make all        # contracts, rails, facilitator, sdk, engine, ui, tools
make facilitator-e2e   # adds the on-anvil EIP-712 E2E suite
```

CI (.github/workflows/ci.yml) runs the same matrix on every push/PR.

## 7. Operational duties

- **Key rotation**: `RAILS_API_KEYS` is a list — rotate by appending, then
  removing the old key and restarting.
- **Audit export**: `python3 tools/audit_export.py --rpc … --address <contract> --out events.jsonl`
  for on-chain events; `python3 tools/audit_verify.py --db <RAILS_DB>` for the
  ledger chain.
- **Backups**: copy the SQLite file (WAL checkpoint on clean shutdown).
- **Monitoring**: `/health` returns adapter availability and settlement
  readiness; alert on `settlement_ready: false` and any 503 rate on quotes.

## 8. Business layer operations

- **Signup is open** (`POST /v1/partners/signup`); every partner starts at sandbox: 60 rpm, 500 USDC/day on-ramp, 75 bps spread, no settlement.
- **Upgrades are operator actions** (`POST /v1/partners/:id/tier` with an env key) after KYC review — limits follow the partner's keys immediately.
- **Abuse controls**: per-key fixed-window RPM (429 with tier hint), daily on-ramp caps (429 with cap detail), suspend/revoke kills every key atomically (`POST /v1/partners/:id/status`).
- **Key hygiene**: keys are stored as SHA-256 hashes; the plaintext is shown once at issuance. Rotate by issuing a new key, then revoking the old one.
- **Metering**: `daily_usage` accumulates on-ramp micro per UTC day; expose to finance via SQL or a future export endpoint.
- Every business event (signup, tier change, key issue/revoke, status change) is appended to the same hash-chained audit ledger — verify with `tools/audit_verify.py`.

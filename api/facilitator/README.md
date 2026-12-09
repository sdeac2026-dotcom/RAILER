# facilitator — x402 on Arc

TypeScript · viem · node:http · port 8080. HTTP 402 negotiation, EIP-712
payment verification (ecrecover via the chain), nonce replay protection, and
pull settlement (`transferFrom`) **confirmed by receipt**.

**Fail-closed**: the service refuses to start without a complete config —
there is no verify-only mode.

| Variable | Required | Purpose |
| --- | --- | --- |
| `ARC_RPC_URL` | yes | Arc RPC |
| `USDC_ADDRESS` | yes | canonical `0x3600000000000000000000000000000000000000` |
| `PAY_TO` | yes | receiving address |
| `FACILITATOR_KEY` | yes | funded hot wallet (needs USDC gas + payer allowances) |
| `PRICE_MICRO` | no (500000) | price of the paid endpoint in 6-decimal units |
| `PORT` | no (8080) | listen port |

## Run

```bash
cp ../../.env.facilitator.example .env
npm install && npm run build
set -a; source .env; set +a
npm start
```

Startup self-check verifies the chain id (5042/5042002) and USDC decimals (6)
before listening.

## Test

```bash
npm test                    # offline suite (config, store, 402, decode, settlement failure)
ARC_TEST_RPC=http://127.0.0.1:8545 npm test   # + on-anvil EIP-712 E2E (anvil --chain-id 5042)
```

## Paying (Python SDK)

```python
from arcusdc import ArcUSDCClient
header = ArcUSDCClient.pay_x402(private_key, pay_to, amount_micro=500_000)
requests.get(url, headers={"X-PAYMENT": header})
```

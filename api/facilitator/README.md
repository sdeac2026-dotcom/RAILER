# facilitator — x402 on Arc

TypeScript · viem · node:http · port 8080. Implements the x402 flow end-to-end on Arc Mainnet (chain 5042): HTTP 402 negotiation, EIP-712 payment verification, nonce deduplication, and pull settlement (`transferFrom`) in USDC. Full profile in `docs/X402.md`.

## Run

```bash
npm install && npm run build
ARC_RPC_URL=https://rpc.mainnet.arc.io \
USDC_ADDRESS=0x… \
PAY_TO=0x… \
FACILITATOR_KEY=0x… \
npm start
```

Without `FACILITATOR_KEY` the service runs in **verify-only** mode: payments are fully checked but settlement is simulated — ideal for demos and CI.

## Try it

```bash
curl -i http://127.0.0.1:8080/v1/data/paid
# HTTP/1.1 402 Payment Required
# X-PAYMENT-Requirements: {"scheme":"exact","network":"5042",…}

# a signed client re-sends with the payment attached:
curl -i -H "X-PAYMENT: eyJwYXlsb2FkI…solidity" http://127.0.0.1:8080/v1/data/paid
# HTTP/1.1 200 OK  + settlement receipt
```

## Safety

- The facilitator key lives only in `FACILITATOR_KEY`; never commit it, never paste it in chat.
- Wrong chain, wrong asset, underpaid, expired, bad signature, and nonce replay are all rejected before any state changes.
- The payer grants the facilitator an ERC-20 allowance; the client never exposes a key to the server.
- Nonce store: TTL 60 s, hard cap 10,000, sweeper `unref()`'d — flat memory, clean exit.

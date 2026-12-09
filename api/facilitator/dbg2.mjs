import { privateKeyToAccount } from "viem/accounts";
import { ARC_CHAIN_ID, PAYMENT_TYPES } from "./src/x402/types.ts";

const payload = {"x402Version": 1, "scheme": "exact", "network": "5042", "payTo": "0x1111111111111111111111111111111111111111", "asset": "0x3600000000000000000000000000000000000000", "amount": "500000", "memo": "", "expiration": 1796827727, "signer": "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", "nonce": "2ecc29df69d771c8b63a1e70b9c34b58"};
const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
await payer.signTypedData({
  domain: { name: "x402", version: "1", chainId: ARC_CHAIN_ID, verifyingContract: payload.payTo },
  types: PAYMENT_TYPES,
  primaryType: "Payment",
  message: {
    x402Version: 1n, scheme: "exact", network: 5042n, payTo: payload.payTo,
    asset: payload.asset, amount: 500000n, memo: "",
    expiration: 1796827727n, signer: payload.signer, nonce: payload.nonce,
  },
});

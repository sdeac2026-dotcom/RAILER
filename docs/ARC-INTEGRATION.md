# Arc integration

Everything RAILER needs to know about Arc Mainnet. Facts verified against the official docs and tooling pages (docs.arc.io, Chainstack, Dwellir) on 2026-12-09.

## Network constants

| Property | Arc Mainnet | Arc Testnet |
| --- | --- | --- |
| Chain ID | `5042` (`0x13b2`) | `5042002` (`0x4cef52`) |
| Public RPC | `https://rpc.mainnet.arc.io` | faucet.circle.com for test USDC; RPC from your provider |
| WebSocket | `wss://rpc.mainnet.arc.io` | — |
| Explorer | https://explorer.arc.io | https://explorer.testnet.arc.io |
| Native gas | USDC | USDC |
| Native decimals | 18 | 18 |
| Fee floor | 20 Gwei (≈0.00042 USDC per 21,000-gas transfer) | 20 Gwei |
| Block time / finality | ~0.5 s / <1 s, deterministic, no reorgs | same |
| Consensus / execution | Malachite BFT (Tendermint family) + Reth | same |

Arc is built by Circle (Arc Network Services LLC). Mainnet went public 16 September 2026 with 11 founding institutional validators.

## USDC has two faces — the 10^12 gotcha

- The **native** currency (what pays gas, `msg.value`) uses **18 decimals** — wei-style, exactly like ETH.
- The **ERC-20 interface** to USDC uses **6 decimals**, like every USDC contract.

`formatEther` / `from_wei(..., "ether")` are correct for the native balance. Treating the gas balance as 6-decimal USDC puts you out by a factor of 10^12. RAILER's contracts operate on the ERC-20 profile (6 decimals, `e6` in tests); gas is native (18 decimals) and priced in USDC by the protocol — there is no second token to hold.

## Native certificates (attestations)

Arc ships native certificates via JSON-RPC:

```js
const cert = await provider.send("arc_getCertificate", [roundNumber]);
// { round, signatures: [...] }
```

RAILER adds an application-level `AttestationRegistry.sol` for durable, human-readable attestations (schema, subject, data hash, URI). See `docs/AUDITABILITY.md`.

## viem

viem ships an `arc` chain definition; or declare it:

```ts
import { defineChain } from "viem";
export const arc = defineChain({
  id: 5042,
  name: "Arc",
  nativeCurrency: { decimals: 18, name: "USDC", symbol: "USDC" },
  rpcUrls: { default: { http: ["https://rpc.mainnet.arc.io"] } },
});
```

`api/facilitator` uses this shape (see `src/x402/types.ts`).

## Deploying contracts

```bash
cd contracts
forge install foundry-rs/forge-std --no-commit
export ARC_RPC_URL=https://rpc.mainnet.arc.io
export USDC_ADDRESS=0x…        # canonical USDC ERC-20 on Arc (6 decimals)
export OWNER=0x…               # owner/operations address
forge script script/Deploy.arc.s.sol --rpc-url $ARC_RPC_URL --broadcast
```

The script logs every deployed address. On testnet, fund the deployer at faucet.circle.com. A plain transfer costs ≈0.00042 USDC of gas; a game `submit` is well under 0.01 USDC.

## Wallets

MetaMask: Add custom network → RPC `https://rpc.mainnet.arc.io`, chain ID `5042`, symbol `USDC`, explorer `https://explorer.arc.io`.

## Sources

- https://docs.arc.io/arc/references/connect-to-arc
- https://docs.arc.io/arc/concepts/system-overview
- https://docs.chainstack.com/docs/arc-tooling
- https://www.dwellir.com/blog/what-is-arc

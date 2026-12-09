# contracts/

Solidity 0.8.24 · Foundry · no external dependencies in `src/` (the only import outside this tree is `forge-std`, used by tests and the deploy script).

```
src/common/       IERC20, Ownable, ReentrancyGuard, MerkleProof
src/              StakingVault, SettlementEscrow, PrizePool,
                  MathGame, WordGame, AttestationRegistry
script/           Deploy.arc.s.sol — one-shot deployment
test/             vault / math game / word game suites + MockUSDC
```

## Test

```bash
forge install foundry-rs/forge-std --no-commit
forge test
```

## Deploy (Arc)

```bash
export ARC_RPC_URL=https://rpc.mainnet.arc.io
export USDC_ADDRESS=0x…   # canonical USDC ERC-20 on Arc, 6 decimals
export OWNER=0x…
forge script script/Deploy.arc.s.sol --rpc-url $ARC_RPC_URL --broadcast
```

## Conventions

- Checks-effects-interactions; payout paths are `nonReentrant`.
- Every mutation emits an event (see docs/AUDITABILITY.md).
- Amounts use the ERC-20 USDC profile (6 decimals). Gas is native USDC (18 decimals) — docs/ARC-INTEGRATION.md covers the 10^12 gotcha.

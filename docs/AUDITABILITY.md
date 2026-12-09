# Auditability

Every state change in RAILER is either an on-chain event or an entry in a hash-chained, bounded ledger — both exportable, both tamper-evident.

## On-chain events (Arc, chain 5042)

| Contract | Events |
| --- | --- |
| `StakingVault` | `Deposited`, `Withdrawn`, `YieldRegistered`, `YieldDistributorChanged` |
| `SettlementEscrow` | `EscrowCreated`, `EscrowReleased`, `EscrowRevoked` |
| `PrizePool` | `Contributed`, `RoundOpened`, `Awarded`, `RoundClosed`, `OperatorChanged` |
| `MathGame` | `RoundOpened`, `AnswerSubmitted(correct?)`, `Payout` |
| `WordGame` | `PuzzleOpened`, `WordSubmitted(valid?)`, `Payout` |
| `AttestationRegistry` | `Attested` |

Export them with:

```bash
python tools/audit_export.py --rpc https://rpc.mainnet.arc.io \
  --address 0x<contract> --from-block 0 --out audit.jsonl
```

Output is JSONL plus a final manifest line with the file's SHA-256 — drop it straight into an archive or a regulator data room.

## Hash-chained rails ledger

Every rails mutation appends `sha256(prev ‖ seq ‖ kind ‖ payload)`; the head is exposed at `GET /v1/audit/head`. To audit a rails instance, sample the head periodically; any retroactive edit breaks the chain by construction. History is capped at 10,000 entries — bounded memory, unbounded verifiability (total_events keeps counting).

## Attestations

Two layers:

- **App level** — `AttestationRegistry.attest(schema, subject, dataHash, uri)`; the registry is append-only, and `POST /v1/attestations` mirrors the same act into the rails audit chain.
- **Protocol level** — Arc's native certificates via `arc_getCertificate` (round + validator signatures). Bridging certificates into the rails ledger is on the roadmap.

## What to run before trusting a deployment

1. `forge test` in `contracts/` — vault math, game payout rules, escrow transitions.
2. `cargo test` in `api/rails/`.
3. `cmake --build && ./build/engine --smoke` in `exchange/matching-engine/`.
4. CI (.github/workflows/ci.yml) runs all of the above on every push.

## Independent review

The contracts are deliberately small and dependency-free (no OpenZeppelin imports) so a third-party auditor can read every line in an afternoon. Before moving real value, commission an external audit and publish it in this repo; the JSONL exports give auditors a complete activity trail without granting them system access.

# Games

On-chain games where players earn from the **public prize pool**. Both games are fully verifiable on-chain — no oracle, no off-chain trust.

## MathGame (`contracts/src/MathGame.sol`)

- The operator opens a round: `openRound(roundId, a, b, op, rewardPerWinner, maxWinners, deadline, fundTotal)` with `op ∈ {Add, Sub, Mul}`. The round is funded upfront; the contract requires `fundTotal ≥ rewardPerWinner × maxWinners`.
- Players call `submit(roundId, answer)`. The contract computes `_apply(a, b, op)` and compares. A correct answer pays `rewardPerWinner` **in the same transaction**; a wrong answer costs the player only gas.
- Caps: round deadline (`EXPIRED`) and `maxWinners` (`FULL`) stop latecomers. After the deadline the operator calls `closeRound` to refund the unallocated remainder.

## WordGame (`contracts/src/WordGame.sol`)

- The sponsor opens a puzzle with a letter set, the Merkle root of the allowed dictionary, reward, deadline and funding: `openPuzzle(puzzleId, letters, dictRoot, reward, maxWinners, deadline, fundTotal)`.
- A player submits `submit(puzzleId, word, proof)`. The contract checks two things, both on-chain:
  1. **Dictionary membership** — `MerkleProof.verify(proof, dictRoot, keccak256(word))`.
  2. **Letter fitting** — every letter of `word` must appear no more often than in `letters` (case-insensitive, a-z only).
- Valid words are paid instantly. Everything else costs gas only.

### Building the dictionary root

`tools/wordlist_merkle.py` ships a 64-word dictionary (a complete 6-level Merkle tree — 64 = 2^6):

```bash
pip install -r tools/requirements.txt
python tools/wordlist_merkle.py root              # publish this with the puzzle
python tools/wordlist_merkle.py proof arc         # the proof a player submits
```

Pairing rule (must match the contract): `parent = keccak256(a ‖ b)` with the lexicographically smaller node first.

## Public prize pool (`contracts/src/PrizePool.sol`)

Anyone may `contribute(amount)` — sponsors, operators, community members. The operator earmarks round budgets (`openRound`), awards winners (`award`), and returns unused earmarks on `closeRound`. Unearmarked balance stays in the pool for future rounds.

## Anti-abuse

- Rounds are funded **before** they open — the contract never owes more than it holds.
- Deadlines and winner caps are enforced in-contract, not by the operator's honesty.
- Wrong submissions never pay — griefing only costs the submitter's own gas (~0.0005 USDC).
- Sub payout paths are `nonReentrant` and follow checks-effects-interactions.

## Running a round (operator runbook)

```bash
# 1. fund the pool (any sponsor)
#    PrizePool.contribute(50_000e6)
# 2. open the round (operator)
#    MathGame.openRound(1, 6, 7, Add, 10e6, 2, deadline, 30e6)
# 3. players submit — contract pays winners instantly
# 4. after deadline: MathGame.closeRound(1) refunds the remainder
```

The Pages site (`docs/`) includes a playable mirror of the math round; the real settlement always happens on Arc.

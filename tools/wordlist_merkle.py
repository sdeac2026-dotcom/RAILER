#!/usr/bin/env python3
"""WordGame dictionary Merkle builder.

Pairing rule matches contracts/src/common/MerkleProof.sol:
    leaf      = keccak256(word)
    parent    = keccak256(a || b)   with the lexicographically smaller node first
    proofs    = sibling path from the leaf to the root

The dictionary is 64 words (a complete 6-level tree, 64 = 2^6).

Usage:
    python tools/wordlist_merkle.py root
    python tools/wordlist_merkle.py proof arc
    python tools/wordlist_merkle.py words

Requires: pycryptodome  (pip install -r tools/requirements.txt)
"""
from __future__ import annotations

import json
import sys

from Crypto.Hash import keccak

# 64 words = 8 x 8 — keep it exactly 64 (and unique) or the assertions fail loudly.
WORDS = [
    "arc",   "rail",  "usdc",  "stake", "yield", "pool",  "prize", "math",
    "word",  "game",  "chain", "block", "audit", "proof", "trust", "value",
    "asset", "token", "ledger", "settle", "pay",  "rails", "money", "market",
    "trade", "price", "order", "funds", "bank",  "cash",  "rate",  "risk",
    "curve", "score", "level", "trace", "vault", "anchor", "puzzle", "circle",
    "stable", "smart", "quick", "boost", "brave", "clear", "fresh", "solid",
    "prime", "noble", "sharp", "vivid", "bold",  "deep",  "gold",  "silk",
    "wave",  "drum",  "palm",  "coral", "flint", "ridge", "grove", "spark",
]

assert len(WORDS) == 64, f"dictionary must be 64 words, got {len(WORDS)}"
assert len(set(WORDS)) == 64, "dictionary must not repeat words"
assert all(w.isalpha() and w.isascii() and w.islower() for w in WORDS), "words must be a-z only"


def kec(b: bytes) -> bytes:
    h = keccak.new(digest_bits=256)
    h.update(b)
    return h.digest()


def pair(a: bytes, b: bytes) -> bytes:
    return kec(a + b) if a < b else kec(b + a)


def build() -> tuple[bytes, dict[str, list[str]]]:
    level = [kec(w.encode()) for w in WORDS]
    levels = [level]
    while len(levels[-1]) > 1:
        cur = levels[-1]
        levels.append([pair(cur[i], cur[i + 1]) for i in range(0, len(cur), 2)])
    root = levels[-1][0]

    proofs: dict[str, list[str]] = {}
    for idx, w in enumerate(WORDS):
        sibs: list[str] = []
        i = idx
        for cur in levels[:-1]:
            sibs.append(cur[i ^ 1].hex())
            i //= 2
        proofs[w] = sibs
    return root, proofs


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 2
    cmd = argv[1]
    root, proofs = build()

    if cmd == "root":
        print(root.hex())
        return 0
    if cmd == "words":
        print(" ".join(WORDS))
        return 0
    if cmd == "proof":
        if len(argv) < 3:
            print("usage: wordlist_merkle.py proof WORD")
            return 2
        word = argv[2].lower()
        if word not in proofs:
            print(f"error: {word!r} is not in the dictionary (see `words`)")
            return 1
        print(json.dumps({
            "word": word,
            "leaf": kec(word.encode()).hex(),
            "root": root.hex(),
            "proof": proofs[word],
        }, indent=2))
        return 0
    print(f"unknown command {cmd!r} — use root | proof WORD | words")
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))

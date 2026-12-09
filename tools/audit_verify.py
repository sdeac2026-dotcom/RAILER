#!/usr/bin/env python3
"""Offline verifier for the rails audit chain.

Reads the SQLite ledger and re-computes every hash link:
    hash_n = sha256(prev_hash_n | ts | kind | payload_json)
Exits non-zero on any break, with the offending seq. Auditors can run this
against a copied .db file with no network access.

Usage: python3 tools/audit_verify.py [--db path]
"""
from __future__ import annotations

import argparse
import hashlib
import sqlite3
import sys


def verify(db_path: str) -> int:
    con = sqlite3.connect(db_path)
    try:
        rows = con.execute(
            "SELECT seq, ts, kind, payload_json, prev_hash, hash FROM audit_chain ORDER BY seq"
        ).fetchall()
    except sqlite3.OperationalError as e:
        print(f"FAIL: cannot read audit_chain: {e}")
        return 2
    finally:
        con.close()

    if not rows:
        print("empty audit chain (no events recorded)")
        return 0

    prev = "0" * 64
    for seq, ts, kind, payload, prev_hash, expected in rows:
        if prev_hash != prev:
            print(f"FAIL at seq {seq}: prev_hash {prev_hash} != expected {prev}")
            return 1
        computed = hashlib.sha256(f"{prev}|{ts}|{kind}|{payload}".encode()).hexdigest()
        if computed != expected:
            print(f"FAIL at seq {seq}: hash mismatch (computed {computed}, stored {expected})")
            return 1
        prev = expected

    print(f"OK: {len(rows)} audit entries, chain intact, head {prev}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="ledger.db", help="path to the rails SQLite ledger")
    args = ap.parse_args()
    return verify(args.db)


if __name__ == "__main__":
    sys.exit(main())

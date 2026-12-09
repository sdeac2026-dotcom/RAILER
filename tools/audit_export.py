#!/usr/bin/env python3
"""Export on-chain events for a RAILER contract to JSONL + a SHA-256 manifest.

Stdlib only (urllib). Usage:

    python tools/audit_export.py \
        --rpc https://rpc.mainnet.arc.io \
        --address 0x<contract> \
        --from-block 0 \
        --out audit.jsonl

Each line is one event: {block, txHash, topics, data}. The final line is a
manifest {"manifest": true, count, sha256} covering the event lines —
tamper-evident archives for auditors and data rooms.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.request
from typing import Any


def rpc_call(rpc: str, method: str, params: list[Any]) -> Any:
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(rpc, data=payload, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        body = json.loads(resp.read())
    if "error" in body:
        raise RuntimeError(f"rpc error: {body['error']}")
    return body["result"]


def main() -> int:
    ap = argparse.ArgumentParser(description="RAILER audit export (eth_getLogs -> JSONL)")
    ap.add_argument("--rpc", required=True, help="JSON-RPC endpoint, e.g. https://rpc.mainnet.arc.io")
    ap.add_argument("--address", required=True, help="contract address")
    ap.add_argument("--from-block", type=int, default=0)
    ap.add_argument("--to-block", default="latest")
    ap.add_argument("--out", default="audit.jsonl")
    args = ap.parse_args()

    logs = rpc_call(args.rpc, "eth_getLogs", [{
        "address": args.address,
        "fromBlock": hex(args.from_block),
        "toBlock": args.to_block,
    }])
    if not isinstance(logs, list):
        print("unexpected rpc response", file=sys.stderr)
        return 1

    hasher = hashlib.sha256()
    count = 0
    with open(args.out, "w", encoding="utf-8") as fh:
        for log in logs:
            row = json.dumps({
                "block": int(log.get("blockNumber", "0x0"), 16),
                "txHash": log.get("transactionHash"),
                "address": log.get("address"),
                "topics": log.get("topics", []),
                "data": log.get("data"),
            })
            fh.write(row + "\n")
            hasher.update(row.encode())
            count += 1
        manifest = json.dumps({
            "manifest": True,
            "rpc": args.rpc,
            "address": args.address,
            "count": count,
            "sha256": hasher.hexdigest(),
        })
        fh.write(manifest + "\n")

    print(f"{args.out}: {count} events, manifest sha256 {hasher.hexdigest()[:16]}…")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

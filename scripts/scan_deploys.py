#!/usr/bin/env python3
"""Find deployed contract addresses on a local anvil by scanning receipts.

Usage: python3 scripts/scan_deploys.py <rpc-url>
Prints one 'nonce contract_address tx_hash' line per contract-creation receipt.
"""
from __future__ import annotations

import json
import sys
import urllib.request


def rpc(url: str, method: str, params: list) -> dict:
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.load(r)


def main() -> int:
    url = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8545"
    head = int(rpc(url, "eth_blockNumber", [])["result"], 16)
    for b in range(head + 1):
        block = rpc(url, "eth_getBlockByNumber", [hex(b), True])["result"]
        for tx in block.get("transactions", []):
            if tx.get("to") is not None:
                continue
            rcpt = rpc(url, "eth_getTransactionReceipt", [tx["hash"]])["result"]
            if rcpt.get("contractAddress"):
                print(f'{int(tx["nonce"], 16)} {rcpt["contractAddress"]} {tx["hash"]} from={tx["from"]}')
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""x402 payer-side payment signing for RAILER.

Implements the exact scheme used by the RAILER facilitator (EIP-712 typed
data over the Payment struct, chain 5042). Dependencies are deliberately
stdlib-only + `requests` — EIP-712 hashing and ECDSA recovery-friendly
signing are implemented here so the SDK has no heavy web3 dependency.

The EIP-712 hash is keccak256; signing uses secp256k1. Those are provided by
`pycryptodome` (already a tools dependency) — no full node required.
"""
from __future__ import annotations

import base64
import json
import secrets
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional

from Crypto.Hash import keccak

ARC_CHAIN_ID = 5042
CANONICAL_USDC = "0x3600000000000000000000000000000000000000"

PAYMENT_TYPES: Dict[str, Any] = {
    "Payment": [
        {"name": "x402Version", "type": "uint256"},
        {"name": "scheme", "type": "string"},
        {"name": "network", "type": "uint256"},
        {"name": "payTo", "type": "address"},
        {"name": "asset", "type": "address"},
        {"name": "amount", "type": "uint256"},
        {"name": "memo", "type": "string"},
        {"name": "expiration", "type": "uint256"},
        {"name": "signer", "type": "address"},
        {"name": "nonce", "type": "string"},
    ]
}

# secp256k1 curve parameters
_P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F
_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
_G = (
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
)


def keccak256(b: bytes) -> bytes:
    h = keccak.new(digest_bits=256)
    h.update(b)
    return h.digest()


def _abi_encode_type(type_: str, value: Any) -> bytes:
    """Encode a leaf value per EIP-712 (uint/int/address -> 32-byte big-endian,
    string/bytes -> keccak of content, bool -> padded)."""
    if type_ == "string":
        return keccak256(value.encode("utf-8"))
    if type_ == "bytes":
        return keccak256(bytes.fromhex(value[2:]))
    if type_ == "bool":
        return int(value).to_bytes(32, "big")
    if type_.startswith("uint") or type_.startswith("int"):
        return int(value).to_bytes(32, "big", signed=type_.startswith("int"))
    if type_ == "address":
        return bytes.fromhex(value[2:].lower()).rjust(32, b"\x00")
    raise ValueError(f"unsupported type {type_}")


def _type_hash(struct_name: str, fields: list) -> bytes:
    txt = struct_name + "(" + ",".join(f"{f['type']} {f['name']}" for f in fields) + ")"
    return keccak256(txt.encode("utf-8"))


@dataclass
class Payment:
    """x402 Payment payload (exact scheme)."""
    pay_to: str
    asset: str = CANONICAL_USDC
    amount: int = 500_000  # 0.50 USDC, 6-decimal base units
    expiration: int = 0  # unix seconds; filled at signing time
    signer: str = ""
    nonce: str = ""
    memo: str = ""
    x402_version: int = 1
    scheme: str = "exact"
    network: int = ARC_CHAIN_ID

    def to_dict(self) -> Dict[str, Any]:
        return {
            "x402Version": self.x402_version,
            "scheme": self.scheme,
            "network": str(self.network),
            "payTo": self.pay_to,
            "asset": self.asset,
            "amount": str(self.amount),
            "memo": self.memo,
            "expiration": self.expiration,
            "signer": self.signer,
            "nonce": self.nonce,
        }


def payment_eip712_hash(p: Payment, domain_verifying_contract: str) -> bytes:
    """EIP-712 digest of the Payment struct for the x402 domain."""
    domain_separator = keccak256(
        keccak256(b"EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")
        + keccak256(b"x402")
        + keccak256(b"1")
        + ARC_CHAIN_ID.to_bytes(32, "big")
        + bytes.fromhex(domain_verifying_contract[2:].lower()).rjust(32, b"\x00")
    )
    fields = PAYMENT_TYPES["Payment"]
    struct_hash = _type_hash("Payment", fields)
    for f in fields:
        v = p.to_dict()[f["name"]]
        struct_hash += _abi_encode_type(f["type"], v)
    struct_hash = keccak256(struct_hash)
    return keccak256(b"\x19\x01" + domain_separator + struct_hash)


def _private_key_bytes(key: str) -> bytes:
    k = key[2:] if key.startswith("0x") else key
    b = bytes.fromhex(k)
    if len(b) != 32:
        raise ValueError("private key must be 32 bytes")
    return b


def sign_payment(key: str, pay_to: str, amount: int = 500_000, asset: str = CANONICAL_USDC,
                 memo: str = "", ttl_seconds: int = 600) -> Dict[str, Any]:
    """Sign an x402 Payment with a raw secp256k1 key; returns the base64url
    X-PAYMENT header value (payload + signature)."""
    key_int = int.from_bytes(_private_key_bytes(key), "big")
    if not 1 <= key_int < _N:
        raise ValueError("private key out of range")
    pub = _public_key(key_int)
    signer = _address_of(pub)
    p = Payment(
        pay_to=pay_to, asset=asset, amount=amount, memo=memo,
        expiration=int(time.time()) + ttl_seconds,
        signer=signer, nonce=secrets.token_hex(16),
    )
    digest = payment_eip712_hash(p, pay_to)
    sig = _ecdsa_sign(key_int, int.from_bytes(digest, "big"))
    sp = {"payload": p.to_dict(), "signature": "0x" + sig.hex()}
    return base64.urlsafe_b64encode(json.dumps(sp).encode("utf-8")).decode("ascii").rstrip("=")


# ---------- minimal secp256k1 (sign deterministic RFC6979-lite + pubkey) ----------

def _mul(k: int, point):
    """Scalar multiplication k*point (double-and-add)."""
    ax, ay = 0, 0  # point at infinity
    for bit in bin(k)[2:]:
        ax, ay = _point_double((ax, ay))
        if bit == "1":
            ax, ay = _point_add((ax, ay), point)
    return ax, ay


def _public_key(k: int):
    return _mul(k, _G)


def _point_double(pt):
    x, y = pt
    if y == 0:
        return (0, 0)
    lam = (3 * x * x) * pow(2 * y, -1, _P) % _P
    xr = (lam * lam - 2 * x) % _P
    return (xr, (lam * (x - xr) - y) % _P)


def _point_add(p1, p2):
    if p1 == (0, 0):
        return p2
    if p2 == (0, 0):
        return p1
    x1, y1 = p1
    x2, y2 = p2
    if x1 == x2 and (y1 + y2) % _P == 0:
        return (0, 0)
    lam = (y2 - y1) * pow(x2 - x1, -1, _P) % _P
    xr = (lam * lam - x1 - x2) % _P
    return (xr, (lam * (x1 - xr) - y1) % _P)


def _address_of(pub) -> str:
    x, y = pub
    raw = x.to_bytes(32, "big") + y.to_bytes(32, "big")
    h = keccak256(raw)[12:]
    return "0x" + h.hex()


def _ecdsa_sign(k: int, z: int) -> bytes:
    """Deterministic-ish ECDSA; returns 65-byte r||s||v."""
    for i in range(1, 1000):
        kb = keccak256(k.to_bytes(32, "big") + i.to_bytes(4, "big") + z.to_bytes(32, "big"))
        kk = int.from_bytes(kb, "big") % _N or 1
        x, _ = _mul(kk, _G)
        r = x % _N
        if r == 0:
            continue
        s = (pow(kk, -1, _N) * (z + r * k)) % _N
        if s == 0:
            continue
        v = 27 + ((x // _N) & 1)
        return r.to_bytes(32, "big") + s.to_bytes(32, "big") + bytes([v])
    raise RuntimeError("ecdsa sign failed")

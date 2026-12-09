"""arcusdc — RAILER rails SDK: banking API client + x402 payer signing.

Always context-manage the client: `with ArcUSDCClient(...) as c:`.
"""
from .client import ArcUSDCClient, RailsError
from .x402 import (
    sign_payment,
    payment_eip712_hash,
    Payment,
    ARC_CHAIN_ID,
    CANONICAL_USDC,
)

__all__ = [
    "ArcUSDCClient",
    "RailsError",
    "sign_payment",
    "payment_eip712_hash",
    "Payment",
    "ARC_CHAIN_ID",
    "CANONICAL_USDC",
]
__version__ = "1.0.0"

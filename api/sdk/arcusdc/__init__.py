"""arcusdc — RAILER rails SDK client.

Context-managed: always use `with ArcUSDCClient(...) as c:` or call close().
"""
from .client import ArcUSDCClient, RailsError

__all__ = ["ArcUSDCClient", "RailsError"]
__version__ = "0.1.0"

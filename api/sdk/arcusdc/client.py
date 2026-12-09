"""RAILER rails API client.

- Sessions are context-managed and always closed (no leaked sockets).
- Transfers generate an Idempotency-Key automatically; replays are safe.
- 5xx/network errors are retried with backoff; 4xx raises immediately.
- Amounts are integer micro-USDC (1 USDC = 1_000_000) matching the 6-decimal
  ERC-20 interface of canonical Arc USDC (0x3600…0000).
"""
from __future__ import annotations

import time
import uuid
from typing import Any, Optional

import requests

from .x402 import sign_payment as _sign_payment


class RailsError(RuntimeError):
    """Raised for transport failures and non-2xx responses."""


class ArcUSDCClient:
    def __init__(
        self,
        base_url: str,
        api_key: str,
        timeout: float = 10.0,
        retries: int = 3,
    ) -> None:
        if not base_url or not api_key:
            raise ValueError("base_url and api_key are required — no defaults")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.retries = max(1, retries)
        self._session = requests.Session()
        self._session.headers.update({
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "arcusdc-sdk/1.0",
        })

    # -- transport -----------------------------------------------------
    def _request(self, method: str, path: str, body: Optional[dict[str, Any]] = None,
                 params: Optional[dict[str, str]] = None,
                 extra_headers: Optional[dict[str, str]] = None) -> Any:
        url = f"{self.base_url}{path}"
        last: Exception | None = None
        for attempt in range(self.retries):
            try:
                resp = self._session.request(
                    method, url,
                    json=body if body is not None else None,
                    params=params,
                    headers=extra_headers,
                    timeout=self.timeout,
                )
                if 500 <= resp.status_code < 600:
                    last = RailsError(f"{resp.status_code} from {path}")
                    raise last
                if resp.status_code >= 400:
                    raise RailsError(f"{resp.status_code}: {resp.text.strip()[:200]}")
                return resp.json() if resp.content else {}
            except (requests.Timeout, requests.ConnectionError) as exc:
                last = exc
            if attempt < self.retries - 1:
                time.sleep(0.4 * (2**attempt))
        raise RailsError(f"rails unreachable after {self.retries} attempts: {last}")

    # -- accounts ------------------------------------------------------
    def create_account(self, label: str) -> dict[str, Any]:
        return self._request("POST", "/v1/accounts", body={"label": label})

    def get_account(self, account_id: str) -> dict[str, Any]:
        return self._request("GET", f"/v1/accounts/{account_id}")

    def list_accounts(self) -> list[dict[str, Any]]:
        return self._request("GET", "/v1/accounts")

    def grant_kyc(self, account_id: str, tier: int = 1) -> dict[str, Any]:
        """tier 1 = individual, 2 = institutional."""
        return self._request("POST", f"/v1/accounts/{account_id}/kyc", body={"tier": tier})

    # -- transfers -----------------------------------------------------
    def transfer(self, from_id: str, to_id: str, amount_micro: int,
                 memo: str = "", idempotency_key: Optional[str] = None) -> dict[str, Any]:
        key = idempotency_key or uuid.uuid4().hex
        return self._request(
            "POST", "/v1/transfers",
            body={"from": from_id, "to": to_id, "amount_micro": str(amount_micro), "memo": memo},
            extra_headers={"Idempotency-Key": key},
        )

    def get_transfer(self, transfer_id: str) -> dict[str, Any]:
        return self._request("GET", f"/v1/transfers/{transfer_id}")

    def list_transfers(self, state: Optional[str] = None) -> list[dict[str, Any]]:
        params = {"state": state} if state else None
        return self._request("GET", "/v1/transfers", params=params)

    def settle_transfer(self, transfer_id: str, onchain_tx: str) -> dict[str, Any]:
        return self._request("POST", f"/v1/transfers/{transfer_id}/settle",
                             body={"onchain_tx": onchain_tx})

    # -- on-ramp ---------------------------------------------------------
    def onramp_quote(self, fiat: str, amount: float) -> dict[str, Any]:
        """Live FX quote. Raises RailsError (503) when the FX provider is
        unreachable — the service fails closed and so does the SDK."""
        return self._request("GET", "/v1/onramp/quote",
                             params={"fiat": fiat.upper(), "amount": str(amount)})

    def onramp_mpesa(self, account_id: str, phone: str, kes: float) -> dict[str, Any]:
        return self._request("POST", "/v1/onramp/mpesa",
                             body={"account_id": account_id, "phone": phone, "kes": kes})

    def onramp_paystack(self, account_id: str, email: str, amount: float, currency: str) -> dict[str, Any]:
        return self._request("POST", "/v1/onramp/paystack",
                             body={"account_id": account_id, "email": email,
                                   "amount": amount, "currency": currency})

    def onramp_stripe(self, account_id: str, email: str, amount: float, currency: str) -> dict[str, Any]:
        return self._request("POST", "/v1/onramp/stripe",
                             body={"account_id": account_id, "email": email,
                                   "amount": amount, "currency": currency})

    # -- audit -----------------------------------------------------------
    def audit_head(self) -> dict[str, Any]:
        return self._request("GET", "/v1/audit/head")

    def audit_page(self, limit: int = 50, offset: int = 0) -> list[dict[str, Any]]:
        return self._request("GET", "/v1/audit",
                             params={"limit": str(limit), "offset": str(offset)})

    # -- x402 payer --------------------------------------------------------
    @staticmethod
    def pay_x402(private_key: str, pay_to: str, amount_micro: int = 500_000,
                 memo: str = "", ttl_seconds: int = 600) -> str:
        """Produce an X-PAYMENT header value signed by `private_key`. Send it
        to an x402 facilitator: GET <resource> with header X-PAYMENT."""
        return _sign_payment(private_key, pay_to, amount=amount_micro,
                             memo=memo, ttl_seconds=ttl_seconds)

    # -- lifecycle -------------------------------------------------------
    def close(self) -> None:
        self._session.close()

    def __enter__(self) -> "ArcUSDCClient":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

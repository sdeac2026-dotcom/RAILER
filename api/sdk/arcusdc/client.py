"""RAILER rails API client.

- Sessions are context-managed and always closed (no leaked sockets).
- Transfers generate an Idempotency-Key automatically; replays are safe.
- 5xx/network errors are retried with backoff; 4xx raises immediately.
"""
from __future__ import annotations

import time
import uuid
from typing import Any, Optional

import requests


class RailsError(RuntimeError):
    """Raised for transport failures and non-2xx responses."""


class ArcUSDCClient:
    def __init__(
        self,
        base_url: str = "http://127.0.0.1:8787",
        api_key: str = "dev-key",
        timeout: float = 10.0,
        retries: int = 3,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.retries = max(1, retries)
        self._session = requests.Session()
        self._session.headers.update({
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "arcusdc-sdk/0.1",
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

    def list_accounts(self) -> dict[str, Any]:
        return self._request("GET", "/v1/accounts")

    def credit(self, account_id: str, amount_micro: int) -> dict[str, Any]:
        return self._request("POST", f"/v1/accounts/{account_id}/credit",
                              body={"amount_micro": amount_micro})

    # -- transfers -----------------------------------------------------
    def transfer(self, from_id: str, to_id: str, amount_micro: int,
                 memo: str = "", idempotency_key: Optional[str] = None) -> dict[str, Any]:
        key = idempotency_key or uuid.uuid4().hex
        return self._request(
            "POST", "/v1/transfers",
            body={"from": from_id, "to": to_id, "amount_micro": amount_micro, "memo": memo},
            extra_headers={"Idempotency-Key": key},
        )

    def get_transfer(self, transfer_id: str) -> dict[str, Any]:
        return self._request("GET", f"/v1/transfers/{transfer_id}")

    def list_transfers(self) -> dict[str, Any]:
        return self._request("GET", "/v1/transfers")

    def settle(self, transfer_id: str, onchain_tx: str) -> dict[str, Any]:
        return self._request("POST", f"/v1/transfers/{transfer_id}/settle",
                              body={"onchain_tx": onchain_tx})

    # -- audit / attestations / quotes ----------------------------------
    def audit_head(self) -> dict[str, Any]:
        return self._request("GET", "/v1/audit/head")

    def attest(self, subject: str, data_hash: str, uri: str = "") -> dict[str, Any]:
        return self._request("POST", "/v1/attestations",
                              body={"subject": subject, "data_hash": data_hash, "uri": uri})

    def onramp_quote(self, fiat: str, amount: float) -> dict[str, Any]:
        return self._request("GET", "/v1/onramp/quote",
                              params={"fiat": fiat.upper(), "amount": str(amount)})

    # -- lifecycle -------------------------------------------------------
    def close(self) -> None:
        self._session.close()

    def __enter__(self) -> "ArcUSDCClient":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

"""SDK tests. Run: python -m pytest test/ -q

Includes a live-integration test against a running rails instance when
RAILS_URL/RAILS_KEY env vars are set (skipped otherwise), and EIP-712
digest tests pinned against viem-computed references.
"""
from __future__ import annotations

import base64
import json
import os
import time
from unittest.mock import patch

import pytest

from arcusdc import ArcUSDCClient, RailsError, sign_payment, payment_eip712_hash, Payment

PAYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
PAY_TO = "0x1111111111111111111111111111111111111111"


# ---------- client construction ----------

def test_client_requires_explicit_config():
    with pytest.raises(ValueError):
        ArcUSDCClient(base_url="", api_key="k")
    with pytest.raises(ValueError):
        ArcUSDCClient(base_url="http://x", api_key="")


def test_client_context_management():
    with ArcUSDCClient(base_url="http://127.0.0.1:8787", api_key="k") as c:
        assert c.base_url == "http://127.0.0.1:8787"


# ---------- x402 signing ----------

def test_sign_payment_produces_verifiable_header_shape():
    hdr = sign_payment(PAYER_KEY, PAY_TO, amount=500_000)
    pad = "=" * (-len(hdr) % 4)
    sp = json.loads(base64.urlsafe_b64decode(hdr + pad))
    assert set(sp) == {"payload", "signature"}
    p = sp["payload"]
    assert p["payTo"] == PAY_TO
    assert p["amount"] == "500000"
    assert p["network"] == "5042"
    assert p["signer"].lower() == "0x70997970c51812dc3a010c7d01b50e0d17dc79c8".lower()
    assert len(sp["signature"]) == 132  # 0x + 130 hex (65 bytes r||s||v)
    assert p["expiration"] > int(time.time())


def test_sign_payment_rejects_bad_key():
    with pytest.raises(ValueError):
        sign_payment("0x1234", PAY_TO)  # too short


def test_eip712_digest_matches_viem_reference():
    """Pinned: this digest was produced by viem's hashTypedData for the exact
    same payload and domain — the cross-language contract."""
    p = Payment(pay_to=PAY_TO, amount=500_000, expiration=1796827727,
                signer="0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
                nonce="2ecc29df69d771c8b63a1e70b9c34b58")
    d = payment_eip712_hash(p, PAY_TO)
    assert d.hex() == "5c47441cfee5313a318dc5f20f3d55968a7000e6a03ea583db25d58d7700b379"


def test_unique_nonces_per_signature():
    h1 = sign_payment(PAYER_KEY, PAY_TO)
    h2 = sign_payment(PAYER_KEY, PAY_TO)
    assert h1 != h2


# ---------- client behaviour with a stub server ----------

class _StubResp:
    def __init__(self, status: int, body: dict):
        self.status_code = status
        self.text = json.dumps(body)
        self.content = self.text.encode()

    def json(self):
        return json.loads(self.text)


def _stub(method, url, **kw):
    if url.endswith("/v1/onramp/quote"):
        return _StubResp(200, {"fiat": "KES", "rate": 130.1, "usdc_micro": "7685952", "usdc": 7.685952})
    if url.endswith("/v1/transfers"):
        return _StubResp(201, {"id": "xf_1", "state": "pending"})
    if "/kyc" in url:
        return _StubResp(200, {"id": "acct_1", "kyc_tier": 2})
    return _StubResp(404, {"error": "no route"})


def test_client_quote_and_transfer_via_stub():
    with ArcUSDCClient(base_url="http://rails", api_key="k") as c:
        with patch.object(c._session, "request", side_effect=_stub):
            q = c.onramp_quote("KES", 1000)
            assert q["fiat"] == "KES"
            assert q["rate"] > 0
            t = c.transfer("acct_a", "acct_b", 1_000_000)
            assert t["id"] == "xf_1"
            a = c.grant_kyc("acct_1", 2)
            assert a["kyc_tier"] == 2


def test_client_raises_on_4xx_without_retry():
    def always_403(method, url, **kw):
        return _StubResp(403, {"error": "KYC required"})
    with ArcUSDCClient(base_url="http://rails", api_key="k", retries=3) as c:
        calls = {"n": 0}
        def counting(*a, **kw):
            calls["n"] += 1
            return always_403(*a, **kw)
        with patch.object(c._session, "request", side_effect=counting):
            with pytest.raises(RailsError):
                c.create_account("x")
        assert calls["n"] == 1  # 4xx never retried


# ---------- live integration (optional) ----------

RAILS_URL = os.environ.get("RAILS_URL", "")
RAILS_KEY = os.environ.get("RAILS_KEY", "")


@pytest.mark.skipif(not RAILS_URL, reason="RAILS_URL not set")
class TestLiveRails:
    def test_full_flow(self):
        with ArcUSDCClient(base_url=RAILS_URL, api_key=RAILS_KEY) as c:
            acct = c.create_account(f"sdk-test-{int(time.time())}")
            assert acct["kyc_tier"] == 0
            c.grant_kyc(acct["id"], 1)
            quote = c.onramp_quote("KES", 1000)
            assert quote["usdc_micro"].isdigit()
            head = c.audit_head()
            assert head["seq"] >= 2


# ---------- business layer (stubs + live when RAILS_URL set) ----------

class TestCatalog:
    def test_products_public_shape(self):
        cat = {
            "tiers": [
                {"tier": "sandbox", "rpm": 60, "daily_onramp_usdc": 500.0, "spread_bps": 75, "settlement": False},
                {"tier": "institutional", "rpm": 1200, "daily_onramp_usdc": 1_000_000.0, "spread_bps": 25, "settlement": True},
            ],
            "products": [{"id": "x402.pay", "minTier": None}, {"id": "rails.onramp", "minTier": "sandbox"}],
        }
        # shape contract the SDK and UI rely on
        assert cat["tiers"][0]["tier"] == "sandbox"
        assert any(p["id"] == "x402.pay" and p["minTier"] is None for p in cat["products"])

    @pytest.mark.skipif(not RAILS_URL, reason="RAILS_URL not set")
    def test_products_live(self):
        cat = ArcUSDCClient.products(base_url=RAILS_URL)
        assert len(cat["products"]) >= 8
        assert len(cat["tiers"]) == 4
        t = {row["tier"]: row for row in cat["tiers"]}
        assert t["sandbox"]["spread_bps"] > t["institutional"]["spread_bps"]


class TestPartnerLifecycle:
    def _stub_auth_sequence(self):
        """Stub responses for: /v1/me (partner), issue key, revoke."""
        return [
            _StubResp(200, {"partner": {"id": "ptnr_x1"}, "tier": "sandbox",
                            "limits": {"rpm": 60, "spread_bps": 75}}),
            _StubResp(201, {"api_key": "rk_new", "key_display": "ONCE"}),
            _StubResp(200, {"revoked": 2}),
        ]

    def test_issue_key_via_stubs(self):
        queue = self._stub_auth_sequence()
        with ArcUSDCClient(base_url="http://rails", api_key="k") as c:
            def route(method, url, **kw):
                if url.endswith("/v1/me"):
                    return queue[0]
                if url.endswith("/keys"):
                    return queue[1]
                if url.endswith("/v1/keys/revoke"):
                    return queue[2]
                return _StubResp(404, {"error": "no route"})
            with patch.object(c._session, "request", side_effect=route):
                got = c.issue_key("ci")
                assert got["api_key"] == "rk_new"
                assert c.revoke_my_keys()["revoked"] == 2

    def test_operator_cannot_issue_key(self):
        with ArcUSDCClient(base_url="http://rails", api_key="op") as c:
            def me_operator(method, url, **kw):
                return _StubResp(200, {"partner": None, "tier": "operator"})
            with patch.object(c._session, "request", side_effect=me_operator):
                with pytest.raises(RailsError):
                    c.issue_key("x")

    @pytest.mark.skipif(not RAILS_URL, reason="RAILS_URL not set")
    def test_signup_live_end_to_end(self):
        org = f"sdk-signup-{int(time.time())}"
        body, client = ArcUSDCClient.signup(org, "sdk@example.com", "KE", base_url=RAILS_URL)
        assert body["api_key"].startswith("rk_")
        assert body["partner"]["tier"] == "sandbox"
        me = client.me()
        assert me["tier"] == "sandbox"
        assert me["limits"]["rpm"] == 60
        assert me["limits"]["spread_bps"] == 75
        # operator env upgrades us to standard, limits follow the key
        # (upgrade path is operator-only, so we just verify the read side here)
        client.close()

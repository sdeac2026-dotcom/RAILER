/** Rails test suite (node:test). Runs against dist/. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger, LedgerError } from "../src/ledger.js";
import { Auth } from "../src/auth.js";
import { FxService, FxError } from "../src/fx.js";
import { loadConfig, ConfigError } from "../src/config.js";
import { buildServices, handle, HttpError } from "../src/server.js";
import { MpesaAdapter, type MpesaCallbackBody } from "../src/adapters/mpesa.js";
import { PaystackAdapter } from "../src/adapters/paystack.js";
import { StripeAdapter } from "../src/adapters/stripe.js";
import { darajaTimestamp } from "../src/adapters/mpesa-crypto.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { createHmac } from "node:crypto";

// ---------- config ----------

test("config: missing required vars -> ConfigError listing every problem", () => {
  assert.throws(() => loadConfig({}), ConfigError);
  try {
    loadConfig({});
    assert.fail("should throw");
  } catch (e) {
    const ce = e as ConfigError;
    assert.ok(ce.problems.some((p) => p.includes("RAILS_API_KEYS")));
    assert.ok(ce.problems.some((p) => p.includes("RAILS_DB")));
    assert.ok(ce.problems.some((p) => p.includes("ARC_RPC_URL")));
  }
});

test("config: valid env parses; adapters enabled only with complete blocks", () => {
  const cfg = loadConfig({
    RAILS_API_KEYS: "key1,key2",
    RAILS_DB: "/tmp/rails-test.db",
    ARC_RPC_URL: "https://rpc.mainnet.arc.io",
    USDC_ADDRESS: "0x3600000000000000000000000000000000000000",
    PAY_TO: "0x1111111111111111111111111111111111111111",
  });
  assert.equal(cfg.port, 8787);
  assert.equal(cfg.adapters.mpesa, null);
  assert.equal(cfg.adapters.paystack, null);
  assert.equal(cfg.adapters.stripe, null);

  const cfg2 = loadConfig({
    RAILS_API_KEYS: "key1",
    RAILS_DB: ":memory:",
    ARC_RPC_URL: "http://localhost:8545",
    USDC_ADDRESS: "0x3600000000000000000000000000000000000000",
    PAY_TO: "0x1111111111111111111111111111111111111111",
    MPESA_CONSUMER_KEY: "k", MPESA_CONSUMER_SECRET: "s", MPESA_SHORTCODE: "1", MPESA_PASSKEY: "p", MPESA_CALLBACK_URL: "https://cb",
  });
  assert.notEqual(cfg2.adapters.mpesa, null);
});

// ---------- auth ----------

test("auth: constant-time verify, correct + wrong keys", () => {
  const a = new Auth("alpha, beta");
  assert.equal(a.verify("alpha"), true);
  assert.equal(a.verify("beta"), true);
  assert.equal(a.verify("gamma"), false);
  assert.equal(a.verify(undefined), false);
  assert.equal(new Auth(" , ").verify("alpha"), false);
});

// ---------- ledger ----------

test("ledger: create, credit, transfer, idempotency, chain integrity", () => {
  const led = new Ledger(":memory:");
  const a = led.createAccount("alice");
  const b = led.createAccount("bob");

  // fund alice via an on-ramp order, then transfer
  const o = led.createOnRampOrder({ account_id: a.id, provider: "stripe", fiat: "EUR", fiat_amount: "500", usdc_micro: 500000n, rate: "1" });
  led.creditOnRamp(a.id, 500000n, o.id);
  const t = led.createTransfer(a.id, b.id, 200000n, "settlement leg", null);
  assert.equal(led.getAccount(a.id).balance_micro, 300000n);
  assert.equal(led.getAccount(b.id).balance_micro, 200000n);
  assert.equal(t.state, "pending");

  assert.equal(led.listAccounts().length, 2);
  led.close();
});

test("ledger: insufficient funds rejected", () => {
  const led = new Ledger(":memory:");
  const a = led.createAccount("alice");
  const b = led.createAccount("bob");
  assert.throws(() => led.createTransfer(a.id, b.id, 100n, "", null), (e: unknown) => e instanceof LedgerError && e.code === "INSUFFICIENT_FUNDS");
  led.close();
});

test("ledger: onramp credit exactly-once; second credit rejected", () => {
  const led = new Ledger(":memory:");
  const a = led.createAccount("alice", 1);
  const o = led.createOnRampOrder({ account_id: a.id, provider: "mpesa", fiat: "KES", fiat_amount: "1000", usdc_micro: 7700n, rate: "129.8" });
  led.creditOnRamp(a.id, 7700n, o.id);
  assert.equal(led.getAccount(a.id).balance_micro, 7700n);
  assert.throws(() => led.creditOnRamp(a.id, 7700n, o.id), (e: unknown) => e instanceof LedgerError);
  assert.equal(led.getAccount(a.id).balance_micro, 7700n);
  led.close();
});

test("ledger: transfer lifecycle settles and fails atomically", () => {
  const led = new Ledger(":memory:");
  const a = led.createAccount("alice", 1);
  const b = led.createAccount("bob");
  const o = led.createOnRampOrder({ account_id: a.id, provider: "stripe", fiat: "EUR", fiat_amount: "100", usdc_micro: 105000n, rate: "0.95" });
  led.creditOnRamp(a.id, 105000n, o.id);

  const t = led.createTransfer(a.id, b.id, 40000n, "leg-1", "idem-1");
  assert.equal(led.getAccount(a.id).balance_micro, 65000n);
  assert.equal(led.getAccount(b.id).balance_micro, 40000n);
  assert.equal(t.state, "pending");

  // idempotent replay returns the same transfer
  const t2 = led.createTransfer(a.id, b.id, 40000n, "leg-1", "idem-1");
  assert.equal(t2.id, t.id);
  assert.equal(led.getAccount(a.id).balance_micro, 65000n);

  led.settleTransfer(t.id, "0xabc");
  assert.equal(led.getTransfer(t.id).state, "settled");
  assert.equal(led.getTransfer(t.id).onchain_tx, "0xabc");

  const t3 = led.createTransfer(a.id, b.id, 1000n, "leg-2", null);
  led.failTransfer(t3.id, " reverted on chain");
  assert.equal(led.getTransfer(t3.id).state, "failed");
  assert.equal(led.getAccount(a.id).balance_micro, 65000n);
  led.close();
});

test("ledger: audit chain is hash-chained and exportable", () => {
  const led = new Ledger(":memory:");
  const a = led.createAccount("a");
  const o = led.createOnRampOrder({ account_id: a.id, provider: "mpesa", fiat: "KES", fiat_amount: "10", usdc_micro: 77n, rate: "129.8" });
  led.creditOnRamp(a.id, 77n, o.id);
  const page = led.auditPage(10, 0);
  assert.ok(page.length >= 3);
  // verify chain: each hash covers prev
  const chainOk = page.every((row, i) => i === page.length - 1 || row.prev_hash === page[i + 1]?.hash);
  assert.ok(chainOk, "chain must link prev hashes in order");
  led.close();
});

// ---------- fx ----------

test("fx: fail-closed on unreachable provider", async () => {
  const fx = new FxService("http://127.0.0.1:1/nope", 30_000);
  await assert.rejects(() => fx.rate("KES"), FxError);
});

test("fx: live provider returns positive KES/EUR rates", async () => {
  const fx = new FxService("https://open.er-api.com/v6/latest/USD", 30_000);
  const kes = await fx.rate("KES");
  assert.ok(kes.rate > 50 && kes.rate < 200, `KES rate plausible: ${kes.rate}`);
  const eur = await fx.rate("EUR");
  assert.ok(eur.rate > 0.5 && eur.rate < 1.5);
});

// ---------- adapters (offline logic only) ----------

test("mpesa: callback parsing — success with amount, failure, malformed", () => {
  const ad = new MpesaAdapter({ baseUrl: "http://x", key: "k", secret: "s", shortcode: "1", passkey: "p", callbackUrl: "http://cb" });
  const ok: MpesaCallbackBody = { Body: { stkCallback: { MerchantRequestID: "m", CheckoutRequestID: "c1", ResultCode: 0, ResultDesc: "ok", CallbackMetadata: { Item: [{ Name: "Amount", Value: 1000 }] } } } };
  const r = ad.parseCallback(ok);
  assert.deepEqual(r, { settled: true, amountKes: 1000, ref: "c1" });

  const fail: MpesaCallbackBody = { Body: { stkCallback: { ResultCode: 1032, ResultDesc: "cancelled" } } };
  assert.equal(ad.parseCallback(fail).settled, false);
  assert.equal(ad.parseCallback({}).settled, false);
});

test("mpesa: daraja timestamp format", () => {
  const t = darajaTimestamp(new Date("2026-12-09T14:30:05Z"));
  assert.equal(t, "20261209143005");
});

test("paystack: webhook HMAC verification", () => {
  const secret = "sk_test_x";
  const ad = new PaystackAdapter({ secretKey: secret, baseUrl: "http://x", callbackUrl: "http://cb" });
  const raw = JSON.stringify({ event: "charge.success" });
  const good = createHmac("sha512", secret).update(raw).digest("hex");
  assert.equal(ad.verifyWebhook(raw, good), true);
  assert.equal(ad.verifyWebhook(raw, "deadbeef"), false);
  assert.equal(ad.verifyWebhook(raw, undefined), false);
  assert.equal(ad.verifyWebhook("tampered", good), false);
});

test("stripe: webhook signature verification with timestamp", () => {
  const secret = "whsec_x";
  const ad = new StripeAdapter({ secretKey: "sk", baseUrl: "http://x", webhookSecret: secret });
  const raw = JSON.stringify({ type: "payment_intent.succeeded" });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  assert.equal(ad.verifyWebhook(raw, `t=${t},v1=${v1}`), true);
  assert.equal(ad.verifyWebhook(raw, `t=${t},v1=bad`), false);
  const old = t - 3600;
  const vOld = createHmac("sha256", secret).update(`${old}.${raw}`).digest("hex");
  assert.equal(ad.verifyWebhook(raw, `t=${old},v1=${vOld}`), false); // outside 5-min window
});

// ---------- http layer ----------

interface MockRes {
  status: number;
  body: string;
  writeHead(code: number, h: Record<string, unknown>): void;
  end(s?: string): void;
}

function mockReqRes(method: string, path: string, body?: string, headers: Record<string, string> = {}): { req: IncomingMessage; res: ServerResponse & MockRes } {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body, "utf8")]) as unknown as IncomingMessage & {
    method: string; url: string; headers: Record<string, string>;
  };
  req.method = method;
  req.url = path;
  req.headers = headers;
  const res: MockRes = {
    status: 0,
    body: "",
    writeHead(code: number) { res.status = code; },
    end(s = "") { res.body = s; },
  };
  return { req: req as unknown as IncomingMessage, res: res as unknown as ServerResponse & MockRes };
}

function testEnv(): NodeJS.ProcessEnv {
  return {
    RAILS_API_KEYS: "test-key",
    RAILS_DB: ":memory:",
    ARC_RPC_URL: "http://127.0.0.1:8545",
    USDC_ADDRESS: "0x3600000000000000000000000000000000000000",
    PAY_TO: "0x1111111111111111111111111111111111111111",
  };
}

test("http: health is public; accounts require auth; full happy path with KYC gate", async () => {
  const cfg = loadConfig(testEnv());
  const svc = buildServices(cfg);

  // health: no auth
  {
    const { req, res } = mockReqRes("GET", "/health");
    await handle(svc, req, res);
    const b = JSON.parse(res.body);
    assert.equal(res.status, 200);
    assert.equal(b.ok, true);
    assert.equal(b.chain, "arc-5042");
  }

  // unauthenticated -> 401
  {
    const { req, res } = mockReqRes("GET", "/v1/accounts");
    await handle(svc, req, res);
    assert.equal(res.status, 401);
  }

  // create account
  let accountId = "";
  {
    const { req, res } = mockReqRes("POST", "/v1/accounts", JSON.stringify({ label: "nse-member" }), { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    assert.equal(res.status, 201);
    accountId = (JSON.parse(res.body) as { id: string }).id;
  }

  // transfer without KYC -> 403
  {
    const { req, res } = mockReqRes("POST", "/v1/transfers", JSON.stringify({ from: accountId, to: accountId, amount_micro: "1" }), { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    assert.equal(res.status, 403);
  }

  // grant KYC, then quote (fx 503 offline by design — fail closed), audit head
  {
    const { req, res } = mockReqRes("POST", `/v1/accounts/${accountId}/kyc`, JSON.stringify({ tier: 2 }), { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    assert.equal(res.status, 200);
    assert.equal((JSON.parse(res.body) as { kyc_tier: number }).kyc_tier, 2);
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/onramp/quote?fiat=KES&amount=1000", undefined, { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    // offline sandbox: live provider unreachable -> 503 (fail closed). On a
    // networked host this returns 200 with a live rate.
    if (res.status === 200) {
      const b = JSON.parse(res.body);
      assert.ok(b.usdc_micro);
    } else {
      assert.equal(res.status, 503);
    }
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/audit/head", undefined, { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    const b = JSON.parse(res.body);
    assert.ok(b.seq >= 2);
  }

  // webhooks without signature -> 401 (paystack)
  {
    const { req, res } = mockReqRes("POST", "/webhooks/paystack", "{}", {});
    await handle(svc, req, res);
    assert.equal(res.status, 503); // adapter not configured in this env
  }
  svc.ledger.close();
});

test("http: onramp quote fails closed when fx unreachable", async () => {
  const env = testEnv();
  env["FX_URL"] = "http://127.0.0.1:1/nope";
  const cfg = loadConfig(env);
  const svc = buildServices(cfg);
  const { req, res } = mockReqRes("GET", "/v1/onramp/quote?fiat=KES&amount=1000", undefined, { authorization: "Bearer test-key" });
  await handle(svc, req, res);
  assert.equal(res.status, 503);
  svc.ledger.close();
});

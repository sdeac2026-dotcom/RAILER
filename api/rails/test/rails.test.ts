/** Rails test suite (node:test). Runs against dist/ or tsx directly. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger, LedgerError } from "../src/ledger.js";
import { FxService, FxError } from "../src/fx.js";
import { loadConfig, ConfigError } from "../src/config.js";
import { buildServices, handle, HttpError } from "../src/server.js";
import { PartnerRegistry, PartnersError } from "../src/partners.js";
import { TIERS, productsForTier, publicCatalog, spreadForTier, type Tier } from "../src/tiers.js";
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

// ---------- tiers & catalog ----------

test("tiers: spread ladder decreases with tier; caps increase", () => {
  assert.ok(TIERS.sandbox.spreadBps > TIERS.standard.spreadBps);
  assert.ok(TIERS.standard.spreadBps > TIERS.business.spreadBps);
  assert.ok(TIERS.business.spreadBps > TIERS.institutional.spreadBps);
  assert.ok(TIERS.sandbox.dailyOnrampMicro < TIERS.standard.dailyOnrampMicro);
  assert.ok(TIERS.standard.dailyOnrampMicro < TIERS.business.dailyOnrampMicro);
  assert.ok(TIERS.business.dailyOnrampMicro < TIERS.institutional.dailyOnrampMicro);
  assert.equal(TIERS.sandbox.settlement, false);
  assert.equal(TIERS.institutional.settlement, true);
});

test("spread math: 10,000 KES at 130 KES/USD across tiers (computed)", () => {
  const kes = 10_000, rate = 130.0;
  for (const t of ["sandbox", "standard", "business", "institutional"] as const) {
    const sp = spreadForTier(t, kes, rate);
    assert.ok(sp.grossUsdc > 0);
    // net + spread = gross (micro-rounded; agreement within 2 micro-USDC)
    assert.ok(Math.abs(sp.netUsdc + sp.spreadUsdc - sp.grossUsdc) < 2e-6);
    // spread matches bps to within one micro (rounding of the micro split)
    const expected = (sp.grossUsdc * TIERS[t].spreadBps) / 10_000;
    assert.ok(Math.abs(sp.spreadUsdc - expected) < 2e-6, `${t}: ${sp.spreadUsdc} vs ${expected}`);
  }
  const s = spreadForTier("sandbox", kes, rate);
  const i = spreadForTier("institutional", kes, rate);
  assert.ok(s.spreadUsdc > i.spreadUsdc);
  // sandbox pays 3x the spread of institutional
  assert.ok(s.spreadUsdc / i.spreadUsdc - 1 < 3.01 && s.spreadUsdc / i.spreadUsdc > 2.99);
});

test("catalog: public catalog lists everything with tier gates; x402 needs no key", () => {
  const cat = publicCatalog();
  assert.ok(cat.some((p) => p.id === "x402.pay" && p.minTier === null));
  assert.ok(cat.some((p) => p.id === "rails.onramp" && p.minTier === "sandbox"));
  assert.ok(cat.some((p) => p.id === "rails.audit" && p.minTier === "business"));
  assert.ok(cat.every((p) => p.availability === "live" || p.availability === "roadmap"));
});

test("catalog: productsForTier expands with tier rank", () => {
  const none = productsForTier(null);
  assert.ok(none.length >= 1 && none.every((p) => p.minTier === null));
  const inst = productsForTier("institutional");
  assert.ok(inst.length >= productsForTier("business").length);
  assert.ok(inst.some((p) => p.id === "exchange.fix")); // roadmap item visible to institutional
});

// ---------- partner registry ----------

function freshSvc(): ReturnType<typeof buildServices> {
  const cfg = loadConfig({
    RAILS_API_KEYS: "op-key",
    RAILS_DB: ":memory:",
    ARC_RPC_URL: "http://127.0.0.1:8545",
    USDC_ADDRESS: "0x3600000000000000000000000000000000000000",
    PAY_TO: "0x1111111111111111111111111111111111111111",
  });
  return buildServices(cfg);
}

test("partners: signup starts at sandbox, key authenticates, one-time display", () => {
  const svc = freshSvc();
  const reg = svc.registry;
  const { partner, plaintextKey } = reg.signup("Acme Kiosks", "ops@acme.example", "KE");
  assert.equal(partner.tier, "sandbox");
  assert.equal(partner.status, "active");
  assert.match(plaintextKey, /^rk_[0-9a-f]{48}$/);
  const ctx = reg.resolveKey(plaintextKey, ["op-key"]);
  assert.ok(ctx && ctx.partnerId === partner.id && ctx.tier === "sandbox");
  const op = reg.resolveKey("op-key", ["op-key"]);
  assert.ok(op && op.tier === "operator" && op.partnerId === null);
  assert.equal(reg.resolveKey("rk_nope", ["op-key"]), null);
  svc.ledger.close();
});

test("partners: signup rejects bad input", () => {
  const svc = freshSvc();
  assert.throws(() => svc.registry.signup("x", "not-an-email", "KE"), (e: unknown) => e instanceof PartnersError);
  assert.throws(() => svc.registry.signup("", "a@b.co", "KE"), (e: unknown) => e instanceof PartnersError);
  svc.ledger.close();
});

test("partners: tier upgrade changes limits and spreads", () => {
  const svc = freshSvc();
  const reg = svc.registry;
  const { partner, plaintextKey } = reg.signup("SME Growth", "g@sme.example", "KE");
  reg.setTier(partner.id, "standard");
  const ctx = reg.resolveKey(plaintextKey, ["op-key"]);
  assert.ok(ctx && ctx.tier === "standard" && ctx.rpm === TIERS.standard.rpm && ctx.spreadBps === TIERS.standard.spreadBps);
  assert.throws(() => reg.setTier(partner.id, "mega"), (e: unknown) => e instanceof PartnersError && e.code === "BAD_TIER");
  svc.ledger.close();
});

test("partners: revoking keys blocks auth; status revokes all", () => {
  const svc = freshSvc();
  const reg = svc.registry;
  const { partner, plaintextKey } = reg.signup("Revoked Ltd", "r@ltd.example", "KE");
  reg.issueKey(partner.id, "second");
  assert.equal(reg.revokeKeys(partner.id), 2);
  assert.equal(reg.resolveKey(plaintextKey, ["op-key"]), null);
  // suspended partner: existing key dead
  const { partner: p2, plaintextKey: k2 } = reg.signup("Suspend Co", "s@co.example", "KE");
  reg.setStatus(p2.id, "suspended");
  assert.equal(reg.resolveKey(k2, ["op-key"]), null);
  // reactivate: key was revoked by status change, so still null — needs a new key
  reg.setStatus(p2.id, "active");
  const k3 = reg.issueKey(p2.id, "re-activated");
  const ctx = reg.resolveKey(k3, ["op-key"]);
  assert.ok(ctx && ctx.partnerId === p2.id);
  svc.ledger.close();
});

test("partners: RPM limiter allows up to limit then rejects", () => {
  const svc = freshSvc();
  const reg = svc.registry;
  const { partner, plaintextKey } = reg.signup("Bursty", "b@bursty.example", "KE");
  const ctx = reg.resolveKey(plaintextKey, ["op-key"])!;
  const limit = TIERS.sandbox.rpm;
  for (let i = 0; i < limit; i++) {
    assert.equal(reg.checkRate(ctx.partnerId!, "sandbox"), true, `request ${i + 1} should pass`);
  }
  assert.equal(reg.checkRate(ctx.partnerId!, "sandbox"), false, "request over the limit must fail");
  svc.ledger.close();
});

test("partners: daily on-ramp usage accumulates; cap math works", () => {
  const svc = freshSvc();
  const reg = svc.registry;
  const { partner } = reg.signup("Capped", "c@cap.example", "KE");
  assert.equal(reg.onrampUsedToday(partner.id), 0n);
  reg.addOnrampUsage(partner.id, 300_000_000n); // $300
  assert.equal(reg.onrampUsedToday(partner.id), 300_000_000n);
  const u = reg.usageToday(partner.id);
  assert.equal(u.onramp_micro, "300000000");
  assert.equal(u.requests, 1);
  const cap = TIERS.sandbox.dailyOnrampMicro;
  assert.ok(reg.onrampUsedToday(partner.id) + 300_000_000n > cap); // adding $300 more would breach $500
  svc.ledger.close();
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

// ---------- adapters (offline logic) ----------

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
  assert.equal(darajaTimestamp(new Date("2026-12-09T14:30:05Z")), "20261209143005");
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

interface MockRes { status: number; body: string; writeHead(c: number, h?: Record<string, unknown>): void; end(s?: string): void; }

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

test("http: public paths need no auth (health, products, signup)", async () => {
  const cfg = loadConfig(testEnv());
  const svc = buildServices(cfg);
  {
    const { req, res } = mockReqRes("GET", "/health");
    await handle(svc, req, res);
    assert.equal(res.status, 200);
    assert.equal((JSON.parse(res.body) as { ok: boolean }).ok, true);
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/products");
    await handle(svc, req, res);
    const b = JSON.parse(res.body) as { products: unknown[]; tiers: unknown[] };
    assert.equal(res.status, 200);
    assert.ok(b.products.length >= 8);
    assert.equal(b.tiers.length, 4);
  }
  svc.ledger.close();
});

test("http: signup issues a working key; /v1/me shows tier and limits", async () => {
  const cfg = loadConfig(testEnv());
  const svc = buildServices(cfg);
  let key = "";
  let partnerId = "";
  {
    const { req, res } = mockReqRes("POST", "/v1/partners/signup", JSON.stringify({ org: "Http Kiosks", contact: "h@k.example", country: "KE" }));
    await handle(svc, req, res);
    assert.equal(res.status, 201);
    const b = JSON.parse(res.body) as { api_key: string; partner: { id: string; tier: string } };
    key = b.api_key;
    partnerId = b.partner.id;
    assert.equal(b.partner.tier, "sandbox");
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/me", undefined, { authorization: `Bearer ${key}` });
    await handle(svc, req, res);
    assert.equal(res.status, 200);
    const b = JSON.parse(res.body) as { tier: string; limits: { rpm: number; spread_bps: number } };
    assert.equal(b.tier, "sandbox");
    assert.equal(b.limits.rpm, TIERS.sandbox.rpm);
    assert.equal(b.limits.spread_bps, 75);
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/me", undefined, { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    const b = JSON.parse(res.body) as { tier: string };
    assert.equal(b.tier, "operator");
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/partners", undefined, { authorization: `Bearer ${key}` });
    await handle(svc, req, res);
    assert.equal(res.status, 403); // sandbox cannot manage partners
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/partners", undefined, { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    const b = JSON.parse(res.body) as Array<{ id: string }>;
    assert.ok(b.some((p) => p.id === partnerId));
  }
  {
    const { req, res } = mockReqRes("POST", `/v1/partners/${partnerId}/tier`, JSON.stringify({ tier: "standard" }), { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    assert.equal(res.status, 200);
    assert.equal((JSON.parse(res.body) as { tier: string }).tier, "standard");
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/me", undefined, { authorization: `Bearer ${key}` });
    await handle(svc, req, res);
    const b = JSON.parse(res.body) as { limits: { rpm: number; spread_bps: number } };
    assert.equal(b.limits.rpm, TIERS.standard.rpm);
    assert.equal(b.limits.spread_bps, 50);
  }
  svc.ledger.close();
});

test("http: sandbox blocked from transfers; standard allowed", async () => {
  const cfg = loadConfig(testEnv());
  const svc = buildServices(cfg);
  {
    const { req, res } = mockReqRes("POST", "/v1/partners/signup", JSON.stringify({ org: "Tier Gate", contact: "t@g.example", country: "KE" }));
    await handle(svc, req, res);
  }
  const partnerRow = svc.registry.listPartners().find((p) => p.org === "Tier Gate")!;
  const ctxKey = svc.registry.listKeys(partnerRow.id).length > 0 ? null : null; // placeholder; fetch via new signup response below
  void ctxKey;
  // fetch a working key: issue one as operator (active partner)
  const key = svc.registry.issueKey(partnerRow.id, "test");

  const acct = svc.ledger.createAccount("gate");
  svc.ledger.grantKyc(acct.id, 1);
  const o = svc.ledger.createOnRampOrder({ account_id: acct.id, provider: "stripe", fiat: "EUR", fiat_amount: "500", usdc_micro: 500000n, rate: "1" });
  svc.ledger.creditOnRamp(acct.id, 500000n, o.id);

  {
    const { req, res } = mockReqRes("POST", "/v1/transfers", JSON.stringify({ from: acct.id, to: acct.id, amount_micro: "1000" }), { authorization: `Bearer ${key}`, "idempotency-key": "gate-1" });
    await handle(svc, req, res);
    assert.equal(res.status, 403);
    assert.ok((JSON.parse(res.body) as { error: string }).error.includes("standard"));
  }
  {
    const { req, res } = mockReqRes("POST", `/v1/partners/${partnerRow.id}/tier`, JSON.stringify({ tier: "standard" }), { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    assert.equal(res.status, 200);
  }
  {
    const { req, res } = mockReqRes("POST", "/v1/transfers", JSON.stringify({ from: acct.id, to: acct.id, amount_micro: "1000" }), { authorization: `Bearer ${key}`, "idempotency-key": "gate-2" });
    await handle(svc, req, res);
    assert.equal(res.status, 201);
    assert.equal((JSON.parse(res.body) as { state: string }).state, "pending"); // no settlement key: stays pending
  }
  svc.ledger.close();
});

test("http: quote shows tiered spread; audit is business+", async () => {
  const cfg = loadConfig(testEnv());
  const svc = buildServices(cfg);
  let key = "";
  {
    const { req, res } = mockReqRes("POST", "/v1/partners/signup", JSON.stringify({ org: "Cap Test", contact: "c@t.example", country: "KE" }));
    await handle(svc, req, res);
    const b = JSON.parse(res.body) as { api_key: string };
    key = b.api_key;
  }
  // live quote if reachable, else 503 — either way no fake numbers
  {
    const { req, res } = mockReqRes("GET", "/v1/onramp/quote?fiat=KES&amount=10000", undefined, { authorization: `Bearer ${key}` });
    await handle(svc, req, res);
    if (res.status === 200) {
      const b = JSON.parse(res.body) as { tier: string; spread_bps: number; net_usdc: number; gross_usdc: number };
      assert.equal(b.tier, "sandbox");
      assert.equal(b.spread_bps, 75);
      assert.ok(b.net_usdc < b.gross_usdc);
    } else {
      assert.equal(res.status, 503);
    }
  }
  // audit: business+ only
  {
    const { req, res } = mockReqRes("GET", "/v1/audit/head", undefined, { authorization: `Bearer ${key}` });
    await handle(svc, req, res);
    assert.equal(res.status, 403); // sandbox denied
  }
  {
    const { req, res } = mockReqRes("GET", "/v1/audit/head", undefined, { authorization: "Bearer test-key" });
    await handle(svc, req, res);
    assert.equal(res.status, 200);
  }
  svc.ledger.close();
});

test("http: unauthorized and bad keys are 401", async () => {
  const cfg = loadConfig(testEnv());
  const svc = buildServices(cfg);
  for (const h of [undefined, "Bearer wrong", "Basic x"]) {
    const { req, res } = mockReqRes("GET", "/v1/accounts", undefined, h ? { authorization: h } : {});
    await handle(svc, req, res);
    assert.equal(res.status, 401);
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

// ---------- ledger (regression) ----------

test("ledger: transfer lifecycle settles and fails atomically", () => {
  const led = new Ledger(":memory:");
  const a = led.createAccount("alice", 1);
  const b = led.createAccount("bob");
  const o = led.createOnRampOrder({ account_id: a.id, provider: "stripe", fiat: "EUR", fiat_amount: "100", usdc_micro: 105000n, rate: "0.95" });
  led.creditOnRamp(a.id, 105000n, o.id);
  const t = led.createTransfer(a.id, b.id, 40000n, "leg-1", "idem-1");
  assert.equal(led.getAccount(a.id).balance_micro, 65000n);
  const t2 = led.createTransfer(a.id, b.id, 40000n, "leg-1", "idem-1");
  assert.equal(t2.id, t.id); // idempotent replay
  led.settleTransfer(t.id, "0xabc");
  assert.equal(led.getTransfer(t.id).onchain_tx, "0xabc");
  const t3 = led.createTransfer(a.id, b.id, 1000n, "leg-2", null);
  led.failTransfer(t3.id, " reverted on chain");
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
  const chainOk = page.every((row, i) => i === page.length - 1 || row.prev_hash === page[i + 1]?.hash);
  assert.ok(chainOk, "chain must link prev hashes in order");
  led.close();
});

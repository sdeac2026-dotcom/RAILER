/** RAILER rails — institutional banking API on Arc Mainnet (chain 5042).
 *  Node 22+ / node:sqlite / viem. Fail-fast config, durable hash-chained
 *  ledger, live FX (fail-closed), real PSP adapters, on-chain settlement.
 *
 *  Business layer: partner tiers (sandbox → institutional), self-service
 *  signup, per-tier rate limits and daily on-ramp caps, tiered FX spread.
 *  Env keys authenticate as `operator`; partner keys carry their tier. */
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { loadConfig } from "./config.js";
import { Ledger, LedgerError } from "./ledger.js";
import { FxService, FxError } from "./fx.js";
import { ArcClient, ArcError } from "./arc.js";
import { MpesaAdapter, type MpesaCallbackBody } from "./adapters/mpesa.js";
import { PaystackAdapter } from "./adapters/paystack.js";
import { StripeAdapter } from "./adapters/stripe.js";
import { PartnerRegistry, PartnersError, type AuthContext } from "./partners.js";
import { TIERS, productsForTier, publicCatalog, spreadForTier, tierRank, type Tier } from "./tiers.js";

export interface Services {
  ledger: Ledger;
  registry: PartnerRegistry;
  fx: FxService;
  arc: ArcClient;
  mpesa: MpesaAdapter | null;
  paystack: PaystackAdapter | null;
  stripe: StripeAdapter | null;
  cfg: ReturnType<typeof loadConfig>;
}

export function buildServices(cfg: ReturnType<typeof loadConfig>): Services {
  const ledger = new Ledger(cfg.databasePath);
  return {
    ledger,
    registry: new PartnerRegistry(ledger.rawDb()),
    fx: new FxService(cfg.fxUrl, cfg.fxStaleMs),
    arc: new ArcClient({ rpcUrl: cfg.arcRpcUrl, usdcAddress: cfg.usdcAddress, settlementKey: process.env["RAILS_SETTLEMENT_KEY"] }),
    mpesa: cfg.adapters.mpesa ? new MpesaAdapter(cfg.adapters.mpesa) : null,
    paystack: cfg.adapters.paystack ? new PaystackAdapter(cfg.adapters.paystack) : null,
    stripe: cfg.adapters.stripe ? new StripeAdapter(cfg.adapters.stripe) : null,
    cfg,
  };
}

// ---------- helpers ----------

function json(res: ServerResponse, status: number, body: unknown): void {
  // BigInt (balance_micro etc.) serializes as a string — JSON has no bignum.
  const s = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(s) });
  res.end(s);
}

async function readBody(req: IncomingMessage, limit = 1 << 20): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, "body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class HttpError extends Error {
  constructor(public readonly status: number, msg: string) {
    super(msg);
    this.name = "HttpError";
  }
}

function bearer(req: IncomingMessage): string | null {
  const h = req.headers["authorization"];
  if (typeof h !== "string" || !h.startsWith("Bearer ")) return null;
  const key = h.slice(7).trim();
  return key.length > 0 ? key : null;
}

/** Authenticate + rate-limit in one step. Returns the caller's context. */
function authorize(svc: Services, req: IncomingMessage): AuthContext {
  const key = bearer(req);
  if (!key) throw new HttpError(401, "unauthorized — Bearer key required (self-service: POST /v1/partners/signup)");
  const ctx = svc.registry.resolveKey(key, svc.cfg.apiKeysRaw.split(","));
  if (!ctx) throw new HttpError(401, "unauthorized — invalid or revoked key");
  if (ctx.partnerId !== null && !svc.registry.checkRate(ctx.partnerId, ctx.tier)) {
    throw new HttpError(429, `rate limit exceeded (${ctx.tier}: ${ctx.rpm} req/min) — retry shortly or upgrade tier`);
  }
  return ctx;
}

/** Tier gate with an actionable message. */
function requireTier(ctx: AuthContext, min: Tier): void {
  if (tierRank(ctx.tier) < tierRank(min)) {
    throw new HttpError(
      403,
      `this endpoint requires the ${min} tier (you are ${ctx.tier}) — contact the operator to upgrade`,
    );
  }
}

/** Daily on-ramp cap for partners (operator is unlimited). */
function checkOnrampCap(svc: Services, ctx: AuthContext, additionalMicro: bigint): void {
  if (ctx.partnerId === null || ctx.dailyOnrampMicro === 0n) return; // operator / unlimited
  const used = svc.registry.onrampUsedToday(ctx.partnerId);
  if (used + additionalMicro > ctx.dailyOnrampMicro) {
    const capUsdc = Number(ctx.dailyOnrampMicro) / 1e6;
    throw new HttpError(
      429,
      `daily on-ramp cap exceeded for ${ctx.tier} (${capUsdc.toFixed(0)} USDC/day) — used ${(Number(used) / 1e6).toFixed(2)}, trying to add ${(Number(additionalMicro) / 1e6).toFixed(2)}; upgrade tier for a higher cap`,
    );
  }
}

function parseJson<T>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, "invalid JSON body");
  }
}

// ---------- router ----------

type Handler = (ctx: { req: IncomingMessage; res: ServerResponse; svc: Services; url: URL; raw: string | undefined; auth: AuthContext | null }) => Promise<void>;

const routes: Array<{ method: string; pattern: RegExp; keys: string[]; handler: Handler }> = [];

function route(method: string, path: string, handler: Handler): void {
  const keys: string[] = [];
  const pattern = new RegExp(
    "^" +
      path.replace(/:[^/]+/g, (m) => {
        keys.push(m.slice(1));
        return "([^/]+)";
      }) +
      "$",
  );
  routes.push({ method, pattern, keys, handler });
}

/** Route registration helper: `publicRoute` = no auth (webhooks, catalog, signup). */
function publicRoute(method: string, path: string, handler: Handler): void {
  const wrapped: Handler = async (c) => handler(c);
  route(method, path, wrapped);
}

// ---------- public: catalog & signup ----------

route("GET", "/health", async ({ res, svc }) => {
  const head = svc.ledger.chainHead();
  json(res, 200, {
    ok: true,
    service: "railer-rails",
    chain: "arc-5042",
    audit_seq: head.seq,
    settlement_ready: svc.arc.settlementReady,
    adapters: {
      mpesa: svc.mpesa !== null,
      paystack: svc.paystack !== null,
      stripe: svc.stripe !== null,
    },
  });
});

/** Public product catalog — what we sell and who it is for. */
publicRoute("GET", "/v1/products", async ({ res, svc }) => {
  json(res, 200, {
    tiers: (["sandbox", "standard", "business", "institutional"] as const).map((t) => ({
      tier: t,
      rpm: TIERS[t].rpm,
      daily_onramp_usdc: Number(TIERS[t].dailyOnrampMicro) / 1e6,
      spread_bps: TIERS[t].spreadBps,
      settlement: TIERS[t].settlement,
    })),
    products: publicCatalog(),
    note: "x402 pay-per-request needs no key at all — see the facilitator. Signup: POST /v1/partners/signup starts you at sandbox.",
    version: svc.cfg.port > 0 ? "1.1.0" : "1.1.0",
  });
});

/** Self-service signup — no auth. One-time key returned; never shown again. */
publicRoute("POST", "/v1/partners/signup", async ({ res, svc, raw }) => {
  const body = parseJson<{ org?: string; contact?: string; country?: string }>(raw ?? "{}");
  if (typeof body.org !== "string" || typeof body.contact !== "string") {
    throw new HttpError(400, "org and contact (email) required");
  }
  try {
    const { partner, plaintextKey } = svc.registry.signup(body.org, body.contact, body.country ?? "");
    json(res, 201, {
      partner,
      api_key: plaintextKey,
      key_display: "ONCE",
      warning: "Store this key now — it is hashed (SHA-256) and cannot be recovered. POST /v1/partners/:id/keys issues more (sandbox: self-serve).",
      next_steps: [
        "GET /v1/me — verify the key and see your limits",
        "POST /v1/accounts — open a USDC account, then /kyc for tier 1",
        "GET /v1/onramp/quote?fiat=KES&amount=10000 — live quote with your tier's spread",
      ],
    });
  } catch (e) {
    if (e instanceof PartnersError) throw new HttpError(e.code === "NOT_FOUND" ? 404 : 400, e.message);
    throw e;
  }
});

// ---------- partner self-service ----------

route("GET", "/v1/me", async ({ res, svc, auth }) => {
  const a = auth ?? authorize(svc, { headers: {} } as IncomingMessage);
  if (a.partnerId === null) {
    json(res, 200, { tier: "operator", partner: null, note: "environment key — unlimited" });
    return;
  }
  const partner = svc.registry.getPartner(a.partnerId);
  json(res, 200, {
    partner,
    tier: a.tier,
    limits: {
      rpm: a.rpm,
      daily_onramp_usdc: Number(a.dailyOnrampMicro) / 1e6,
      spread_bps: a.spreadBps,
      settlement: TIERS[a.tier].settlement,
    },
    usage_today: svc.registry.usageToday(a.partnerId),
    products: productsForTier(a.tier).map((p) => ({ id: p.id, name: p.name, endpoint: p.endpoint })),
  });
});

/** Issue an extra key: sandbox/standard partners can self-serve up to 3 keys; upgrades need the operator. */
route("POST", "/v1/partners/:id/keys", async ({ res, svc, req, raw, url, auth }) => {
  const a = auth ?? authorize(svc, req);
  const targetId = url.pathname.split("/")[3] ?? "";
  const isOperator = a.partnerId === null;
  const isSelf = a.partnerId === targetId;
  if (!isOperator && !isSelf) throw new HttpError(403, "only the partner itself or the operator may issue keys here");
  const body = parseJson<{ label?: string }>(raw ?? "{}");
  try {
    const activeKeys = svc.registry
      .listKeys(targetId)
      .filter((k) => k.revoked_at === null).length;
    if (!isOperator && a.tier !== "institutional" && activeKeys >= 3) {
      throw new HttpError(403, `sandbox/standard/business partners hold at most 3 active keys (have ${activeKeys}); institutional is self-serve unlimited`);
    }
    const key = svc.registry.issueKey(targetId, body.label ?? "");
    json(res, 201, { api_key: key, key_display: "ONCE", active_keys: activeKeys + 1 });
  } catch (e) {
    if (e instanceof PartnersError) throw new HttpError(e.code === "NOT_FOUND" ? 404 : 400, e.message);
    throw e;
  }
});

/** Revoke my own keys (all, or ?key_id=N). */
route("POST", "/v1/keys/revoke", async ({ res, svc, req, raw, url, auth }) => {
  const a = auth ?? authorize(svc, req);
  if (a.partnerId === null) throw new HttpError(403, "operator revokes via /v1/partners/:id/status");
  const keyIdRaw = url.searchParams.get("key_id");
  const keyId = keyIdRaw ? Number(keyIdRaw) : undefined;
  const n = svc.registry.revokeKeys(a.partnerId, keyId);
  json(res, 200, { revoked: n });
});

// ---------- operator: partner management ----------

route("GET", "/v1/partners", async ({ res, svc, req, auth }) => {
  const a = auth ?? authorize(svc, req);
  if (a.tier !== "operator") throw new HttpError(403, "operator key required");
  json(res, 200, svc.registry.listPartners());
});

route("POST", "/v1/partners/:id/tier", async ({ res, svc, req, raw, url, auth }) => {
  const a = auth ?? authorize(svc, req);
  if (a.tier !== "operator") throw new HttpError(403, "operator key required");
  const targetId = url.pathname.split("/")[3] ?? "";
  const body = parseJson<{ tier?: string }>(raw ?? "{}");
  try {
    const p = svc.registry.setTier(targetId, body.tier ?? "");
    json(res, 200, p);
  } catch (e) {
    if (e instanceof PartnersError) throw new HttpError(e.code === "NOT_FOUND" ? 404 : 400, e.message);
    throw e;
  }
});

route("POST", "/v1/partners/:id/status", async ({ res, svc, req, raw, url, auth }) => {
  const a = auth ?? authorize(svc, req);
  if (a.tier !== "operator") throw new HttpError(403, "operator key required");
  const targetId = url.pathname.split("/")[3] ?? "";
  const body = parseJson<{ status?: string }>(raw ?? "{}");
  if (body.status !== "active" && body.status !== "suspended" && body.status !== "revoked") {
    throw new HttpError(400, "status must be active | suspended | revoked");
  }
  json(res, 200, svc.registry.setStatus(targetId, body.status));
});

// ---------- banking: accounts ----------

route("POST", "/v1/accounts", async ({ res, svc, req, raw }) => {
  const a = authorize(svc, req);
  requireTier(a, "sandbox");
  const body = parseJson<{ label?: string }>(raw ?? "{}");
  if (typeof body.label !== "string" || body.label.length === 0) throw new HttpError(400, "label required");
  const acct = svc.ledger.createAccount(body.label);
  json(res, 201, acct);
});

route("GET", "/v1/accounts", async ({ res, svc, req }) => {
  authorize(svc, req);
  json(res, 200, svc.ledger.listAccounts());
});

route("GET", "/v1/accounts/:id", async ({ res, svc, req, url }) => {
  authorize(svc, req);
  const id = url.pathname.split("/")[3] ?? "";
  try {
    json(res, 200, svc.ledger.getAccount(id));
  } catch (e) {
    if (e instanceof LedgerError && e.code === "NOT_FOUND") throw new HttpError(404, e.message);
    throw e;
  }
});

route("POST", "/v1/accounts/:id/kyc", async ({ res, svc, req, raw, url }) => {
  authorize(svc, req);
  const id = url.pathname.split("/")[3] ?? "";
  const body = parseJson<{ tier?: number }>(raw ?? "{}");
  if (body.tier !== 1 && body.tier !== 2) throw new HttpError(400, "tier must be 1 or 2");
  try {
    svc.ledger.getAccount(id); // 404 check
    svc.ledger.grantKyc(id, body.tier);
    json(res, 200, svc.ledger.getAccount(id));
  } catch (e) {
    if (e instanceof LedgerError) {
      if (e.code === "NOT_FOUND") throw new HttpError(404, e.message);
      throw new HttpError(409, e.message);
    }
    throw e;
  }
});

// ---------- banking: transfers (standard+) ----------

route("POST", "/v1/transfers", async ({ res, svc, req, raw }) => {
  const a = authorize(svc, req);
  requireTier(a, "standard");
  const body = parseJson<{ from?: string; to?: string; amount_micro?: string; memo?: string }>(raw ?? "{}");
  const from = body.from;
  const to = body.to;
  const amt = body.amount_micro ? BigInt(body.amount_micro) : null;
  if (!from || !to || amt === null || amt <= 0n) throw new HttpError(400, "from, to, amount_micro required");
  const idem = typeof req.headers["idempotency-key"] === "string" ? (req.headers["idempotency-key"] as string) : null;
  try {
    const fromAcct = svc.ledger.getAccount(from);
    svc.ledger.getAccount(to);
    if (svc.cfg.kycRequired && fromAcct.kyc_tier === 0) {
      throw new HttpError(403, "KYC required before transfers — POST /v1/accounts/:id/kyc");
    }
    if (fromAcct.balance_micro < amt) throw new HttpError(422, "insufficient funds");
    const t = svc.ledger.createTransfer(from, to, amt, body.memo ?? "", idem);
    // Settlement leg: if a settlement key exists, move USDC on-chain and mark
    // settled; otherwise the transfer stays pending (never silently settled).
    if (svc.arc.settlementReady) {
      try {
        const hash = await svc.arc.settleUsdcTransfer(svc.cfg.payToAddress, amt);
        const settled = svc.ledger.settleTransfer(t.id, hash);
        json(res, 201, settled);
        return;
      } catch (e) {
        const failed = svc.ledger.failTransfer(t.id, e instanceof Error ? e.message : "settlement error");
        json(res, 201, failed);
        return;
      }
    }
    json(res, 201, t);
  } catch (e) {
    if (e instanceof LedgerError) {
      if (e.code === "NOT_FOUND") throw new HttpError(404, e.message);
      if (e.code === "INSUFFICIENT_FUNDS") throw new HttpError(422, e.message);
      throw new HttpError(409, e.message);
    }
    throw e;
  }
});

route("GET", "/v1/transfers", async ({ res, svc, req, url }) => {
  authorize(svc, req);
  const state = url.searchParams.get("state") ?? undefined;
  json(res, 200, svc.ledger.listTransfers(state));
});

route("GET", "/v1/transfers/:id", async ({ res, svc, req, url }) => {
  authorize(svc, req);
  const id = url.pathname.split("/")[3] ?? "";
  try {
    json(res, 200, svc.ledger.getTransfer(id));
  } catch (e) {
    if (e instanceof LedgerError && e.code === "NOT_FOUND") throw new HttpError(404, e.message);
    throw e;
  }
});

route("POST", "/v1/transfers/:id/settle", async ({ res, svc, req, raw, url }) => {
  const a = authorize(svc, req);
  requireTier(a, "business");
  const id = url.pathname.split("/")[3] ?? "";
  const body = parseJson<{ onchain_tx?: string }>(raw ?? "{}");
  if (!body.onchain_tx) throw new HttpError(400, "onchain_tx required");
  try {
    json(res, 200, svc.ledger.settleTransfer(id, body.onchain_tx));
  } catch (e) {
    if (e instanceof LedgerError) {
      if (e.code === "NOT_FOUND") throw new HttpError(404, e.message);
      throw new HttpError(409, e.message);
    }
    throw e;
  }
});

// ---------- on-ramp: quotes (tiered spread) & orders ----------

route("GET", "/v1/onramp/quote", async ({ res, svc, req, url }) => {
  const a = authorize(svc, req);
  const fiat = url.searchParams.get("fiat");
  const amount = url.searchParams.get("amount");
  if (!fiat || !amount) throw new HttpError(400, "fiat and amount required");
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, "amount must be positive");
  try {
    const q = await svc.fx.rate(fiat);
    const sp = spreadForTier(a.tier, n, q.rate);
    json(res, 200, {
      fiat: q.fiat,
      amount: n,
      rate: q.rate,
      rate_provider: q.provider,
      fetched_at: new Date(q.fetchedAt).toISOString(),
      spread_bps: a.spreadBps,
      gross_usdc: sp.grossUsdc,
      spread_usdc: sp.spreadUsdc,
      net_usdc: sp.netUsdc,
      net_usdc_micro: BigInt(Math.round(sp.netUsdc * 1e6)).toString(),
      tier: a.tier,
      note: a.partnerId === null
        ? "operator pricing (0 bps)"
        : `net of ${a.spreadBps} bps ${a.tier} spread — upgrade tier for a better rate`,
    });
  } catch (e) {
    if (e instanceof FxError) throw new HttpError(503, e.message); // FAIL CLOSED
    throw e;
  }
});

async function createOnRampOrder(
  svc: Services,
  a: AuthContext,
  p: { provider: "mpesa" | "paystack" | "stripe"; accountId: string; fiat: string; fiatAmount: number; currency: string },
): Promise<{ usdcMicro: bigint; rate: number; spreadUsdc: number }> {
  const quote = await svc.fx.rate(p.currency);
  const sp = spreadForTier(a.tier, p.fiatAmount, quote.rate);
  const usdcMicro = BigInt(Math.round(sp.netUsdc * 1e6));
  if (usdcMicro <= 0n) throw new HttpError(422, "amount too small after spread");
  checkOnrampCap(svc, a, usdcMicro);
  if (a.partnerId !== null) svc.registry.addOnrampUsage(a.partnerId, usdcMicro);
  return { usdcMicro, rate: quote.rate, spreadUsdc: sp.spreadUsdc };
}

route("POST", "/v1/onramp/mpesa", async ({ res, svc, req, raw }) => {
  const a = authorize(svc, req);
  requireTier(a, "sandbox");
  if (!svc.mpesa) throw new HttpError(503, "M-Pesa adapter not configured");
  const body = parseJson<{ account_id?: string; phone?: string; kes?: number }>(raw ?? "{}");
  if (!body.account_id || !body.phone || !body.kes) throw new HttpError(400, "account_id, phone, kes required");
  const acct = svc.ledger.getAccount(body.account_id);
  if (svc.cfg.kycRequired && acct.kyc_tier === 0) throw new HttpError(403, "KYC required before on-ramp");
  try {
    const priced = await createOnRampOrder(svc, a, { provider: "mpesa", accountId: acct.id, fiat: "KES", fiatAmount: body.kes, currency: "KES" });
    const order = svc.ledger.createOnRampOrder({
      account_id: acct.id, provider: "mpesa", fiat: "KES",
      fiat_amount: String(body.kes), usdc_micro: priced.usdcMicro, rate: String(priced.rate),
    });
    try {
      const init = await svc.mpesa.stkPush({
        phone: body.phone, amountKes: body.kes,
        accountReference: order.id, description: "RAILER on-ramp",
      });
      json(res, 201, {
        order_id: order.id, merchant_request_id: init.merchantRequestId, checkout_request_id: init.checkoutRequestId,
        customer_message: init.customerMessage,
        pricing: { tier: a.tier, spread_bps: a.spreadBps, net_usdc_micro: priced.usdcMicro.toString(), spread_usdc: priced.spreadUsdc },
      });
    } catch (e) {
      svc.ledger.failOnRampOrder(order.id, e instanceof Error ? e.message : "stkpush failed");
      throw new HttpError(502, `mpesa initiation failed: ${e instanceof Error ? e.message : "unknown"}`);
    }
  } catch (e) {
    if (e instanceof FxError) throw new HttpError(503, e.message);
    throw e;
  }
});

route("POST", "/v1/onramp/paystack", async ({ res, svc, req, raw }) => {
  const a = authorize(svc, req);
  requireTier(a, "sandbox");
  if (!svc.paystack) throw new HttpError(503, "Paystack adapter not configured");
  const body = parseJson<{ account_id?: string; email?: string; amount?: number; currency?: string }>(raw ?? "{}");
  if (!body.account_id || !body.email || !body.amount || !body.currency) {
    throw new HttpError(400, "account_id, email, amount, currency required");
  }
  const acct = svc.ledger.getAccount(body.account_id);
  if (svc.cfg.kycRequired && acct.kyc_tier === 0) throw new HttpError(403, "KYC required before on-ramp");
  try {
    const priced = await createOnRampOrder(svc, a, { provider: "paystack", accountId: acct.id, fiat: body.currency, fiatAmount: body.amount, currency: body.currency });
    const order = svc.ledger.createOnRampOrder({
      account_id: acct.id, provider: "paystack", fiat: body.currency.toUpperCase(),
      fiat_amount: String(body.amount), usdc_micro: priced.usdcMicro, rate: String(priced.rate),
    });
    try {
      const init = await svc.paystack.initialize({
        email: body.email, amountMajor: body.amount, currency: body.currency, reference: order.id,
      });
      json(res, 201, {
        order_id: order.id, authorization_url: init.authorizationUrl, reference: init.reference,
        pricing: { tier: a.tier, spread_bps: a.spreadBps, net_usdc_micro: priced.usdcMicro.toString(), spread_usdc: priced.spreadUsdc },
      });
    } catch (e) {
      svc.ledger.failOnRampOrder(order.id, e instanceof Error ? e.message : "init failed");
      throw new HttpError(502, `paystack initiation failed: ${e instanceof Error ? e.message : "unknown"}`);
    }
  } catch (e) {
    if (e instanceof FxError) throw new HttpError(503, e.message);
    throw e;
  }
});

route("POST", "/v1/onramp/stripe", async ({ res, svc, req, raw }) => {
  const a = authorize(svc, req);
  requireTier(a, "sandbox");
  if (!svc.stripe) throw new HttpError(503, "Stripe adapter not configured");
  const body = parseJson<{ account_id?: string; email?: string; amount?: number; currency?: string }>(raw ?? "{}");
  if (!body.account_id || !body.email || !body.amount || !body.currency) {
    throw new HttpError(400, "account_id, email, amount, currency required");
  }
  const acct = svc.ledger.getAccount(body.account_id);
  if (svc.cfg.kycRequired && acct.kyc_tier === 0) throw new HttpError(403, "KYC required before on-ramp");
  try {
    const priced = await createOnRampOrder(svc, a, { provider: "stripe", accountId: acct.id, fiat: body.currency, fiatAmount: body.amount, currency: body.currency });
    const order = svc.ledger.createOnRampOrder({
      account_id: acct.id, provider: "stripe", fiat: body.currency.toUpperCase(),
      fiat_amount: String(body.amount), usdc_micro: priced.usdcMicro, rate: String(priced.rate),
    });
    try {
      const intent = await svc.stripe.createIntent({ amountMajor: body.amount, currency: body.currency, email: body.email });
      json(res, 201, {
        order_id: order.id, payment_intent_id: intent.id, client_secret: intent.clientSecret,
        pricing: { tier: a.tier, spread_bps: a.spreadBps, net_usdc_micro: priced.usdcMicro.toString(), spread_usdc: priced.spreadUsdc },
      });
    } catch (e) {
      svc.ledger.failOnRampOrder(order.id, e instanceof Error ? e.message : "intent failed");
      throw new HttpError(502, `stripe initiation failed: ${e instanceof Error ? e.message : "unknown"}`);
    }
  } catch (e) {
    if (e instanceof FxError) throw new HttpError(503, e.message);
    throw e;
  }
});

// ---------- webhooks (signature-verified, no auth) ----------

route("POST", "/webhooks/mpesa", async ({ res, svc, raw }) => {
  if (!svc.mpesa) throw new HttpError(503, "M-Pesa adapter not configured");
  const body = parseJson<MpesaCallbackBody>(raw ?? "{}");
  const result = svc.mpesa.parseCallback(body);
  const ref = result.settled ? result.ref : null;
  if (result.settled && ref) {
    const order = findOnRampByRef(svc, ref);
    if (order && order.state === "initiated") {
      svc.ledger.creditOnRamp(order.account_id, order.usdc_micro, order.id);
    }
  }
  json(res, 200, { received: true });
});

route("POST", "/webhooks/paystack", async ({ req, res, svc, raw }) => {
  if (!svc.paystack) throw new HttpError(503, "Paystack adapter not configured");
  const sig = req.headers["x-paystack-signature"];
  if (typeof sig !== "string" || !svc.paystack.verifyWebhook(raw ?? "", sig)) {
    throw new HttpError(401, "invalid signature");
  }
  const body = parseJson<{ event?: string; data?: { reference?: string; status?: string } }>(raw ?? "{}");
  if (body.event === "charge.success" && body.data?.reference) {
    const order = findOnRampByRef(svc, body.data.reference);
    if (order && order.state === "initiated") {
      svc.ledger.creditOnRamp(order.account_id, order.usdc_micro, order.id);
    }
  }
  json(res, 200, { received: true });
});

route("POST", "/webhooks/stripe", async ({ req, res, svc, raw }) => {
  if (!svc.stripe) throw new HttpError(503, "Stripe adapter not configured");
  const sig = req.headers["stripe-signature"];
  if (typeof sig !== "string" || !svc.stripe.verifyWebhook(raw ?? "", sig)) {
    throw new HttpError(401, "invalid signature");
  }
  const body = parseJson<{ type?: string; data?: { object?: { id?: string; metadata?: Record<string, string> } } }>(raw ?? "{}");
  if (body.type === "payment_intent.succeeded") {
    const id = body.data?.object?.id;
    if (id) {
      const order = findOnRampByRef(svc, id);
      if (order && order.state === "initiated") {
        svc.ledger.creditOnRamp(order.account_id, order.usdc_micro, order.id);
      }
    }
  }
  json(res, 200, { received: true });
});

// ---------- audit (business+) ----------

route("GET", "/v1/audit/head", async ({ res, svc, req }) => {
  const a = authorize(svc, req);
  requireTier(a, "business");
  const head = svc.ledger.chainHead();
  json(res, 200, { seq: head.seq, head: head.hash, total_events: head.seq });
});

route("GET", "/v1/audit", async ({ res, svc, req, url }) => {
  const a = authorize(svc, req);
  requireTier(a, "business");
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 500);
  const offset = Math.max(Number(url.searchParams.get("offset") ?? 0), 0);
  json(res, 200, svc.ledger.auditPage(limit, offset));
});

function findOnRampByRef(svc: Services, ref: string) {
  // The order id is used as the provider reference at initiation.
  return svc.ledger.getOnRampOrder(ref);
}

// ---------- request dispatch ----------

const PUBLIC_PATHS = new Set(["/health", "/v1/products", "/v1/partners/signup"]);
const PUBLIC_PREFIXES = ["/webhooks/"];

export async function handle(svc: Services, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const isPublic = PUBLIC_PATHS.has(url.pathname) || PUBLIC_PREFIXES.some((p) => url.pathname.startsWith(p));
  try {
    for (const r of routes) {
      if (r.method !== req.method || !r.pattern.test(url.pathname)) continue;
      const raw = req.method === "POST" || req.method === "PUT" ? await readBody(req) : undefined;
      const auth = isPublic ? null : authorize(svc, req);
      await r.handler({ req, res, svc, url, raw, auth });
      return;
    }
    json(res, 404, { error: `no route: ${req.method} ${url.pathname}` });
  } catch (e) {
    if (e instanceof HttpError) {
      json(res, e.status, { error: e.message });
      return;
    }
    if (e instanceof LedgerError) {
      json(res, 400, { error: e.message });
      return;
    }
    if (e instanceof PartnersError) {
      json(res, 400, { error: e.message });
      return;
    }
    if (e instanceof FxError) {
      json(res, 503, { error: e.message }); // fail closed
      return;
    }
    if (e instanceof ArcError) {
      json(res, 502, { error: e.message });
      return;
    }
    console.error("rails: unhandled", e);
    json(res, 500, { error: "internal error" });
  }
}

// ---------- startup self-check ----------

export async function selfCheck(svc: Services): Promise<void> {
  const { cfg } = svc;
  const problems: string[] = [];
  try {
    const chainId = await svc.arc.chainId();
    if (chainId !== 5042 && chainId !== 5042002) {
      problems.push(`ARC_RPC_URL chain id ${chainId} is not Arc (5042/5042002)`);
    }
    const decimals = await svc.arc.usdcDecimals();
    if (decimals !== 6) problems.push(`USDC at ${cfg.usdcAddress} reports ${decimals} decimals, expected 6`);
    const symbol = await svc.arc.usdcSymbol();
    if (symbol !== "USDC") problems.push(`token at ${cfg.usdcAddress} reports symbol ${symbol}, expected USDC`);
  } catch (e) {
    problems.push(`cannot reach Arc RPC ${cfg.arcRpcUrl}: ${e instanceof Error ? e.message : "unknown"}`);
  }
  if (problems.length > 0) {
    throw new Error(`rails self-check failed:\n  - ${problems.join("\n  - ")}`);
  }
}

// ---------- main ----------

export function main(): void {
  const cfg = loadConfig();
  const svc = buildServices(cfg);
  const server = http.createServer((req, res) => {
    void handle(svc, req, res);
  });
  const shuttingDown = { value: false };
  server.listen(cfg.port, "0.0.0.0", () => {
    const partners = svc.registry.listPartners().length;
    console.log(`railer-rails listening on http://0.0.0.0:${cfg.port} (arc-5042, db ${cfg.databasePath}, ${partners} partner(s))`);
    console.log("business layer: POST /v1/partners/signup (self-service, starts at sandbox) · GET /v1/products (public catalog)");
  });
  const shutdown = (): void => {
    if (shuttingDown.value) return;
    shuttingDown.value = true;
    console.log("rails: shutting down");
    server.close(() => {
      svc.ledger.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && process.argv[1].endsWith("server.js")) {
  main();
}

/** RAILER rails — institutional banking API on Arc Mainnet (chain 5042).
 *  Node 22+ / node:sqlite / viem. Fail-fast config, durable hash-chained
 *  ledger, live FX (fail-closed), real PSP adapters, on-chain settlement. */
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { loadConfig } from "./config.js";
import { Auth } from "./auth.js";
import { Ledger, LedgerError } from "./ledger.js";
import { FxService, FxError } from "./fx.js";
import { ArcClient, ArcError } from "./arc.js";
import { MpesaAdapter, type MpesaCallbackBody } from "./adapters/mpesa.js";
import { PaystackAdapter } from "./adapters/paystack.js";
import { StripeAdapter } from "./adapters/stripe.js";

export interface Services {
  ledger: Ledger;
  auth: Auth;
  fx: FxService;
  arc: ArcClient;
  mpesa: MpesaAdapter | null;
  paystack: PaystackAdapter | null;
  stripe: StripeAdapter | null;
  cfg: ReturnType<typeof loadConfig>;
}

export function buildServices(cfg: ReturnType<typeof loadConfig>): Services {
  return {
    ledger: new Ledger(cfg.databasePath),
    auth: new Auth(cfg.apiKeysRaw),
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

function requireAuth(svc: Services, req: IncomingMessage): void {
  const h = req.headers["authorization"];
  if (typeof h !== "string" || !h.startsWith("Bearer ") || !svc.auth.verify(h.slice(7))) {
    throw new HttpError(401, "unauthorized");
  }
}

function parseJson<T>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, "invalid JSON body");
  }
}

function microToUsdcString(micro: bigint): string {
  const whole = micro / 1_000_000n;
  const frac = (micro % 1_000_000n).toString().padStart(6, "0");
  return `${whole}.${frac}`;
}

// ---------- router ----------

type Handler = (ctx: { req: IncomingMessage; res: ServerResponse; svc: Services; url: URL; raw: string | undefined }) => Promise<void>;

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

// ---------- API routes ----------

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

route("POST", "/v1/accounts", async ({ res, svc, req, raw }) => {
  requireAuth(svc, req);
  const body = parseJson<{ label?: string }>(raw ?? "{}");
  if (typeof body.label !== "string" || body.label.length === 0) throw new HttpError(400, "label required");
  const acct = svc.ledger.createAccount(body.label);
  json(res, 201, acct);
});

route("GET", "/v1/accounts", async ({ res, svc, req }) => {
  requireAuth(svc, req);
  json(res, 200, svc.ledger.listAccounts());
});

route("GET", "/v1/accounts/:id", async ({ res, svc, req, url }) => {
  requireAuth(svc, req);
  const id = url.pathname.split("/")[3] ?? "";
  try {
    json(res, 200, svc.ledger.getAccount(id));
  } catch (e) {
    if (e instanceof LedgerError && e.code === "NOT_FOUND") throw new HttpError(404, e.message);
    throw e;
  }
});

route("POST", "/v1/accounts/:id/kyc", async ({ res, svc, req, raw, url }) => {
  requireAuth(svc, req);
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

route("POST", "/v1/transfers", async ({ res, svc, req, raw }) => {
  requireAuth(svc, req);
  const body = parseJson<{ from?: string; to?: string; amount_micro?: string; memo?: string }>(raw ?? "{}");
  const from = body.from;
  const to = body.to;
  const amt = body.amount_micro ? BigInt(body.amount_micro) : null;
  if (!from || !to || amt === null || amt <= 0n) throw new HttpError(400, "from, to, amount_micro required");
  const idem = typeof req.headers["idempotency-key"] === "string" ? (req.headers["idempotency-key"] as string) : null;
  try {
    const fromAcct = svc.ledger.getAccount(from);
    const toAcct = svc.ledger.getAccount(to);
    if (svc.cfg.kycRequired && fromAcct.kyc_tier === 0) {
      throw new HttpError(403, "KYC required before transfers — POST /v1/accounts/:id/kyc");
    }
    if (fromAcct.balance_micro < amt) throw new HttpError(422, "insufficient funds");
    void toAcct;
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
  requireAuth(svc, req);
  const state = url.searchParams.get("state") ?? undefined;
  json(res, 200, svc.ledger.listTransfers(state));
});

route("GET", "/v1/transfers/:id", async ({ res, svc, req, url }) => {
  requireAuth(svc, req);
  const id = url.pathname.split("/")[3] ?? "";
  try {
    json(res, 200, svc.ledger.getTransfer(id));
  } catch (e) {
    if (e instanceof LedgerError && e.code === "NOT_FOUND") throw new HttpError(404, e.message);
    throw e;
  }
});

route("POST", "/v1/transfers/:id/settle", async ({ res, svc, req, raw, url }) => {
  requireAuth(svc, req);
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

route("GET", "/v1/onramp/quote", async ({ res, svc, req, url }) => {
  requireAuth(svc, req);
  const fiat = url.searchParams.get("fiat");
  const amount = url.searchParams.get("amount");
  if (!fiat || !amount) throw new HttpError(400, "fiat and amount required");
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, "amount must be positive");
  try {
    const q = await svc.fx.rate(fiat);
    const usdc = n / q.rate; // fiat -> USD -> USDC (1:1)
    const usdcMicro = BigInt(Math.round(usdc * 1_000_000));
    json(res, 200, {
      fiat: q.fiat,
      amount: n,
      rate: q.rate,
      usdc: Number(usdcMicro) / 1e6,
      usdc_micro: usdcMicro.toString(),
      fetched_at: new Date(q.fetchedAt).toISOString(),
      provider: q.provider,
    });
  } catch (e) {
    if (e instanceof FxError) throw new HttpError(503, e.message); // FAIL CLOSED
    throw e;
  }
});

route("POST", "/v1/onramp/mpesa", async ({ res, svc, req, raw }) => {
  requireAuth(svc, req);
  if (!svc.mpesa) throw new HttpError(503, "M-Pesa adapter not configured");
  const body = parseJson<{ account_id?: string; phone?: string; kes?: number }>(raw ?? "{}");
  if (!body.account_id || !body.phone || !body.kes) throw new HttpError(400, "account_id, phone, kes required");
  const acct = svc.ledger.getAccount(body.account_id);
  if (svc.cfg.kycRequired && acct.kyc_tier === 0) throw new HttpError(403, "KYC required before on-ramp");
  const quote = await svc.fx.rate("KES");
  const usdcMicro = BigInt(Math.round((body.kes / quote.rate) * 1_000_000));
  const order = svc.ledger.createOnRampOrder({
    account_id: acct.id, provider: "mpesa", fiat: "KES",
    fiat_amount: String(body.kes), usdc_micro: usdcMicro, rate: String(quote.rate),
  });
  try {
    const init = await svc.mpesa.stkPush({
      phone: body.phone, amountKes: body.kes,
      accountReference: order.id, description: "RAILER on-ramp",
    });
    json(res, 201, { order_id: order.id, merchant_request_id: init.merchantRequestId, checkout_request_id: init.checkoutRequestId, customer_message: init.customerMessage });
  } catch (e) {
    svc.ledger.failOnRampOrder(order.id, e instanceof Error ? e.message : "stkpush failed");
    throw new HttpError(502, `mpesa initiation failed: ${e instanceof Error ? e.message : "unknown"}`);
  }
});

route("POST", "/v1/onramp/paystack", async ({ res, svc, req, raw }) => {
  requireAuth(svc, req);
  if (!svc.paystack) throw new HttpError(503, "Paystack adapter not configured");
  const body = parseJson<{ account_id?: string; email?: string; amount?: number; currency?: string }>(raw ?? "{}");
  if (!body.account_id || !body.email || !body.amount || !body.currency) {
    throw new HttpError(400, "account_id, email, amount, currency required");
  }
  const acct = svc.ledger.getAccount(body.account_id);
  if (svc.cfg.kycRequired && acct.kyc_tier === 0) throw new HttpError(403, "KYC required before on-ramp");
  const quote = await svc.fx.rate(body.currency);
  const usdcMicro = BigInt(Math.round((body.amount / quote.rate) * 1_000_000));
  const order = svc.ledger.createOnRampOrder({
    account_id: acct.id, provider: "paystack", fiat: body.currency.toUpperCase(),
    fiat_amount: String(body.amount), usdc_micro: usdcMicro, rate: String(quote.rate),
  });
  try {
    const init = await svc.paystack.initialize({
      email: body.email, amountMajor: body.amount, currency: body.currency, reference: order.id,
    });
    json(res, 201, { order_id: order.id, authorization_url: init.authorizationUrl, reference: init.reference });
  } catch (e) {
    svc.ledger.failOnRampOrder(order.id, e instanceof Error ? e.message : "init failed");
    throw new HttpError(502, `paystack initiation failed: ${e instanceof Error ? e.message : "unknown"}`);
  }
});

route("POST", "/v1/onramp/stripe", async ({ res, svc, req, raw }) => {
  requireAuth(svc, req);
  if (!svc.stripe) throw new HttpError(503, "Stripe adapter not configured");
  const body = parseJson<{ account_id?: string; email?: string; amount?: number; currency?: string }>(raw ?? "{}");
  if (!body.account_id || !body.email || !body.amount || !body.currency) {
    throw new HttpError(400, "account_id, email, amount, currency required");
  }
  const acct = svc.ledger.getAccount(body.account_id);
  if (svc.cfg.kycRequired && acct.kyc_tier === 0) throw new HttpError(403, "KYC required before on-ramp");
  const quote = await svc.fx.rate(body.currency);
  const usdcMicro = BigInt(Math.round((body.amount / quote.rate) * 1_000_000));
  const order = svc.ledger.createOnRampOrder({
    account_id: acct.id, provider: "stripe", fiat: body.currency.toUpperCase(),
    fiat_amount: String(body.amount), usdc_micro: usdcMicro, rate: String(quote.rate),
  });
  try {
    const intent = await svc.stripe.createIntent({ amountMajor: body.amount, currency: body.currency, email: body.email });
    json(res, 201, { order_id: order.id, payment_intent_id: intent.id, client_secret: intent.clientSecret });
  } catch (e) {
    svc.ledger.failOnRampOrder(order.id, e instanceof Error ? e.message : "intent failed");
    throw new HttpError(502, `stripe initiation failed: ${e instanceof Error ? e.message : "unknown"}`);
  }
});

// Webhooks (no auth — signature verification instead)

route("POST", "/webhooks/mpesa", async ({ res, svc, raw }) => {
  if (!svc.mpesa) throw new HttpError(503, "M-Pesa adapter not configured");
  const body = parseJson<MpesaCallbackBody>(raw ?? "{}");
  const result = svc.mpesa.parseCallback(body);
  const ref = result.settled ? result.ref : null;
  // look up order by provider reference stored at initiation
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

route("GET", "/v1/audit/head", async ({ res, svc, req }) => {
  requireAuth(svc, req);
  const head = svc.ledger.chainHead();
  json(res, 200, { seq: head.seq, head: head.hash, total_events: head.seq });
});

route("GET", "/v1/audit", async ({ res, svc, req, url }) => {
  requireAuth(svc, req);
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 500);
  const offset = Math.max(Number(url.searchParams.get("offset") ?? 0), 0);
  json(res, 200, svc.ledger.auditPage(limit, offset));
});

function findOnRampByRef(svc: Services, ref: string) {
  // The order id is used as the provider reference at initiation.
  return svc.ledger.getOnRampOrder(ref);
}

// ---------- request dispatch ----------

export async function handle(svc: Services, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const isWebhook = url.pathname.startsWith("/webhooks/");
  try {
    for (const r of routes) {
      if (r.method !== req.method || !r.pattern.test(url.pathname)) continue;
      const raw = req.method === "POST" || req.method === "PUT" ? await readBody(req) : undefined;
      await r.handler({ req, res, svc, url, raw });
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
  } finally {
    void isWebhook;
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
    console.log(`railer-rails listening on http://0.0.0.0:${cfg.port} (arc-5042, db ${cfg.databasePath})`);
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

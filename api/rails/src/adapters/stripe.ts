/** Stripe adapter. Real PaymentIntent flow for crypto on-ramp compliance:
 *  create intent -> payer completes -> webhook (signature-verified) settles.
 *  Webhook verification uses the official v1 scheme (t=,v1=) with timing-safe
 *  comparison and a 5-minute tolerance window. */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface StripeConfig {
  secretKey: string;
  baseUrl: string;
  webhookSecret: string;
}

export interface StripeIntent {
  id: string;
  clientSecret: string;
}

export class StripeAdapter {
  constructor(private readonly cfg: StripeConfig) {}

  private async call(path: string, params: Record<string, string>, method: "POST" | "GET" = "POST"): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.cfg.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.cfg.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: method === "POST" ? new URLSearchParams(params).toString() : null,
    });
    if (!res.ok) throw new Error(`stripe ${path} HTTP ${res.status}: ${await res.text()}`);
    return (await res.json()) as Record<string, unknown>;
  }

  async createIntent(p: { amountMajor: number; currency: string; email: string }): Promise<StripeIntent> {
    const body = await this.call("/v1/payment_intents", {
      amount: String(Math.round(p.amountMajor * 100)), // stripe minor units
      currency: p.currency.toLowerCase(),
      "metadata[email]": p.email,
      "automatic_payment_methods[enabled]": "true",
    });
    const id = body["id"] as string | undefined;
    const cs = body["client_secret"] as string | undefined;
    if (!id || !cs) throw new Error("stripe: malformed intent response");
    return { id, clientSecret: cs };
  }

  /** Verify a Stripe webhook signature header: t=<ts>,v1=<hmac>. */
  verifyWebhook(rawBody: string, header: string | undefined): boolean {
    if (!header) return false;
    const parts = Object.fromEntries(
      header.split(",").map((kv) => {
        const eq = kv.indexOf("=");
        return eq === -1 ? [kv, ""] : [kv.slice(0, eq).trim(), kv.slice(eq + 1)];
      }),
    );
    const t = parts["t"];
    const v1 = parts["v1"];
    if (!t || !v1) return false;
    const age = Math.abs(Date.now() / 1000 - Number(t));
    if (!Number.isFinite(age) || age > 300) return false; // 5-minute window
    const expected = createHmac("sha256", this.cfg.webhookSecret).update(`${t}.${rawBody}`).digest("hex");
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(v1, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

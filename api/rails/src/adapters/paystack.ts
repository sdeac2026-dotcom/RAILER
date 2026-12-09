/** Paystack adapter (NGN, GHS, KES, ZAR, USD …). Real init/verify flow:
 *  init transaction -> payer completes on Paystack's hosted page -> webhook
 *  (or verify) confirms. Webhooks are HMAC-SHA512 verified with the secret key. */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface PaystackConfig {
  secretKey: string;
  baseUrl: string;
  callbackUrl: string;
}

export interface PaystackInit {
  authorizationUrl: string;
  reference: string;
}

export class PaystackAdapter {
  constructor(private readonly cfg: PaystackConfig) {}

  async initialize(p: { email: string; amountMajor: number; currency: string; reference: string }): Promise<PaystackInit> {
    const res = await fetch(`${this.cfg.baseUrl}/transaction/initialize`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.cfg.secretKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: p.email,
        amount: Math.round(p.amountMajor * 100), // paystack minor units
        currency: p.currency.toUpperCase(),
        callback_url: this.cfg.callbackUrl,
        reference: p.reference,
      }),
    });
    if (!res.ok) throw new Error(`paystack init HTTP ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as {
      status?: boolean;
      data?: { authorization_url?: string; reference?: string };
    };
    if (!body.status || !body.data?.authorization_url) throw new Error("paystack init: malformed response");
    return { authorizationUrl: body.data.authorization_url, reference: body.data.reference ?? p.reference };
  }

  async verify(reference: string): Promise<{ settled: boolean; amountMajor: number; currency: string }> {
    const res = await fetch(`${this.cfg.baseUrl}/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${this.cfg.secretKey}` },
    });
    if (!res.ok) throw new Error(`paystack verify HTTP ${res.status}`);
    const body = (await res.json()) as {
      data?: { status?: string; amount?: number; currency?: string };
    };
    const d = body.data ?? {};
    return {
      settled: d.status === "success",
      amountMajor: (d.amount ?? 0) / 100,
      currency: d.currency ?? "NGN",
    };
  }

  /** Verify the x-paystack-signature header (HMAC-SHA512 of the raw body). */
  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    if (!signature) return false;
    const expected = createHmac("sha512", this.cfg.secretKey).update(rawBody).digest("hex");
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(signature, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

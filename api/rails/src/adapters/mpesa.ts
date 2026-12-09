/** M-Pesa Daraja adapter (Safaricom). Real STK Push flow:
 *  initiate -> provider shows push on the payer's phone -> callback hits our
 *  webhook -> order settles. Credentials come from env; no mock mode. */
import { createBase64, darajaTimestamp } from "./mpesa-crypto.js";

export interface MpesaConfig {
  baseUrl: string;
  key: string;
  secret: string;
  shortcode: string;
  passkey: string;
  callbackUrl: string;
}

export interface MpesaInitiateResult {
  merchantRequestId: string;
  checkoutRequestId: string;
  customerMessage: string;
}

export interface MpesaCallbackBody {
  Body?: {
    stkCallback?: {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResultCode?: number;
      ResultDesc?: string;
      CallbackMetadata?: { Item?: Array<{ Name: string; Value?: string | number }> };
    };
  };
}

export class MpesaAdapter {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly cfg: MpesaConfig) {}

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt - 60_000) return this.token.value;
    const basic = createBase64(`${this.cfg.key}:${this.cfg.secret}`);
    const res = await fetch(`${this.cfg.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${basic}` },
    });
    if (!res.ok) throw new AdapterError(`mpesa oauth HTTP ${res.status}`);
    const body = (await res.json()) as { access_token?: string; expires_in?: string };
    if (!body.access_token) throw new AdapterError("mpesa oauth: no token");
    this.token = { value: body.access_token, expiresAt: Date.now() + Number(body.expires_in ?? 3599) * 1000 };
    return this.token.value;
  }

  /** STK Push initiation. Amount in whole currency units (KES). */
  async stkPush(p: { phone: string; amountKes: number; accountReference: string; description: string }): Promise<MpesaInitiateResult> {
    const token = await this.accessToken();
    const timestamp = darajaTimestamp();
    const password = createBase64(`${this.cfg.shortcode}${this.cfg.passkey}${timestamp}`);
    const res = await fetch(`${this.cfg.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        BusinessShortCode: this.cfg.shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: "CustomerPayBillOnline",
        Amount: Math.round(p.amountKes),
        PartyA: p.phone,
        PartyB: this.cfg.shortcode,
        PhoneNumber: p.phone,
        CallBackURL: this.cfg.callbackUrl,
        AccountReference: p.accountReference.slice(0, 12),
        TransactionDesc: p.description.slice(0, 13),
      }),
    });
    if (!res.ok) throw new AdapterError(`mpesa stkpush HTTP ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as {
      MerchantRequestID?: string; CheckoutRequestID?: string; CustomerMessage?: string;
    };
    if (!body.MerchantRequestID || !body.CheckoutRequestID) {
      throw new AdapterError("mpesa stkpush: malformed response");
    }
    return {
      merchantRequestId: body.MerchantRequestID,
      checkoutRequestId: body.CheckoutRequestID,
      customerMessage: body.CustomerMessage ?? "Check your phone to complete payment.",
    };
  }

  /** Parse a callback; returns settled amount in KES (major units) or null. */
  parseCallback(body: MpesaCallbackBody): { settled: true; amountKes: number; ref: string } | { settled: false; reason: string } {
    const cb = body.Body?.stkCallback;
    if (!cb) return { settled: false, reason: "malformed callback" };
    if (cb.ResultCode !== 0) return { settled: false, reason: `resultCode ${cb.ResultCode}: ${cb.ResultDesc ?? ""}` };
    const amount = cb.CallbackMetadata?.Item?.find((i) => i.Name === "Amount")?.Value;
    if (typeof amount !== "number") return { settled: false, reason: "no amount in callback" };
    return { settled: true, amountKes: amount, ref: cb.CheckoutRequestID ?? cb.MerchantRequestID ?? "unknown" };
  }
}

export class AdapterError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "AdapterError";
  }
}

/** Rails API client. NO demo mode: if VITE_API_BASE is unset the console
 *  shows a "not configured" state and every panel reports it — never fake
 *  numbers. Every request aborts after 4 s (no hanging sockets). */

export interface Quote {
  fiat: string;
  amount: number;
  rate: number;
  usdc: number;
  usdc_micro: string;
  fetched_at: string;
  provider: string;
}

export interface AuditHead {
  seq: number;
  head: string;
  total_events: number;
}

export interface Account {
  id: string;
  label: string;
  kyc_tier: number;
  balance_micro: string;
  created_at: string;
}

export interface Transfer {
  id: string;
  from_account: string;
  to_account: string;
  amount_micro: string;
  memo: string;
  state: "pending" | "settled" | "failed";
  onchain_tx: string | null;
  created_at: string;
}

export interface Health {
  ok: boolean;
  service: string;
  chain: string;
  audit_seq: number;
  settlement_ready: boolean;
  adapters: { mpesa: boolean; paystack: boolean; stripe: boolean };
}

export interface TierRow {
  tier: "sandbox" | "standard" | "business" | "institutional";
  rpm: number;
  daily_onramp_usdc: number;
  spread_bps: number;
  settlement: boolean;
}

export interface ProductRow {
  id: string;
  name: string;
  segment: "institutions" | "smes" | "individuals" | "non-participants" | "operators";
  endpoint: string;
  minTier: string | null;
  minTierLabel: string;
  availability: "live" | "roadmap";
  description: string;
  monetization: string;
}

export interface Catalog {
  tiers: TierRow[];
  products: ProductRow[];
  note: string;
}

export interface SignupResponse {
  partner: {
    id: string;
    org: string;
    contact: string;
    country: string;
    tier: "sandbox" | "standard" | "business" | "institutional";
    status: string;
    created_at: string;
  };
  api_key: string;
  key_display: "ONCE";
  warning: string;
  next_steps: string[];
}

export interface Me {
  tier: "sandbox" | "standard" | "business" | "institutional" | "operator";
  partner: { id: string; org: string; tier: string; status: string } | null;
  limits?: { rpm: number; daily_onramp_usdc: number; spread_bps: number; settlement: boolean };
  usage_today?: { day: string; onramp_micro: string; requests: number };
  products?: Array<{ id: string; name: string; endpoint: string }>;
}

export class ApiNotConfiguredError extends Error {
  constructor() {
    super("VITE_API_BASE is not set — build with the rails URL (see ui/README.md)");
    this.name = "ApiNotConfiguredError";
  }
}

export class ApiError extends Error {
  constructor(public readonly status: number, msg: string) {
    super(msg);
    this.name = "ApiError";
  }
}

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";
const KEY_STORAGE = "railer_api_key";

export function configured(): boolean {
  return BASE !== "";
}

export function apiKey(): string {
  return typeof localStorage !== "undefined" ? (localStorage.getItem(KEY_STORAGE) ?? "") : "";
}

export function setApiKey(key: string): void {
  localStorage.setItem(KEY_STORAGE, key);
}

async function request<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  if (!BASE) throw new ApiNotConfiguredError();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const key = apiKey();
  if (key) headers["Authorization"] = `Bearer ${key}`;
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  if (res.status === 401) throw new ApiError(401, "unauthorized — set the API key in the header bar");
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ApiError(res.status, `${res.status}: ${text.slice(0, 140)}`);
  }
  return (await res.json()) as T;
}

export const api = {
  health: (): Promise<Health> => request<Health>("GET", "/health"),

  listAccounts: (): Promise<Account[]> => request<Account[]>("GET", "/v1/accounts"),

  createAccount: (label: string): Promise<Account> =>
    request<Account>("POST", "/v1/accounts", { label }),

  grantKyc: (id: string, tier: 1 | 2): Promise<Account> =>
    request<Account>("POST", `/v1/accounts/${id}/kyc`, { tier }),

  onrampQuote: (fiat: string, amount: number): Promise<Quote> =>
    request<Quote>("GET", `/v1/onramp/quote?fiat=${encodeURIComponent(fiat)}&amount=${amount}`),

  transfer: (from: string, to: string, amountMicro: string, memo: string): Promise<Transfer> =>
    request<Transfer>("POST", "/v1/transfers",
      { from, to, amount_micro: amountMicro, memo },
      `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),

  listTransfers: (state?: string): Promise<Transfer[]> =>
    request<Transfer[]>("GET", `/v1/transfers${state ? `?state=${state}` : ""}`),

  auditHead: (): Promise<AuditHead> => request<AuditHead>("GET", "/v1/audit/head"),

  // -- business layer ---------------------------------------------------
  catalog: (): Promise<Catalog> => {
    if (!BASE) throw new ApiNotConfiguredError();
    return fetch(`${BASE}/v1/products`, { signal: AbortSignal.timeout(4000) })
      .then(async (res) => {
        if (!res.ok) throw new ApiError(res.status, `${res.status}`);
        return (await res.json()) as Catalog;
      });
  },

  signup: (org: string, contact: string, country: string): Promise<SignupResponse> => {
    if (!BASE) throw new ApiNotConfiguredError();
    return fetch(`${BASE}/v1/partners/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ org, contact, country }),
      signal: AbortSignal.timeout(6000),
    }).then(async (res) => {
      if (!res.ok) throw new ApiError(res.status, (await res.text().catch(() => "")).slice(0, 140));
      return (await res.json()) as SignupResponse;
    });
  },

  me: (): Promise<Me> => request<Me>("GET", "/v1/me"),
};

export const fmtUsdc = (n: number): string =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const microToUsdc = (micro: string): number => Number(micro) / 1e6;

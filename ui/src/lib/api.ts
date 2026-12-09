/** Rails API client with a demo fallback.
 *  Every request aborts after 4 s (no hanging sockets). Set VITE_API_BASE to
 *  point at rails; leave it unset for demo mode. */
export interface Quote {
  fiat: string;
  amount: number;
  rate: number;
  fee_pct: number;
  usdc: number;
  usdc_micro: number;
}

export interface AuditHead {
  seq: number;
  total_events: number;
  head: string;
  history_len?: number;
}

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";
const KEY = typeof localStorage !== "undefined"
  ? (localStorage.getItem("railer_key") ?? "dev-key")
  : "dev-key";

async function getJson<T>(path: string): Promise<T> {
  if (!BASE) throw new Error("demo mode");
  const res = await fetch(`${BASE}${path}`, {
    headers: { Authorization: `Bearer ${KEY}` },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

const RATES: Record<string, number> = { KES: 129, NGN: 1550, EUR: 0.92, USD: 1 };

export const api = {
  async auditHead(): Promise<AuditHead> {
    try {
      return await getJson<AuditHead>("/v1/audit/head");
    } catch {
      return { seq: 1337, total_events: 1337, head: "0".repeat(64), history_len: 1337 };
    }
  },

  async onrampQuote(fiat: string, amount: number): Promise<Quote> {
    try {
      return await getJson<Quote>(`/v1/onramp/quote?fiat=${fiat}&amount=${amount}`);
    } catch {
      const rate = RATES[fiat] ?? 1;
      const usdc = (amount / rate) * 0.99;
      const usdc_micro = Math.round(usdc * 1e6);
      return { fiat, amount, rate, fee_pct: 0.01, usdc: usdc_micro / 1e6, usdc_micro };
    }
  },
};

export const fmtUsdc = (n: number): string =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

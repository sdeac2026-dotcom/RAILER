/** Live FX with a hard fail-closed policy.
 *
 *  - One live provider: exchangerate-api (open endpoint, no key required).
 *  - Rates are cached with a strict TTL; stale cache = 503, never a stale quote.
 *  - There is NO fallback rate and NO hardcoded rate anywhere in this codebase.
 *  - Supported fiats are exactly what the provider returns; unknown fiat = 503.
 */
export interface FxQuote {
  fiat: string;
  rate: number; // USD -> fiat
  fetchedAt: number;
  provider: string;
}

export class FxError extends Error {
  constructor(public readonly reason: string) {
    super(`fx unavailable: ${reason}`);
    this.name = "FxError";
  }
}

export class FxService {
  private cache: Map<string, { rates: Record<string, number>; fetchedAt: number }> = new Map();
  private inflight: Map<string, Promise<Record<string, number>>> = new Map();

  constructor(private readonly url: string, private readonly staleMs: number) {}

  /** USD -> fiat rate. Throws FxError on any failure — callers return 503. */
  async rate(fiat: string): Promise<FxQuote> {
    const code = fiat.toUpperCase();
    const entry = this.cache.get(code);
    const now = Date.now();
    if (entry && now - entry.fetchedAt < this.staleMs) {
      const r = entry.rates[code];
      if (typeof r === "number" && r > 0) {
        return { fiat: code, rate: r, fetchedAt: entry.fetchedAt, provider: "exchangerate-api" };
      }
    }
    const rates = await this.fetchRates(code);
    const r = rates[code];
    if (typeof r !== "number" || r <= 0) throw new FxError(`no USD->${code} rate from provider`);
    return { fiat: code, rate: r, fetchedAt: now, provider: "exchangerate-api" };
  }

  /** Single-flight fetch: concurrent requests share one upstream call. */
  private async fetchRates(forFiat: string): Promise<Record<string, number>> {
    const cached = this.cache.get(forFiat);
    if (cached && Date.now() - cached.fetchedAt < this.staleMs) return cached.rates;

    const existing = this.inflight.get(forFiat);
    if (existing) return existing;

    const p = (async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const res = await fetch(this.url, { signal: ctrl.signal });
        if (!res.ok) throw new FxError(`provider HTTP ${res.status}`);
        const body = (await res.json()) as { result?: string; rates?: Record<string, number> };
        if (body.result !== "success" || typeof body.rates !== "object" || body.rates === null) {
          throw new FxError("provider payload malformed");
        }
        this.cache.set(forFiat, { rates: body.rates, fetchedAt: Date.now() });
        return body.rates;
      } catch (e) {
        if (e instanceof FxError) throw e;
        throw new FxError(e instanceof Error ? e.message : "network failure");
      } finally {
        clearTimeout(timer);
        this.inflight.delete(forFiat);
      }
    })();
    this.inflight.set(forFiat, p);
    return p;
  }
}

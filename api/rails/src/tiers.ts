/** Partner tiers and the public product catalog — the business layer of rails.
 *
 *  Design intent (see PRODUCTION.md and the business-system design doc):
 *  - x402 pay-per-request is the zero-commitment entry for non-participants
 *    (no key, no signup — the facilitator handles it).
 *  - Self-service signup starts every partner at `sandbox`. Usage caps and
 *    pricing per tier; upgrades are operator actions.
 *  - Env keys (RAILS_API_KEYS) authenticate as `operator` — unlimited.
 *
 *  All numbers here are engineering defaults; commercial figures in the
 *  business-system design document are marked as proposals for approval. */

export type Tier = "operator" | "institutional" | "business" | "standard" | "sandbox";

export interface TierLimits {
  /** requests per minute per key (fixed window) */
  rpm: number;
  /** total on-ramp volume per UTC day, in micro-USDC */
  dailyOnrampMicro: bigint;
  /** FX spread kept by the platform, in basis points (1 bp = 0.01%) */
  spreadBps: number;
  /** whether this tier may call settlement (on-chain legs) */
  settlement: boolean;
}

export const TIERS: Record<Tier, TierLimits> = {
  operator: { rpm: 10_000, dailyOnrampMicro: 0n, spreadBps: 0, settlement: true }, // unlimited
  institutional: { rpm: 1_200, dailyOnrampMicro: 1_000_000_000_000n, spreadBps: 25, settlement: true }, // $1M/day
  business: { rpm: 300, dailyOnrampMicro: 50_000_000_000n, spreadBps: 35, settlement: true }, // $50k/day
  standard: { rpm: 120, dailyOnrampMicro: 5_000_000_000n, spreadBps: 50, settlement: true }, // $5k/day
  sandbox: { rpm: 60, dailyOnrampMicro: 500_000_000n, spreadBps: 75, settlement: false }, // $500/day
};

export function tierRank(t: Tier): number {
  return { operator: 4, institutional: 3, business: 2, standard: 1, sandbox: 0 }[t];
}

export function isValidPartnerTier(t: string): t is Exclude<Tier, "operator"> {
  return t === "sandbox" || t === "standard" || t === "business" || t === "institutional";
}

// ---------- product catalog ----------

export interface Product {
  id: string;
  name: string;
  segment: "institutions" | "smes" | "individuals" | "non-participants" | "operators";
  /** what the customer calls */
  endpoint: string;
  /** minimum tier required (null = no key needed at all) */
  minTier: Tier | null;
  availability: "live" | "roadmap";
  description: string;
  /** how the platform earns — text form, pricing detail lives in TIERS */
  monetization: string;
}

export const PRODUCTS: Product[] = [
  {
    id: "x402.pay",
    name: "x402 Pay-Per-Request",
    segment: "non-participants",
    endpoint: "GET /v1/data/paid on the facilitator (X-PAYMENT header)",
    minTier: null,
    availability: "live",
    description:
      "Machine payments over HTTP 402 for anyone — no account, no key, no signup. " +
      "The payer signs an EIP-712 Payment in USDC; the facilitator verifies on-chain and settles with a receipt.",
    monetization: "Per-request price set by the resource owner (default 0.50 USDC); facilitator keeps the spread between gas and price.",
  },
  {
    id: "rails.accounts",
    name: "Accounts & KYC",
    segment: "individuals",
    endpoint: "POST /v1/accounts, POST /v1/accounts/:id/kyc",
    minTier: "sandbox",
    availability: "live",
    description:
      "Durable USDC accounts with tiered KYC (individual / institutional). Required before transfers and on-ramp.",
    monetization: "Free; enables every paid flow below.",
  },
  {
    id: "rails.onramp",
    name: "Fiat On-Ramp (M-Pesa · Paystack · Stripe)",
    segment: "individuals",
    endpoint: "POST /v1/onramp/{mpesa,paystack,stripe}",
    minTier: "sandbox",
    availability: "live",
    description:
      "Local-currency in, USDC out, on Arc Mainnet. Live FX (fail-closed), exactly-once crediting, per-tier daily caps.",
    monetization: "Tiered FX spread on volume: 75 bps sandbox / 50 standard / 35 business / 25 institutional (proposal).",
  },
  {
    id: "rails.transfers",
    name: "Instant USDC Transfers",
    segment: "smes",
    endpoint: "POST /v1/transfers (Idempotency-Key)",
    minTier: "standard",
    availability: "live",
    description:
      "Ledger transfers with idempotency and atomic reversal; optional on-chain settlement leg with receipt confirmation.",
    monetization: "Free within rails; on-chain legs cost gas (USDC) from the settlement wallet.",
  },
  {
    id: "rails.fx",
    name: "Live FX Quotes",
    segment: "smes",
    endpoint: "GET /v1/onramp/quote?fiat=KES&amount=…",
    minTier: "sandbox",
    availability: "live",
    description: "Real-time quotes from a live provider, 30 s cache, 503 when unreachable — never a stale or fabricated rate.",
    monetization: "Quotes are free; the spread is realized when an on-ramp order settles.",
  },
  {
    id: "rails.audit",
    name: "Audit Trail & Proof-of-Reserve",
    segment: "institutions",
    endpoint: "GET /v1/audit/head, GET /v1/audit, tools/audit_verify.py",
    minTier: "business",
    availability: "live",
    description:
      "Hash-chained ledger head for integration into a partner's own compliance stack; offline verifier re-computes every link.",
    monetization: "Included for business+; a paid attestable export is a roadmap item.",
  },
  {
    id: "rails.sdk",
    name: "Python SDK & x402 Payer",
    segment: "smes",
    endpoint: "pip install arcusdc",
    minTier: "sandbox",
    availability: "live",
    description:
      "Typed client with retries and idempotency, plus pure-stdlib x402 payment signing (cross-verified against the facilitator).",
    monetization: "Free with any tier; x402 payer works without any tier.",
  },
  {
    id: "exchange.fix",
    name: "FIX Gateway (Matching Engine)",
    segment: "institutions",
    endpoint: "exchange/matching-engine (C++ order book)",
    minTier: "institutional",
    availability: "roadmap",
    description:
      "Price-time-priority order book today; FIX 4.4 adapter and drop-copy for NSE-class workflows is a roadmap item — not yet available.",
    monetization: "Proposal: per-partner connection fee + volume basis points, to be negotiated.",
  },
];

export function productsForTier(t: Tier | null): Product[] {
  if (t === null) return PRODUCTS.filter((p) => p.minTier === null);
  return PRODUCTS.filter((p) => p.minTier === null || tierRank(t) >= tierRank(p.minTier));
}

/** Public catalog view (no secrets): everything live, with the tier gate visible. */
export function publicCatalog(): Array<Product & { minTierLabel: string }> {
  return PRODUCTS.map((p) => ({
    ...p,
    minTierLabel: p.minTier === null ? "no key — pay per request" : `${p.minTier}+`,
  }));
}

export function spreadForTier(t: Tier, amountUsdc: number, rate: number): { grossUsdc: number; spreadUsdc: number; netUsdc: number } {
  const gross = (amountUsdc / rate) * 1e6; // micro
  const spreadMicro = Math.round(gross * (TIERS[t].spreadBps / 10_000));
  return {
    grossUsdc: gross / 1e6,
    spreadUsdc: spreadMicro / 1e6,
    netUsdc: (gross - spreadMicro) / 1e6,
  };
}

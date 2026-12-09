import { useEffect, useState } from "react";
import { api, configured, fmtUsdc, type Quote } from "../lib/api";

const FIATS = ["KES", "NGN", "EUR", "USD"] as const;

export default function Onramp(): JSX.Element {
  const [fiat, setFiat] = useState<string>("KES");
  const [amount, setAmount] = useState<string>("10000");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);

  useEffect(() => {
    let alive = true; // leak discipline: ignore responses after unmount
    const n = Number(amount);
    if (!configured()) {
      setError("VITE_API_BASE is not set — rebuild the UI against rails (see ui/README.md).");
      return () => undefined;
    }
    if (!Number.isFinite(n) || n <= 0) {
      setQuote(null);
      setError("");
      return () => undefined;
    }
    setLoading(true);
    api.onrampQuote(fiat, n)
      .then((q) => { if (alive) { setQuote(q); setError(""); } })
      .catch((e: unknown) => { if (alive) { setQuote(null); setError(e instanceof Error ? e.message : "quote failed"); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [fiat, amount]);

  return (
    <>
      <h1>
        On-ramp <span className="gold">fiat → USDC</span>
      </h1>
      <p className="lede">
        Quotes come live from the rails FX service (exchangerate-api, cached 30 s,
        <strong> fail-closed</strong>: if the provider is unreachable the panel shows an
        error — never a stale or made-up rate). Settlement runs through M-Pesa Daraja,
        Paystack, or Stripe depending on the adapters the operator enabled.
      </p>
      <div className="panel">
        <div className="row">
          <div className="field">
            <label htmlFor="fiat">currency</label>
            <select id="fiat" value={fiat} onChange={(e) => setFiat(e.target.value)}>
              {FIATS.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="amt">amount</label>
            <input id="amt" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
          </div>
        </div>

        {loading && <p>fetching live quote…</p>}
        {error && <p className="error"><b>quote unavailable:</b> {error}</p>}
        {quote && (
          <div className="result">
            <div><b>rate</b> 1 USD = {quote.rate} {quote.fiat}</div>
            <div><b>you receive</b> {fmtUsdc(quote.usdc)} USDC <small>({quote.usdc_micro} micro)</small></div>
            <div><b>provider</b> {quote.provider} · fetched {new Date(quote.fetched_at).toLocaleTimeString()}</div>
          </div>
        )}
      </div>
    </>
  );
}

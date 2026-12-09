import { useEffect, useState } from "react";
import { api, fmtUsdc, type Quote } from "../lib/api";

const FIATS = ["KES", "NGN", "EUR", "USD"] as const;

export default function Onramp(): JSX.Element {
  const [fiat, setFiat] = useState<string>("KES");
  const [amount, setAmount] = useState<string>("10000");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [status, setStatus] = useState<string>("");

  useEffect(() => {
    let alive = true;
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setQuote(null);
      return () => undefined;
    }
    api.onrampQuote(fiat, n).then((q) => {
      if (alive) setQuote(q);
    });
    return () => {
      alive = false;
    };
  }, [fiat, amount]);

  function acquire(): void {
    if (!quote) return;
    setStatus(`Credited ${fmtUsdc(quote.usdc)} USDC to the operator account (demo). On mainnet this is rails POST /v1/accounts/:id/credit after the acquisition provider delivers.`);
  }

  return (
    <>
      <h1>
        USDC on-ramp <span className="gold">acquisition channel</span>
      </h1>
      <p className="lede">
        Quote fiat into USDC (1% acquisition fee), then credit an account on the rails.
        The same endpoint serves the SDK and the console.
      </p>
      <div className="panel">
        <div className="row">
          <div className="field">
            <label htmlFor="fiat">fiat</label>
            <select id="fiat" value={fiat} onChange={(e) => setFiat(e.target.value)}>
              {FIATS.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="amt">amount</label>
            <input
              id="amt"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <button type="button" className="btn" onClick={acquire} disabled={!quote}>
            Acquire USDC
          </button>
        </div>
        {quote && (
          <div className="result">
            <div className="big">{fmtUsdc(quote.usdc)} USDC</div>
            <div className="unit">
              {fmtUsdc(quote.amount)} {quote.fiat} @ {quote.rate} · fee {(quote.fee_pct * 100).toFixed(0)}%
            </div>
          </div>
        )}
        {status && <p className="fine">{status}</p>}
        <p className="fine">
          Endpoint: <code>GET /v1/onramp/quote?fiat=KES&amp;amount=10000</code> — see
          docs/BANKING-RAILS.md.
        </p>
      </div>
    </>
  );
}

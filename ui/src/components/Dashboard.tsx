import { useEffect, useState } from "react";
import { api, ApiError, ApiNotConfiguredError, configured, fmtUsdc, microToUsdc, type Account, type Health } from "../lib/api";
import { CHAIN } from "../theme";

export default function Dashboard(): JSX.Element {
  const [health, setHealth] = useState<Health | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string>("");

  useEffect(() => {
    let alive = true; // leak discipline: ignore responses after unmount
    if (!configured()) {
      setError("VITE_API_BASE is not set. Rebuild with the rails URL — the console never fabricates data.");
      return () => undefined;
    }
    api.health().then((h) => alive && setHealth(h)).catch((e: unknown) => alive && setError(msg(e)));
    api.listAccounts().then((a) => alive && setAccounts(a)).catch((e: unknown) => alive && setError(msg(e)));
    return () => { alive = false; };
  }, []);

  const total = accounts?.reduce((s, a) => s + microToUsdc(a.balance_micro), 0) ?? null;

  return (
    <>
      <h1>
        Operator console <span className="gold">on Arc {CHAIN.id}</span>
      </h1>
      <p className="lede">
        USDC rails on Arc Mainnet: durable accounts, KYC-gated transfers, live-FX on-ramp,
        x402 machine payments, and a hash-chained audit ledger. Every number below comes
        from the running rails service — nothing is simulated.
      </p>

      {error && (
        <div className="panel error">
          <b>Not connected.</b> {error}
        </div>
      )}

      {health && (
        <div className="grid">
          <div className="stat">
            <b>service</b>
            <span>{health.service} · {health.chain}</span>
            <small>audit seq {health.audit_seq}</small>
          </div>
          <div className="stat">
            <b>settlement</b>
            <span>{health.settlement_ready ? "on-chain ready" : "ledger-only (no key)"}</span>
            <small>RAILS_SETTLEMENT_KEY {health.settlement_ready ? "loaded" : "absent"}</small>
          </div>
          <div className="stat">
            <b>accounts</b>
            <span>{accounts === null ? "…" : accounts.length}</span>
            <small>{accounts === null ? "loading" : `${fmtUsdc(total ?? 0)} USDC total`}</small>
          </div>
          <div className="stat">
            <b>on-ramp adapters</b>
            <span>
              {health.adapters.mpesa ? "M-Pesa " : ""}
              {health.adapters.paystack ? "Paystack " : ""}
              {health.adapters.stripe ? "Stripe" : ""}
              {!health.adapters.mpesa && !health.adapters.paystack && !health.adapters.stripe ? "none configured" : ""}
            </span>
            <small>enabled by env blocks</small>
          </div>
        </div>
      )}

      {accounts !== null && accounts.length > 0 && (
        <div className="panel">
          <h3>Accounts</h3>
          <table className="tbl">
            <thead>
              <tr><th>id</th><th>label</th><th>kyc</th><th>balance (USDC)</th></tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td><code>{a.id}</code></td>
                  <td>{a.label}</td>
                  <td>{a.kyc_tier === 0 ? "none" : a.kyc_tier === 1 ? "individual" : "institutional"}</td>
                  <td>{fmtUsdc(microToUsdc(a.balance_micro))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function msg(e: unknown): string {
  if (e instanceof ApiNotConfiguredError) return e.message;
  if (e instanceof ApiError) return e.message;
  return e instanceof Error ? e.message : "unknown error";
}

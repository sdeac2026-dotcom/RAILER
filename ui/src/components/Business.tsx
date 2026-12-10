import { useEffect, useState } from "react";
import {
  api,
  ApiError,
  ApiNotConfiguredError,
  configured,
  type Catalog,
  type Me,
  type ProductRow,
  type SignupResponse,
} from "../lib/api";

/** Business tab: what we sell, who it's for, and self-service entry.
 *  All data comes from the live rails catalog — no hardcoded tiers. */

type Phase = { k: "idle" } | { k: "error"; msg: string } | { k: "ok"; catalog: Catalog };

export default function Business(): JSX.Element {
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [me, setMe] = useState<Me | null>(null);
  const [org, setOrg] = useState("");
  const [contact, setContact] = useState("");
  const [country, setCountry] = useState("KE");
  const [signup, setSignup] = useState<SignupResponse | null>(null);
  const [signing, setSigning] = useState(false);
  const [signupError, setSignupError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true; // leak discipline: ignore responses after unmount
    if (!configured()) {
      setPhase({ k: "error", msg: "VITE_API_BASE is not set — rebuild the console against rails (see ui/README.md)." });
      return () => undefined;
    }
    api.catalog()
      .then((c) => alive && setPhase({ k: "ok", catalog: c }))
      .catch((e: unknown) => alive && setPhase({ k: "error", msg: msg(e) }));
    api.me()
      .then((m) => alive && setMe(m))
      .catch(() => alive && setMe(null)); // /v1/me needs a valid key; absence is shown, not faked
    return () => { alive = false; };
  }, []);

  async function doSignup(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!org || !contact) return;
    setSigning(true);
    setSignupError("");
    setCopied(false);
    try {
      const res = await api.signup(org, contact, country);
      setSignup(res);
      // reflect new identity immediately
      try { setMe(await api.me()); } catch { /* key box not refreshed yet; fine */ }
    } catch (err) {
      setSignupError(msg(err));
    } finally {
      setSigning(false);
    }
  }

  function copyKey(): void {
    if (signup) {
      void navigator.clipboard?.writeText(signup.api_key).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2500); // clear the timer state
      });
    }
  }

  return (
    <>
      <h1>
        Business <span className="gold">join the rails</span>
      </h1>
      <p className="lede">
        RAILER sells access to USDC capital flow on Arc Mainnet — no bank charter required.
        Institutions integrate our APIs; small enterprises and individual traders self-serve below.
        Anyone else can still pay per request with x402, no account at all.
      </p>

      {phase.k === "error" && <div className="panel error"><b>Catalog unavailable.</b> {phase.msg}</div>}

      {phase.k === "ok" && (
        <>
          <h3>Tiers</h3>
          <div className="grid tiers">
            {phase.catalog.tiers.map((t) => {
              const isMine = me?.tier === t.tier;
              return (
                <div className={isMine ? "stat mine" : "stat"} key={t.tier}>
                  <b>{t.tier}{isMine ? " · you" : ""}</b>
                  <span>{t.rpm} req/min</span>
                  <span>${t.daily_onramp_usdc.toLocaleString()}/day on-ramp</span>
                  <span>{t.spread_bps} bps FX spread</span>
                  <small>{t.settlement ? "settlement included" : "ledger-only"}</small>
                </div>
              );
            })}
          </div>

          <div className="panel">
            <h3>Product catalog</h3>
            <p className="fine">
              Everything live today, priced per tier. <strong>Proposals</strong> pending commercial approval are marked roadmap.
            </p>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>product</th><th>for</th><th>entry</th><th>call</th><th>status</th><th>how we earn</th>
                  </tr>
                </thead>
                <tbody>
                  {phase.catalog.products.map((p: ProductRow) => (
                    <tr key={p.id}>
                      <td><b>{p.name}</b></td>
                      <td>{segmentLabel(p.segment)}</td>
                      <td>{p.minTierLabel}</td>
                      <td><code>{p.endpoint.length > 46 ? p.endpoint.slice(0, 46) + "…" : p.endpoint}</code></td>
                      <td>{p.availability === "live" ? "live" : "roadmap"}</td>
                      <td>{p.monetization}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <div className="panel">
        <h3>Get your API key — 2 minutes, no paperwork</h3>
        <p className="fine">
          Every partner starts at sandbox (500 USDC/day on-ramp, 75 bps). Higher tiers are granted by
          the operator after KYC. The key is shown once — the server stores only its SHA-256 hash.
        </p>
        <form className="row" onSubmit={(e) => void doSignup(e)}>
          <div className="field">
            <label htmlFor="org">organization</label>
            <input id="org" value={org} onChange={(e) => setOrg(e.target.value)} placeholder="e.g. Kariobangi Traders SACCO" required />
          </div>
          <div className="field">
            <label htmlFor="contact">email</label>
            <input id="contact" type="email" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="ops@you.example" required />
          </div>
          <div className="field">
            <label htmlFor="country">country</label>
            <input id="country" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="KE" />
          </div>
          <button type="submit" className="btn" disabled={signing}>
            {signing ? "creating…" : "Create partner key"}
          </button>
        </form>
        {signupError && <p className="error"><b>signup failed:</b> {signupError}</p>}

        {signup && (
          <div className="result keybox-result">
            <div><b>partner</b> {signup.partner.org} · {signup.partner.id} · tier {signup.partner.tier}</div>
            <div className="onetime">
              <b>API key (once)</b>
              <code>{signup.api_key}</code>
              <button type="button" onClick={copyKey}>{copied ? "copied ✓" : "copy"}</button>
            </div>
            <p className="fine">{signup.warning}</p>
            <ol className="steps mini">
              {signup.next_steps.map((s, i) => <li key={i}><span>{s}</span></li>)}
            </ol>
          </div>
        )}

        {me && me.tier !== "operator" && (
          <div className="result">
            <div><b>your access</b> {me.tier} · {me.limits?.rpm} req/min · {me.limits?.spread_bps} bps · ${me.limits?.daily_onramp_usdc.toLocaleString()}/day</div>
            <div><b>usage today</b> ${(Number(me.usage_today?.onramp_micro ?? "0") / 1e6).toFixed(2)} on-ramp · {me.usage_today?.requests ?? 0} requests</div>
          </div>
        )}
        {me && me.tier === "operator" && (
          <div className="result"><div><b>operator key</b> active — unlimited; partner upgrades via POST /v1/partners/:id/tier</div></div>
        )}
      </div>
    </>
  );
}

function segmentLabel(s: ProductRow["segment"]): string {
  return {
    institutions: "institutions",
    smes: "SMEs",
    individuals: "individuals",
    "non-participants": "non-participants",
    operators: "operators",
  }[s];
}

function msg(e: unknown): string {
  if (e instanceof ApiNotConfiguredError) return e.message;
  if (e instanceof ApiError) return e.message;
  return e instanceof Error ? e.message : "unknown error";
}

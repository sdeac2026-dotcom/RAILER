import { useState } from "react";
import { PALETTE } from "./theme";
import { apiKey, setApiKey } from "./lib/api";
import Business from "./components/Business";
import Dashboard from "./components/Dashboard";
import Onramp from "./components/Onramp";
import Staking from "./components/Staking";
import Games from "./components/Games";
import X402Panel from "./components/X402Panel";

type Tab = "dashboard" | "business" | "onramp" | "staking" | "games" | "x402";

const TABS: { id: Tab; label: string }[] = [
  { id: "dashboard", label: "Dashboard" },
  { id: "business", label: "Business" },
  { id: "onramp", label: "On-ramp" },
  { id: "staking", label: "Staking" },
  { id: "games", label: "Games" },
  { id: "x402", label: "x402" },
];

export default function App(): JSX.Element {
  const [tab, setTab] = useState<Tab>("dashboard");
  const [key, setKey] = useState<string>(apiKey());

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="mark" aria-hidden="true" />
          <span>RAILER<small>Arc USDC Rails · chain 5042</small></span>
        </div>
        <nav className="tabs">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={tab === t.id ? "tab active" : "tab"}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="keybox">
          <label htmlFor="apikey">API key</label>
          <input
            id="apikey"
            type="password"
            value={key}
            placeholder="rails bearer key"
            onChange={(e) => { setKey(e.target.value); setApiKey(e.target.value); }}
          />
        </div>
      </header>

      {tab === "dashboard" && <Dashboard />}
      {tab === "business" && <Business />}
      {tab === "onramp" && <Onramp />}
      {tab === "staking" && <Staking />}
      {tab === "games" && <Games />}
      {tab === "x402" && <X402Panel />}

      <footer className="foot">
        <p>
          RAILER — USDC rails on Arc Mainnet. All values come from the configured rails
          service (<code>VITE_API_BASE</code>); unset means the panels say so — never fake data.
          Contracts: <code>contracts/</code> · rails: <code>api/rails</code> · facilitator:{" "}
          <code>api/facilitator</code>.
        </p>
        <div className="dots" aria-label="theme palette">
          <i style={{ background: PALETTE.yellow }} title="yellow" />
          <i style={{ background: PALETTE.gold }} title="gold" />
          <i style={{ background: PALETTE.white }} title="white" />
          <i style={{ background: PALETTE.black, border: "1px solid #D4AF37" }} title="black" />
          <i style={{ background: PALETTE.deepBlue }} title="deep blue" />
        </div>
      </footer>
    </div>
  );
}

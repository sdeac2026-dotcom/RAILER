import { useEffect, useState } from "react";
import { api, fmtUsdc, type AuditHead } from "../lib/api";
import { CHAIN, DEMO } from "../theme";

export default function Dashboard(): JSX.Element {
  const [head, setHead] = useState<AuditHead | null>(null);

  useEffect(() => {
    let alive = true; // leak discipline: ignore a response after unmount
    api.auditHead().then((h) => {
      if (alive) setHead(h);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <h1>
        Operator console <span className="gold">on Arc {CHAIN.id}</span>
      </h1>
      <p className="lede">
        USDC rails on Arc Mainnet: settlement, staking yield, x402 machine payments,
        and games funded by the public prize pool — for exchanges, fintechs and
        everyday users across Africa and Europe.
      </p>
      <div className="grid">
        <div className="stat">
          <b>{fmtUsdc(DEMO.poolUsdc)}</b>
          <span>USDC in the public prize pool</span>
        </div>
        <div className="stat">
          <b>{fmtUsdc(DEMO.stakedUsdc)}</b>
          <span>USDC staked in the vault</span>
        </div>
        <div className="stat">
          <b>{CHAIN.feePerTransferUsdc}</b>
          <span>USDC gas per plain transfer</span>
        </div>
        <div className="stat">
          <b>&lt;1 s</b>
          <span>deterministic finality</span>
        </div>
      </div>
      <div className="panel">
        <h3>Audit chain</h3>
        <p className="fine">
          seq {head ? head.seq : "…"} · total events {head ? head.total_events : "…"} ·
          head <code>{head ? `${head.head.slice(0, 24)}…` : "…"}</code>
        </p>
        <p className="fine">
          Every rails mutation appends sha256(prev ‖ seq ‖ kind ‖ payload); history is
          capped at 10,000 entries. On-chain events export via{" "}
          <code>tools/audit_export.py</code>.
        </p>
      </div>
    </>
  );
}

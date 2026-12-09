import { useState } from "react";
import { fmtUsdc } from "../lib/api";
import { DEMO } from "../theme";

export default function Staking(): JSX.Element {
  const [deposit, setDeposit] = useState<string>("1000");

  const n = Number(deposit);
  const valid = Number.isFinite(n) && n > 0;
  const thirtyDay = valid ? n * (1 + (DEMO.aprPct / 100) * (30 / 365)) : 0;
  const year = valid ? n * (1 + DEMO.aprPct / 100) : 0;

  return (
    <>
      <h1>
        Staking yield <span className="gold">on the vault</span>
      </h1>
      <p className="lede">
        Deposit USDC into <code>StakingVault.sol</code>; protocol revenue is registered
        by the yield distributor and raises the share price — deposits after a yield
        event receive proportionally fewer shares.
      </p>
      <div className="panel">
        <div className="row">
          <div className="field">
            <label htmlFor="dep">deposit (USDC)</label>
            <input
              id="dep"
              inputMode="decimal"
              value={deposit}
              onChange={(e) => setDeposit(e.target.value)}
            />
          </div>
        </div>
        {valid && (
          <div className="result">
            <div className="big">{fmtUsdc(thirtyDay)} USDC</div>
            <div className="unit">
              projected value after 30 days at {DEMO.aprPct}% APR (demo) ·{" "}
              {fmtUsdc(year)} USDC after one year
            </div>
          </div>
        )}
        <p className="fine">
          Vault math: shares issued = amount × totalShares ÷ totalStaked; withdrawals pay
          shares × totalStaked ÷ totalShares. Gas on Arc is paid in USDC — about{" "}
          {0.0005} USDC per interaction.
        </p>
        <p className="fine">
          Vault contract: <code>contracts/src/StakingVault.sol</code> — unit tests in{" "}
          <code>contracts/test/StakingVault.t.sol</code> cover the share-price rise.
        </p>
      </div>
    </>
  );
}

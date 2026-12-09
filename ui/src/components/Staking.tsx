import { useState } from "react";
import { fmtUsdc } from "../lib/api";

/** Share-price math exactly mirroring StakingVault.sol:
 *  issued = amount * totalShares / totalStaked; price = totalStaked/totalShares.
 *  The vault contract is the source of truth; this panel computes a preview. */
export default function Staking(): JSX.Element {
  const [deposit, setDeposit] = useState<string>("1000");
  const [currentStaked, setCurrentStaked] = useState<string>("1000000");
  const [currentShares, setCurrentShares] = useState<string>("1000000");
  const [yieldPct, setYieldPct] = useState<string>("4.2");

  const n = Number(deposit);
  const staked = Number(currentStaked);
  const shares = Number(currentShares);
  const y = Number(yieldPct);
  const valid = Number.isFinite(n) && n > 0 && staked > 0 && shares > 0 && Number.isFinite(y);
  const issued = valid ? (n * shares) / staked : 0;
  const price = valid ? staked / shares : 1;
  const year = valid ? n * (1 + y / 100) : 0;

  return (
    <>
      <h1>
        Staking yield <span className="gold">on the vault</span>
      </h1>
      <p className="lede">
        Deposit USDC into <code>StakingVault.sol</code>. Protocol revenue is registered by
        the yield distributor and raises the share price — later depositors receive
        proportionally fewer shares, exactly as computed here. Withdrawals burn shares at
        the prevailing price.
      </p>
      <div className="panel">
        <div className="row">
          <div className="field">
            <label htmlFor="dep">your deposit (USDC)</label>
            <input id="dep" value={deposit} onChange={(e) => setDeposit(e.target.value)} inputMode="decimal" />
          </div>
          <div className="field">
            <label htmlFor="stk">vault totalStaked</label>
            <input id="stk" value={currentStaked} onChange={(e) => setCurrentStaked(e.target.value)} inputMode="decimal" />
          </div>
          <div className="field">
            <label htmlFor="sh">vault totalShares</label>
            <input id="sh" value={currentShares} onChange={(e) => setCurrentShares(e.target.value)} inputMode="decimal" />
          </div>
          <div className="field">
            <label htmlFor="y">projected APR %</label>
            <input id="y" value={yieldPct} onChange={(e) => setYieldPct(e.target.value)} inputMode="decimal" />
          </div>
        </div>
        {valid && (
          <div className="result">
            <div><b>shares issued</b> {issued.toFixed(2)} (price {price.toFixed(4)} USDC/share)</div>
            <div><b>value after 1 year at {y}%</b> {fmtUsdc(year)} USDC</div>
            <div><b>contract</b> StakingVault.deposit({Math.round(n * 1e6)}) → emit Deposited</div>
          </div>
        )}
      </div>
    </>
  );
}

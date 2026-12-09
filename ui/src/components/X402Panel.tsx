import { useEffect, useRef, useState } from "react";
import { configured } from "../lib/api";

const STEPS = [
  { title: "402", text: "server returns Payment Required + requirements" },
  { title: "sign", text: "client signs the Payment (EIP-712, USDC)" },
  { title: "settle", text: "facilitator verifies and moves USDC on-chain" },
  { title: "200", text: "resource delivered, receipt on-chain" },
];

/** The stepper animation is a visualization; the "run" button performs a REAL
 *  unpaid GET against the configured facilitator to fetch its live 402
 *  requirements (VITE_X402_URL), or explains exactly what's missing. */
export default function X402Panel(): JSX.Element {
  const [active, setActive] = useState<number>(0);
  const [lines, setLines] = useState<string[]>(["> idle — press run to probe the facilitator"]);
  const [running, setRunning] = useState<boolean>(false);
  const cancelled = useRef<boolean>(false);

  const X402_URL = (import.meta.env.VITE_X402_URL as string | undefined) ?? "";

  useEffect(() => {
    const t = setInterval(() => setActive((a) => (a + 1) % STEPS.length), 1700);
    return () => clearInterval(t); // leak discipline: always clear timers
  }, []);

  useEffect(() => () => {
    cancelled.current = true;
  }, []);

  async function run(): Promise<void> {
    setRunning(true);
    cancelled.current = false;
    const out: string[] = [];
    const push = (s: string): void => {
      out.push(s);
      setLines([...out]);
    };
    push("GET /v1/data/paid  (no X-PAYMENT header)");
    if (!X402_URL) {
      push("VITE_X402_URL is not set — the UI cannot reach a facilitator.");
      push("Build with VITE_X402_URL=https://your-facilitator:8080 to probe live.");
      setRunning(false);
      return;
    }
    try {
      const res = await fetch(`${X402_URL}/v1/data/paid`, { signal: AbortSignal.timeout(4000) });
      if (res.status === 402) {
        const reqs = res.headers.get("X-PAYMENT-Requirements") ?? "";
        push(`402 Payment Required — live requirements:`);
        push(reqs.slice(0, 200) || "(header absent)");
        push("A payer signs the Payment (EIP-712) and re-sends with X-PAYMENT.");
        push(`Use the SDK: ArcUSDCClient.pay_x402(private_key, pay_to) → X-PAYMENT header`);
      } else {
        push(`unexpected status ${res.status} — expected 402`);
      }
    } catch (e) {
      push(`facilitator unreachable: ${e instanceof Error ? e.message : "unknown"}`);
    }
    setRunning(false);
  }

  return (
    <>
      <h1>
        x402 <span className="gold">pay per request</span>
      </h1>
      <p className="lede">
        The open standard that turns HTTP 402 into machine payments. RAILER implements it
        end-to-end on Arc: strict-config facilitator, EIP-712 verification via
        ecrecover, nonce replay protection, and receipt-confirmed settlement
        (<code>api/facilitator</code>). {!configured() && <strong>VITE_API_BASE unset — rails panels disabled.</strong>}
      </p>
      <ol className="steps">
        {STEPS.map((s, i) => (
          <li key={s.title} className={i === active ? "step active" : "step"}>
            <b>{s.title}</b>
            <span>{s.text}</span>
          </li>
        ))}
      </ol>
      <div className="panel">
        <h3>Live facilitator probe</h3>
        <pre className="log">{lines.join("\n")}</pre>
        <button type="button" className="btn" onClick={() => void run()} disabled={running}>
          Probe /v1/data/paid
        </button>
        <p className="fine">
          Settlement is an ERC-20 transferFrom confirmed by receipt — the payer key never
          leaves the client. Full profile in docs/X402.md.
        </p>
      </div>
    </>
  );
}

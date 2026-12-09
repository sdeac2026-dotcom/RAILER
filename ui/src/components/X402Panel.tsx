import { useEffect, useRef, useState } from "react";

const STEPS = [
  { title: "402", text: "server returns Payment Required + requirements" },
  { title: "sign", text: "client signs the Payment (EIP-712, USDC)" },
  { title: "settle", text: "facilitator verifies and moves USDC onchain" },
  { title: "200", text: "resource delivered, receipt on-chain" },
];

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

export default function X402Panel(): JSX.Element {
  const [active, setActive] = useState<number>(0);
  const [lines, setLines] = useState<string[]>(["> waiting for operator…"]);
  const [running, setRunning] = useState<boolean>(false);
  const cancelled = useRef<boolean>(false);

  useEffect(() => {
    const t = setInterval(() => setActive((a) => (a + 1) % STEPS.length), 1700);
    return () => clearInterval(t); // leak discipline: always clear timers
  }, []);

  useEffect(() => () => {
    cancelled.current = true; // stop the demo chain on unmount
  }, []);

  async function pay(): Promise<void> {
    setRunning(true);
    cancelled.current = false;
    const out: string[] = [];
    const push = (s: string): void => {
      out.push(s);
      setLines([...out]);
    };
    push("GET /v1/data/paid");
    await sleep(420);
    if (cancelled.current) return;
    push("402 Payment Required — X-PAYMENT-Requirements attached");
    await sleep(480);
    push("client signs Payment (EIP-712): 0.50 USDC, chain 5042");
    await sleep(520);
    push("facilitator: signature verified · allowance ok");
    await sleep(460);
    push("settled onchain: transferFrom(payer, payTo, 500000)");
    await sleep(320);
    push("200 OK — resource delivered");
    setRunning(false);
  }

  return (
    <>
      <h1>
        x402 <span className="gold">pay per request</span>
      </h1>
      <p className="lede">
        The open standard that turns HTTP 402 into machine payments. RAILER implements
        it end-to-end on Arc: <code>api/facilitator</code>.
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
        <h3>Paid request demo</h3>
        <pre className="log">{lines.join("\n")}</pre>
        <button type="button" className="btn" onClick={() => void pay()} disabled={running}>
          Pay 0.50 USDC for /v1/data/paid
        </button>
        <p className="fine">
          Full profile (typed data, headers, facilitator duties) in docs/X402.md. On Arc,
          settlement is an ERC-20 transferFrom — the client never exposes a key.
        </p>
      </div>
    </>
  );
}

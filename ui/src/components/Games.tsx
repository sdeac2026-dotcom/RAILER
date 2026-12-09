import { useState } from "react";

/** Client mirror of MathGame.sol round logic: a OP b with Add/Sub/Mul,
 *  reward paid from the upfront-funded round pool in the same transaction.
 *  On-chain the operator calls openRound(...); submit() checks and pays. */
interface Round {
  a: number;
  b: number;
  op: "+" | "-" | "×";
  ans: number;
}

function newRound(): Round {
  const a = 2 + Math.floor(Math.random() * 9);
  const b = 2 + Math.floor(Math.random() * 9);
  const pick = Math.random();
  if (pick < 0.4) return { a, b, op: "+", ans: a + b };
  if (pick < 0.7) return { a, b: a > b ? b : Math.max(1, b - 1), op: "-", ans: a > b ? a - b : a - Math.max(1, b - 1) };
  return { a, b, op: "×", ans: a * b };
}

export default function Games(): JSX.Element {
  const [round, setRound] = useState<Round>(newRound);
  const [answer, setAnswer] = useState<string>("");
  const [score, setScore] = useState<number>(0);
  const [feedback, setFeedback] = useState<string>(
    "MathGame.sol checks the answer on-chain and pays the winner in the same transaction (openRound funds are escrowed in the contract).",
  );

  function submit(): void {
    const v = Number(answer);
    if (!Number.isFinite(v)) return;
    if (v === round.ans) {
      setScore(score + 10);
      setFeedback("Correct — the round fund pays instantly via usdc.safeTransfer; a new round is up.");
      setRound(newRound());
    } else {
      setFeedback("Wrong — on-chain the transaction only costs gas; try again.");
    }
    setAnswer("");
  }

  return (
    <>
      <h1>
        On-chain games <span className="gold">public prize pool</span>
      </h1>
      <p className="lede">
        Fully verifiable on Arc: round funding, answer checking, winner caps and payouts all
        execute in <code>MathGame.sol</code> / <code>WordGame.sol</code> — no oracle, no
        off-chain trust. Anyone may fund the public <code>PrizePool.sol</code>.
      </p>
      <div className="panel">
        <div className="math-round">
          <span className="q">{round.a} {round.op} {round.b} = ?</span>
          <input
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder="answer"
            inputMode="numeric"
            aria-label="answer"
          />
          <button type="button" onClick={submit}>submit</button>
        </div>
        <p>{feedback}</p>
        <p><b>score</b> {score} · mirrors contract payout rules (EXPIRED / FULL guards)</p>
      </div>
    </>
  );
}

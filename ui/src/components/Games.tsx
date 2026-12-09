import { useState } from "react";

interface Round {
  q: string;
  ans: number;
}

function newRound(): Round {
  const a = 2 + Math.floor(Math.random() * 9);
  const b = 2 + Math.floor(Math.random() * 9);
  return Math.random() < 0.5
    ? { q: `${a} + ${b} = ?`, ans: a + b }
    : { q: `${a} × ${b} = ?`, ans: a * b };
}

export default function Games(): JSX.Element {
  const [round, setRound] = useState<Round>(newRound);
  const [answer, setAnswer] = useState<string>("");
  const [score, setScore] = useState<number>(0);
  const [feedback, setFeedback] = useState<string>(
    "MathGame.sol checks the answer on-chain and pays the winner in the same transaction.",
  );

  function submit(): void {
    const v = Number(answer);
    if (!Number.isFinite(v)) return;
    if (v === round.ans) {
      setScore(score + 10);
      setFeedback("Correct — on Arc the round fund pays instantly; a new round is up.");
      setRound(newRound());
    } else {
      setFeedback("Not this time — a wrong answer on-chain only costs gas, never the reward.");
    }
    setAnswer("");
  }

  return (
    <>
      <h1>
        On-chain games <span className="gold">public prize pool</span>
      </h1>
      <p className="lede">
        Sponsors fund rounds; players earn from the pool. Math rounds verify in-contract;
        word rounds verify dictionary membership with a Merkle proof plus letter fitting.
      </p>
      <div className="panel">
        <h3>
          Math round <span className="chip">score {score}</span>
        </h3>
        <div className="expr">{round.q}</div>
        <div className="row">
          <input
            inputMode="numeric"
            placeholder="answer"
            aria-label="answer"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
          <button type="button" className="btn" onClick={submit}>
            Submit
          </button>
        </div>
        <p className="fine">{feedback}</p>
        <p className="fine">
          Word game: <code>tools/wordlist_merkle.py root</code> publishes the dictionary
          root with the puzzle; <code>tools/wordlist_merkle.py proof arc</code> prints the
          proof a player submits. Rules in docs/GAMES.md.
        </p>
      </div>
    </>
  );
}

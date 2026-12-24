import { useId, useState } from 'react';
import type { Problem, ReasonQuestion, Term } from '@dojo/shared';
import { openReason, REASON_MAX, saveReason, type ReasonAnswer } from '../storage';

/**
 * 採点後に、構成の理由を自分の言葉で答える練習。点数には入れず、書いた答えはどこにも送らない。
 * 図を直している間は hidden で隠すだけにして、書きかけの答えや開いた回答例を残す
 */
export function Reasons({ problem, hidden }: { problem: Problem; hidden: boolean }) {
  return (
    <section className="reasons" hidden={hidden}>
      <h2>構成の理由を答える（{problem.reasons.length}問）</h2>
      <p className="muted small">
        面接で聞かれそうな「なぜ？」に答える練習です。飛ばしてもよく、点数には入りません。書いた答えは、このブラウザの中だけに残ります。
      </p>
      <div className="reason-list">
        {problem.reasons.map((q) => (
          <Reason key={q.id} problemId={problem.id} q={q} />
        ))}
      </div>
    </section>
  );
}

function Reason({ problemId, q }: { problemId: string; q: ReasonQuestion }) {
  const [{ text, compared }, setAnswer] = useState<ReasonAnswer>(() => openReason(problemId, q.id));
  const [shown, setShown] = useState(false);
  const id = useId();

  // 回答例を開いている間に書いたものは、見比べた答えとして残す。空にしても、前に見比べた答えは消さない
  const save = (next: string, open: boolean) => {
    const answer = { text: next, compared: open && next.trim() ? next : compared };
    setAnswer(answer);
    saveReason(problemId, q.id, answer);
  };
  const toggle = () => {
    setShown(!shown);
    if (!shown) save(text, true);
  };

  // 質問に出てくる用語は書く前から見せる。回答例だけの用語は、答えの手がかりになるので一緒に開く
  const inQuestion = (t: Term) => q.question.includes(t.name);
  const written = text.trim() !== '';
  return (
    <details className="reason">
      <summary>
        <h3>{q.question}</h3>
        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </summary>
      <div className="reason-body">
        <Terms terms={q.terms.filter(inQuestion)} />
        <label htmlFor={id}>あなたの答え</label>
        <textarea id={id} rows={4} maxLength={REASON_MAX} value={text} onChange={(e) => save(e.target.value, shown)} />
        <div className="actions">
          <button onClick={toggle} aria-expanded={shown}>
            {shown ? '回答例を閉じる' : written ? '回答例と見比べる' : '書かずに回答例を見る'}
          </button>
          {!written && compared && <button onClick={() => save(compared, shown)}>前回の答えを入れる</button>}
        </div>
        {shown && (
          <div className="reason-example">
            <h4>回答例（1つの例）</h4>
            <p>{q.answer}</p>
            <h4>どんな構成でも触れたいこと</h4>
            <ul>
              {q.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <Terms terms={q.terms.filter((t) => !inQuestion(t))} />
          </div>
        )}
      </div>
    </details>
  );
}

function Terms({ terms }: { terms: Term[] }) {
  if (terms.length === 0) return null;
  return (
    <dl className="terms">
      {terms.map((t) => (
        <div key={t.name}>
          <dt>{t.name}</dt>
          <dd>{t.note}</dd>
        </div>
      ))}
    </dl>
  );
}

import { useId, useState } from 'react';
import { REASON_MAX, type Problem, type ReasonQuestion, type ReasonReview, type Term } from '@dojo/shared';
import { remainingText, useReviewRequest, type ReviewQuota } from '../hooks';
import { openReason, saveReason, type ReasonAnswer } from '../storage';

/**
 * 採点後に、構成の理由を自分の言葉で答える練習。点数には入れない。
 * 書いた答えを送るのは、AIの講評を頼むボタンを押したときだけ。AIレビューが無ければ（quota が null）ボタンも説明も出さない。
 * 採点するまでは hidden で隠す。図を消してやり直すときも隠すだけにして、書きかけの答えや開いた回答例を残す。
 * owner は、だれの答えか（ログインしていなければ null）。別の人になったら、呼ぶ側（Practice）が作り直す
 */
export function Reasons({ problem, owner, hidden, quota }: { problem: Problem; owner: string | null; hidden: boolean; quota: ReviewQuota | null }) {
  return (
    <section className="reasons" hidden={hidden}>
      <h2>構成の理由を答える（{problem.reasons.length}問）</h2>
      <p className="muted small">
        面接で聞かれそうな「なぜ？」に答える練習です。飛ばしてもよく、点数には入りません。書いた答えは、このブラウザの中だけに残ります。
        {owner && 'ログアウトすると画面に出なくなり、次にログインするとまた出ます。'}
        {quota && (quota.email ? 'AIに送るのは、「AIに講評してもらう」を押したときだけです。' : 'ログインすると、答えの講評をAIから受け取れます。')}
      </p>
      <div className="reason-list">
        {problem.reasons.map((q) => (
          <Reason key={q.id} problemId={problem.id} owner={owner} q={q} quota={quota} />
        ))}
      </div>
    </section>
  );
}

function Reason({ problemId, owner, q, quota }: { problemId: string; owner: string | null; q: ReasonQuestion; quota: ReviewQuota | null }) {
  const [{ text, compared }, setAnswer] = useState<ReasonAnswer>(() => openReason(problemId, q.id, owner));
  const [shown, setShown] = useState(false);
  const id = useId();
  // 書いている途中でログインした。書いた答えはそのまま使い、その人の前の答えを呼び出せるようにする（claimReasons が先に移している）
  const [of, setOf] = useState(owner);
  if (of !== owner) {
    setOf(owner);
    const saved = openReason(problemId, q.id, owner);
    setAnswer(text.trim() ? { text, compared: saved.compared } : saved);
  }

  // 回答例を開いている間に書いたものは、見比べた答えとして残す。空にしても、前に見比べた答えは消さない
  const save = (next: string, open: boolean) => {
    const answer = { text: next, compared: open && next.trim() ? next : compared };
    setAnswer(answer);
    saveReason(problemId, q.id, answer, owner);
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
        {/* 別の人でログインし直したら、前の人の講評を残さない */}
        {quota?.email && <ReasonReviewPanel key={quota.email} quota={quota} problemId={problemId} questionId={q.id} answer={text.trim()} />}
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

function ReasonReviewPanel({ quota, problemId, questionId, answer }: { quota: ReviewQuota; problemId: string; questionId: string; answer: string }) {
  const { result, pending, error, request } = useReviewRequest<string, ReasonReview>(quota);
  return (
    <div className="reason-review">
      <p className="muted small">AIに送る答えには、個人情報や会社の秘密を書かないでください。{remainingText(quota.usage, '図の講評')}</p>
      <button onClick={() => request(answer, () => quota.api.reviewReason(problemId, questionId, answer))} disabled={pending || !answer}>
        {pending ? '答えを読んでいます（10〜20秒ほど）' : 'AIに講評してもらう'}
      </button>
      {error && <p className="error small" role="alert">{error}</p>}
      {result && <ReasonReviewBody review={result.review} stale={result.of !== answer} />}
    </div>
  );
}

/** 答えへの講評。図の講評と同じく、AIの文章は文字として表示するだけにする */
export function ReasonReviewBody({ review, stale }: { review: ReasonReview; stale: boolean }) {
  const list = (title: string, items: string[]) =>
    items.length > 0 && (
      <>
        <h4>{title}</h4>
        <ul>
          {items.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      </>
    );
  return (
    <div className="ai-review-body">
      {stale && <p className="muted small">この講評のあとに答えが変わっています</p>}
      <p>{review.summary}</p>
      {list('良い点', review.good)}
      {list('足りない点', review.missing)}
      {(review.tip || review.example) && <h4>面接で話すなら</h4>}
      {review.tip && <p>{review.tip}</p>}
      {review.example && <p>言い方の例:「{review.example}」</p>}
      <p className="muted small">AIの講評には誤りが含まれることがあります。点数には影響しません。</p>
    </div>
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

import { useEffect, useRef, useState } from 'react';
import type { Diagram, Review, ReviewUsage } from '@dojo/shared';
import { ApiError, type Api } from '../api';
import { useSession } from '../session';

/** 失敗の理由を画面の文言にする */
export function reviewErrorMessage(e: unknown): string {
  const code = e instanceof ApiError ? e.code : undefined;
  switch (code) {
    case 'daily_limit':
      return '今日の無料分を使い切りました。日本時間の0時にまた使えます';
    case 'total_limit':
      return '今日はAIレビューの利用が多く、受付を終えました。日本時間の0時にまた使えます';
    case 'review_timeout':
      return 'AIの返事に時間がかかりすぎたため、中断しました。回数は減っていないので、もう一度試してください';
    case 'review_failed':
      return '講評を受け取れませんでした。回数は減っていないので、もう一度試してください';
    default:
      return '講評を受け取れませんでした。少し待ってからもう一度試してください';
  }
}

/** AIの講評。AIの文章は文字として表示するだけで、HTMLやリンクとしては扱わない */
export function ReviewBody({ review, stale }: { review: Review; stale: boolean }) {
  return (
    <div className="ai-review-body">
      {stale && <p className="muted small">この講評のあとに図が変わっています</p>}
      <p>{review.summary}</p>
      {review.good.length > 0 && (
        <>
          <h4>良い点</h4>
          <ul>
            {review.good.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
        </>
      )}
      {review.improve.length > 0 && (
        <>
          <h4>直すとよい点</h4>
          <ul>
            {review.improve.map((a, i) => (
              <li key={i}>
                {a.point}
                {a.reason && <small className="muted reason">{a.reason}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small">AIの講評には誤りが含まれることがあります。点数には影響しません。</p>
    </div>
  );
}

/** AIレビューの欄。バックエンドにAIレビューが無ければ何も出さない */
export function AiReview({ problemId, diagram }: { problemId: string; diagram: Diagram }) {
  const session = useSession();
  if (session.status !== 'ready' || !session.aiReview) return null;
  return (
    <section className="ai-review">
      <h3>AIレビュー</h3>
      {session.user ? (
        // 別の人でログインし直したら、前の人の講評と回数を残さない
        <ReviewPanel key={session.user.email} api={session.api} problemId={problemId} diagram={diagram} />
      ) : (
        <p className="muted">ログインすると、描いた図の講評をAIから受け取れます</p>
      )}
    </section>
  );
}

function ReviewPanel({ api, problemId, diagram }: { api: Api; problemId: string; diagram: Diagram }) {
  const [usage, setUsage] = useState<ReviewUsage | null>(null);
  const [result, setResult] = useState<{ review: Review; of: Diagram } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    // 回数が読めなくても使える（上限はサーバーが守る）
    api.reviewUsage().then(
      (u) => alive.current && setUsage((cur) => cur ?? u),
      () => {},
    );
    return () => {
      alive.current = false;
    };
  }, [api]);

  const request = async () => {
    setPending(true);
    setError('');
    try {
      const r = await api.review(problemId, diagram);
      if (!alive.current) return;
      setResult({ review: r.review, of: diagram });
      setUsage(r.usage);
    } catch (e) {
      if (!alive.current) return;
      setError(reviewErrorMessage(e));
      const latest = await api.reviewUsage().catch(() => null);
      if (alive.current && latest) setUsage(latest);
    } finally {
      if (alive.current) setPending(false);
    }
  };

  const empty = diagram.nodes.length === 0;
  return (
    <>
      <p className="muted small">良い点と直すとよい点を文章で返します。{usage && `今日はあと${Math.max(0, usage.limit - usage.used)}回使えます（1日${usage.limit}回まで無料）。`}</p>
      <button onClick={request} disabled={pending || empty}>
        {pending ? '図を読んでいます（10〜20秒ほど）…' : 'AIに講評してもらう'}
      </button>
      {empty && <p className="muted small">図を描くと使えます</p>}
      {error && <p className="error small" role="alert">{error}</p>}
      {result && <ReviewBody review={result.review} stale={result.of !== diagram} />}
    </>
  );
}

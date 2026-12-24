import type { Diagram, Review } from '@dojo/shared';
import { remainingText, useReviewRequest, type ReviewQuota } from '../hooks';

/** AIの講評。AIの文章は文字として表示するだけで、HTMLやリンクとしては扱わない */
export function ReviewBody({ review, stale }: { review: Review; stale: boolean }) {
  return (
    <div className="ai-review-body">
      {stale && <p className="muted small">この講評のあとに図が変わっています</p>}
      <p>{review.summary}</p>
      {review.good.length > 0 && (
        <>
          <h3>良い点</h3>
          <ul>
            {review.good.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
        </>
      )}
      {review.improve.length > 0 && (
        <>
          <h3>直すとよい点</h3>
          <ul>
            {review.improve.map((a, i) => (
              <li key={i}>
                {a.point}
                {a.reason && <span className="muted small why">{a.reason}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small">AIの講評には誤りが含まれることがあります。点数には影響しません。</p>
    </div>
  );
}

/** AIレビューの欄。バックエンドにAIレビューが無ければ（quota が null）何も出さない */
export function AiReview({ quota, problemId, diagram }: { quota: ReviewQuota | null; problemId: string; diagram: Diagram }) {
  if (!quota) return null;
  return (
    <section className="ai-review">
      <h2>AIレビュー</h2>
      {quota.email ? (
        // 別の人でログインし直したら、前の人の講評を残さない
        <ReviewPanel key={quota.email} quota={quota} problemId={problemId} diagram={diagram} />
      ) : (
        <p className="muted">ログインすると、描いた図の講評をAIから受け取れます</p>
      )}
    </section>
  );
}

function ReviewPanel({ quota, problemId, diagram }: { quota: ReviewQuota; problemId: string; diagram: Diagram }) {
  const { result, pending, error, request } = useReviewRequest<Diagram, Review>(quota);
  const empty = diagram.nodes.length === 0;
  return (
    <>
      <p className="muted small">良い点と直すとよい点を文章で返します。{remainingText(quota.usage, '理由の講評')}</p>
      <button onClick={() => request(diagram, () => quota.api.review(problemId, diagram))} disabled={pending || empty}>
        {pending ? '図を読んでいます（10〜20秒ほど）…' : 'AIに講評してもらう'}
      </button>
      {empty && <p className="muted small">図を描くと使えます</p>}
      {error && <p className="error small" role="alert">{error}</p>}
      {result && <ReviewBody review={result.review} stale={result.of !== diagram} />}
    </>
  );
}

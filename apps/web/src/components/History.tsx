import type { Submission } from '../api';

const fmt = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' });

/** この問題の提出履歴（新しい順） */
export function History({ items, loading, error }: { items: Submission[]; loading: boolean; error: string }) {
  return (
    <section className="history">
      <h3>これまでの提出</h3>
      {loading && <p className="muted">読み込み中…</p>}
      {error && <p className="error">{error}</p>}
      {!loading && !error && items.length === 0 && <p className="muted">まだ提出がありません</p>}
      {items.length > 0 && (
        <ol className="history-list">
          {items.map((s, i) => (
            <li key={`${s.createdAt}-${i}`}>
              <time dateTime={s.createdAt}>{fmt.format(new Date(s.createdAt))}</time>
              <strong>{s.score}点</strong>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

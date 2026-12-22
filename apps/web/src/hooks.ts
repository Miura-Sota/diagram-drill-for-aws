import { useCallback, useEffect, useRef, useState } from 'react';
import type { Submission } from './api';
import { useSession } from './session';

/**
 * ログイン中のユーザーの提出履歴。problemId を省くと全問題の最近の提出。active=false の間は読み込まない。
 * maxPages ページ（1ページ50件）までたどる。遅れて返った古いリクエストの結果は捨てる
 */
export function useHistory({
  problemId,
  active = true,
  maxPages = 1,
}: { problemId?: string; active?: boolean; maxPages?: number } = {}) {
  const session = useSession();
  const api = active && session.status === 'ready' && session.user ? session.api : null;
  const [items, setItems] = useState<Submission[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const req = ++latest.current;
    const current = () => req === latest.current;
    if (!api) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const all: Submission[] = [];
      let nextToken: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const r = await api.history({ problemId, nextToken });
        all.push(...r.items);
        nextToken = r.nextToken;
        if (!nextToken || !current()) break;
      }
      if (current()) setItems(all);
    } catch {
      if (current()) setError('履歴を読み込めませんでした');
    } finally {
      if (current()) setLoading(false);
    }
  }, [api, problemId, maxPages]);

  useEffect(() => {
    void reload();
    // アンマウント・条件変更で進行中の結果を無効にする
    return () => {
      latest.current++;
    };
  }, [reload]);

  return { enabled: Boolean(api), items, loading, error, reload };
}

/** 問題ごとの最高点（渡した提出の範囲で） */
export function bestScores(items: Submission[]): Map<string, number> {
  const best = new Map<string, number>();
  for (const s of items) best.set(s.problemId, Math.max(best.get(s.problemId) ?? 0, s.score));
  return best;
}

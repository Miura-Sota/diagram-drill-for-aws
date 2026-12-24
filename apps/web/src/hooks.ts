import { useCallback, useEffect, useRef, useState } from 'react';
import type { Submission } from './api';
import { useSession } from './session';

/**
 * ログイン中のユーザーの、この問題の最近の提出（50件まで）。遅れて返った古いリクエストの結果は捨てる。
 * active=false（自分のお題）では読み込まない
 */
export function useHistory(problemId: string, active = true) {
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
      const r = await api.history({ problemId });
      if (current()) setItems(r.items);
    } catch {
      if (current()) setError('履歴を読み込めませんでした');
    } finally {
      if (current()) setLoading(false);
    }
  }, [api, problemId]);

  useEffect(() => {
    void reload();
    // アンマウント・条件変更で進行中の結果を無効にする
    return () => {
      latest.current++;
    };
  }, [reload]);

  return { enabled: Boolean(api), items, loading, error, reload };
}

/** ログイン中のユーザーの問題ごとの最高点。active=false の間は読み込まない。読めなければ空のまま（一覧は表示できる） */
export function useBestScores(active: boolean): Map<string, number> {
  const session = useSession();
  const api = active && session.status === 'ready' && session.user ? session.api : null;
  const [best, setBest] = useState<Map<string, number>>(() => new Map());

  useEffect(() => {
    setBest(new Map());
    if (!api) return;
    let alive = true;
    api.bestScores().then(
      (items) => alive && setBest(new Map(items.map((s) => [s.problemId, s.score]))),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [api]);

  return best;
}

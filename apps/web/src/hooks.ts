import { useCallback, useEffect, useState } from 'react';
import type { Submission } from './api';
import { useSession } from './session';

/** ログイン中のユーザーの提出履歴。problemId を省くと全問題の最近の提出。active=false の間は読み込まない */
export function useHistory({ problemId, active = true }: { problemId?: string; active?: boolean } = {}) {
  const session = useSession();
  const api = active && session.status === 'ready' && session.user ? session.api : null;
  const [items, setItems] = useState<Submission[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    if (!api) {
      setItems([]);
      return;
    }
    setLoading(true);
    setError('');
    try {
      setItems((await api.history({ problemId })).items);
    } catch {
      setError('履歴を読み込めませんでした');
    } finally {
      setLoading(false);
    }
  }, [api, problemId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { enabled: Boolean(api), items, loading, error, reload };
}

/** 問題ごとの最高点（最近の提出から） */
export function bestScores(items: Submission[]): Map<string, number> {
  const best = new Map<string, number>();
  for (const s of items) best.set(s.problemId, Math.max(best.get(s.problemId) ?? 0, s.score));
  return best;
}

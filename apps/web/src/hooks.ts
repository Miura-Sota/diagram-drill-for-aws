import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReviewUsage } from '@dojo/shared';
import { ApiError, type Api, type Reviewed, type Submission } from './api';
import { useSession } from './session';
import { canOpenAs } from './drafts';
import { lastUser, mayBeSignedIn } from './storage';

/** 図の横に欄を置ける幅か。styles.css の並びの切り替え（860px）とそろえる */
const WIDE = '(min-width: 861px)';
const onWide = (f: () => void) => {
  const m = matchMedia(WIDE);
  m.addEventListener('change', f);
  return () => m.removeEventListener('change', f);
};
export const useWide = () => useSyncExternalStore(onWide, () => matchMedia(WIDE).matches, () => false);

/** ログイン中か。まだ確かめている間は、前にログインしたままなら true（あとから出るものの場所を空けておくため） */
export function useLikelySignedIn(): boolean {
  const session = useSession();
  const [before] = useState(mayBeSignedIn);
  return session.status === 'loading' ? before : session.status === 'ready' && Boolean(session.user);
}

/**
 * だれの図を出すか（利用者の番号。ログインしていなければ null）。
 * まだ確かめている間と、確かめられなかったときは、最後にログインしていた人とみなす（図をすぐ出すため）
 */
export function useOwner(problemId?: string): string | null {
  const session = useSession();
  const [before] = useState(() => {
    const last = mayBeSignedIn() ? lastUser() : null;
    return last && (problemId === undefined || canOpenAs(problemId, last)) ? last : null;
  });
  return session.status === 'ready' ? (session.user?.id ?? null) : before;
}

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

/**
 * ログイン中のユーザーの問題ごとの最高点。まだ分からない間、読めなかったとき（failed）、active=false・未ログインの間、scores は null（一覧は表示できる）
 */
export function useBestScores(active: boolean): { scores: Map<string, number> | null; failed: boolean } {
  const session = useSession();
  const api = active && session.status === 'ready' && session.user ? session.api : null;
  const [best, setBest] = useState<{ scores: Map<string, number> | null; failed: boolean }>({ scores: null, failed: false });

  useEffect(() => {
    setBest({ scores: null, failed: false });
    if (!api) return;
    let alive = true;
    api.bestScores().then(
      (items) => alive && setBest({ scores: new Map(items.map((s) => [s.problemId, s.score])), failed: false }),
      () => alive && setBest({ scores: null, failed: true }),
    );
    return () => {
      alive = false;
    };
  }, [api]);

  return best;
}

/** AIレビューの1日の回数。図の講評と理由の講評で同じ枠を使うので、画面に1つだけ持つ */
export interface ReviewQuota {
  /** ログイン中の人。人が変わったら、前の人の講評を残さないための目印にも使う。未ログインなら null */
  email: string | null;
  api: Api;
  /** まだ読めていない・読めなかったときは null（使うことはできる。上限はサーバーが守る） */
  usage: ReviewUsage | null;
  setUsage: (u: ReviewUsage) => void;
}

/** バックエンドにAIレビューが無いか、active=false（自分のお題）なら null */
export function useReviewQuota(active = true): ReviewQuota | null {
  const session = useSession();
  const api = active && session.status === 'ready' && session.aiReview ? session.api : null;
  const email = session.status === 'ready' ? (session.user?.email ?? null) : null;
  const [usage, setUsage] = useState<ReviewUsage | null>(null);

  useEffect(() => {
    setUsage(null);
    if (!api || !email) return;
    let alive = true;
    api.reviewUsage().then(
      (u) => alive && setUsage((cur) => cur ?? u),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [api, email]);

  return api && { email, api, usage, setUsage };
}

/** 今日あと何回使えるかの文。もう一方の講評（other）と同じ枠だと分かるように書く。回数が読めていなければ空 */
export const remainingText = (usage: ReviewUsage | null, other: string): string =>
  usage ? `今日はあと${Math.max(0, usage.limit - usage.used)}回使えます（${other}と合わせて1日${usage.limit}回まで無料）。` : '';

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

/** 講評を1つ頼む。of は、何についての講評か（あとで図や答えが変わったことを見分けるため） */
export function useReviewRequest<Target, Result>({ api, setUsage }: ReviewQuota) {
  const [result, setResult] = useState<{ review: Result; of: Target } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const request = async (of: Target, call: () => Promise<Reviewed<Result>>) => {
    setPending(true);
    setError('');
    try {
      const r = await call();
      if (!alive.current) return;
      setResult({ review: r.review, of });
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
  return { result, pending, error, request };
}

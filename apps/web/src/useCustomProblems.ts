import { useEffect, useMemo, useRef, useState } from 'react';
import { ACCOUNT_LEAVING, type CustomProblem } from '@dojo/shared';
import { ApiError } from './api';
import { deleteCustomProblem, forgetLocal, loadCustomProblems, mergeProblems, moveToAccount, saveCustomProblem, upsert, type SaveResult } from './customProblems';
import { useSession } from './session';
import { removeDiagrams } from './storage';

/** 続けて移すときの間隔。API は全体で1秒5回までなので、ほかの操作の分を空ける */
const MOVE_INTERVAL_MS = 300;

/** お題そのものが断られた。やり直しても同じなので、ほかのお題を先に進める */
const isRefused = (e: unknown) => e instanceof ApiError && (e.status === 400 || e.status === 413);
const isLimit = (e: unknown) => e instanceof ApiError && e.code === 'custom_limit';
const isLeaving = (e: unknown) => e instanceof ApiError && e.code === ACCOUNT_LEAVING;

export interface CustomProblems {
  items: CustomProblem[];
  /** 保存先。ログイン中はアカウント、それ以外はこのブラウザの中 */
  place: 'account' | 'browser';
  /** ログインの確認中か、アカウントのお題をまだ読めていない */
  loading: boolean;
  /** アカウントのお題を読めなかった */
  failed: boolean;
  /** このブラウザからアカウントへ移した数 */
  moved: number;
  /** 移せずにブラウザに残っているお題の数と理由。移している間は null */
  left: { count: number; reason: 'limit' | 'failed' } | null;
  retry: () => void;
  save: (p: CustomProblem) => Promise<SaveResult>;
  remove: (id: string) => Promise<boolean>;
}

/**
 * 自分で作ったお題。ログインしていなければブラウザの中、ログイン中はアカウントに保存する。
 * ログインしたとき、ブラウザの中にあったお題はアカウントへ移す。
 * onList が true になるたびに読み直す（ほかの端末で作ったお題を出すため）
 */
export function useCustomProblems(path: string, onList: boolean): CustomProblems {
  const session = useSession();
  const api = session.status === 'ready' && session.user ? session.api : null;
  const userId = session.status === 'ready' ? (session.user?.id ?? null) : null;
  const email = session.status === 'ready' ? (session.user?.email ?? null) : null;

  // 別のタブで作ったお題も出るように、画面が移るたびに読み直す
  const [version, setVersion] = useState(0);
  const local = useMemo(loadCustomProblems, [path, version]);
  const reloadLocal = () => setVersion((v) => v + 1);

  // 順番を待つ処理からも最新の中身が見えるよう、ref にも持つ。null はまだ読めていない
  const latest = useRef<CustomProblem[] | null>(null);
  const [account, setAccount] = useState<CustomProblem[] | null>(null);
  const show = (items: CustomProblem[] | null) => {
    latest.current = items;
    setAccount(items);
  };
  const [failed, setFailed] = useState(false);
  const [moved, setMoved] = useState(0);
  const [left, setLeft] = useState<CustomProblems['left']>(null);
  const [tries, setTries] = useState(0);

  // 読み込み・移動・保存が前後して古い内容で上書きしないよう、1つずつ順に行う
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const inOrder = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(job);
    queue.current = next.catch(() => undefined);
    return next;
  };

  // 人が変わったら前の人のお題を消し、途中の処理もやめる（前の人の続きを、次の人のアカウントに送らない）
  const owner = useRef({});
  useEffect(() => {
    owner.current = {};
    show(null);
    setFailed(false);
    setMoved(0);
    setLeft(null);
  }, [email]);

  useEffect(() => {
    if (!api || (!onList && latest.current)) return;
    const me = owner.current;
    const active = () => owner.current === me;
    void (async () => {
      setFailed(false);
      try {
        await inOrder(async () => {
          if (!active()) return;
          const items = await api.customProblems();
          if (active()) show(items);
        });
      } catch {
        if (active()) setFailed(true);
        return;
      }
      let refused = false;
      for (const { id } of loadCustomProblems()) {
        try {
          const done = await inOrder(async () => {
            // 待っている間に、保存・削除されていることがある
            const p = loadCustomProblems().find((q) => q.id === id);
            if (!p || !latest.current || !active()) return false;
            const saved = await moveToAccount(api, p, latest.current);
            if (!active()) return false;
            show(mergeProblems(latest.current, [saved]));
            reloadLocal();
            return true;
          });
          if (!active()) return;
          if (done) setMoved((n) => n + 1);
        } catch (e) {
          if (!isRefused(e)) {
            if (active()) setLeft({ count: loadCustomProblems().length, reason: isLimit(e) ? 'limit' : 'failed' });
            return;
          }
          refused = true;
        }
        await new Promise((r) => setTimeout(r, MOVE_INTERVAL_MS));
      }
      if (active()) setLeft(refused ? { count: loadCustomProblems().length, reason: 'failed' } : null);
    })();
  }, [api, email, onList, tries]);

  // 移したことの知らせは、一覧を離れたら消す
  useEffect(() => (onList ? () => setMoved(0) : undefined), [onList]);

  const retry = () => setTries((n) => n + 1);

  /** アカウントのお題を1つ変える。できたら画面にも反映する */
  const change = async (id: string, call: () => Promise<void>, apply: (all: CustomProblem[]) => CustomProblem[]): Promise<SaveResult> => {
    const me = owner.current;
    try {
      return await inOrder(async () => {
        if (owner.current !== me) return 'failed';
        await call();
        if (owner.current !== me) return 'failed';
        forgetLocal(id);
        reloadLocal();
        if (latest.current) show(apply(latest.current));
        // 一覧を読めていなかった。1問だけの一覧に見えないよう、読み直す
        else retry();
        return 'ok';
      });
    } catch (e) {
      return isLimit(e) ? 'limit' : isLeaving(e) ? 'leaving' : 'failed';
    }
  };

  return {
    items: api && account ? mergeProblems(account, local) : local,
    place: api ? 'account' : 'browser',
    loading: session.status === 'loading' || Boolean(api && !account && !failed),
    failed: Boolean(api) && failed,
    moved,
    left,
    retry,
    async save(p) {
      if (api) return change(p.id, () => api.saveCustomProblem(p), (all) => upsert(all, p));
      const result = saveCustomProblem(p);
      reloadLocal();
      return result;
    },
    async remove(id) {
      if (api) {
        const ok = (await change(id, () => api.deleteCustomProblem(id), (all) => all.filter((p) => p.id !== id))) === 'ok';
        if (ok) for (const who of [null, userId]) removeDiagrams(id, who);
        return ok;
      }
      const ok = deleteCustomProblem(id);
      reloadLocal();
      return ok;
    },
  };
}

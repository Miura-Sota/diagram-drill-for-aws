import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Auth, User } from './auth';
import { createApi, type Api } from './api';
import { loadConfig } from './config';
import { claimReasons, lastUser, mayBeSignedIn, rememberUser } from './storage';

export type Session =
  | { status: 'loading' }
  /** バックエンド未設定。ローカルだけで動く */
  | { status: 'local' }
  | { status: 'ready'; auth: Auth; api: Api; apiUrl: string; aiReview: boolean; signUp: boolean; user: User | null; refresh: () => Promise<void> };

/** だれがログインしているかが分かった。ログインする前に書いた答えは、この人のものにする（ログアウトしたあと、次の人に出さないため） */
function signedInAs(user: User | null) {
  rememberUser(user?.id ?? null);
  if (user) claimReasons(user.id);
}

const Ctx = createContext<Session>({ status: 'loading' });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [base, setBase] = useState<{ auth: Auth; api: Api; apiUrl: string; aiReview: boolean; signUp: boolean } | null | undefined>(undefined);
  const [user, setUser] = useState<User | null>(null);
  // ログインを確かめている間は、最後にログインしていた人の画面を出す（useOwner）。お題を出す前に、答えもその人のものにしておく
  useState(() => {
    const last = mayBeSignedIn() ? lastUser() : null;
    if (last) claimReasons(last);
  });

  useEffect(() => {
    let alive = true;
    (async () => {
      const cfg = await loadConfig();
      if (!cfg) return alive && setBase(null);
      try {
        // 認証ライブラリは設定があるときだけ読み込む（ローカル利用では読み込まない）
        const { createAuth } = await import('./auth');
        const auth = createAuth(cfg);
        const api = createApi(cfg.apiUrl, (owner) => auth.idToken(owner));
        const u = await auth.current();
        if (!alive) return;
        signedInAs(u);
        setUser(u);
        setBase({ auth, api, apiUrl: cfg.apiUrl, aiReview: cfg.aiReview, signUp: cfg.signUp });
      } catch {
        if (alive) setBase(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!base) return;
    const u = await base.auth.current();
    signedInAs(u);
    setUser(u);
  }, [base]);

  const value = useMemo<Session>(() => {
    if (base === undefined) return { status: 'loading' };
    if (base === null) return { status: 'local' };
    return { status: 'ready', ...base, user, refresh };
  }, [base, user, refresh]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);

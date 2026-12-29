import { useState } from 'react';
import { useLikelySignedIn } from '../hooks';
import { countUnsaved, forgetSaved, sendAll } from '../drafts';
import { useSession } from '../session';
import { AuthDialog } from './AuthDialog';

const PERSON = <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.5-7 8-7s8 3 8 7" /></svg>;

/** ログアウトする前に、図の保存を待つ時間 */
const SIGN_OUT_WAIT_MS = 5000;

/** ヘッダー右側のログイン状態 */
export function Account() {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const likely = useLikelySignedIn();
  // ログインを確かめている間も同じ大きさの場所を空けておき、下の一覧を動かさない
  if (session.status === 'loading')
    return (
      <div className="account waiting" aria-hidden="true">
        {likely && <span className="account-link">{PERSON}</span>}
        <button disabled>{likely ? 'ログアウト' : 'ログイン'}</button>
      </div>
    );
  if (session.status !== 'ready') return null;

  if (session.user) {
    const { api, auth, user, refresh } = session;
    const signOut = async () => {
      setLeaving(true);
      try {
        // 描いた図を先に送る。つながらないときに、いつまでも待たせない
        await Promise.race([sendAll(api, user.id), new Promise((r) => setTimeout(r, SIGN_OUT_WAIT_MS))]);
        const left = countUnsaved(user.id);
        if (left > 0 && !confirm(`アカウントに保存できていない図が${left}問分あります。このブラウザに残し、次に同じアカウントでログインしたときに出します。ログアウトしますか？`)) return;
        await auth.signOut().catch(() => undefined);
        if (!(await auth.current())) forgetSaved(user.id);
        await refresh();
      } finally {
        setLeaving(false);
      }
    };
    return (
      <div className="account">
        <a href="/account" className="account-link" title={session.user.email} aria-label={`アカウント（${session.user.email}）`}>
          <span className="account-email">{session.user.email}</span>
          {PERSON}
        </a>
        <button onClick={signOut} disabled={leaving}>ログアウト</button>
      </div>
    );
  }
  return (
    <div className="account">
      <button onClick={() => setOpen(true)}>ログイン</button>
      {open && (
        <AuthDialog
          auth={session.auth}
          signUpOpen={session.signUp}
          onClose={() => setOpen(false)}
          onSignedIn={async () => {
            setOpen(false);
            await session.refresh();
          }}
        />
      )}
    </div>
  );
}

import { useState } from 'react';
import { useLikelySignedIn } from '../hooks';
import { useSession } from '../session';
import { AuthDialog } from './AuthDialog';

const PERSON = <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.5-7 8-7s8 3 8 7" /></svg>;

/** ヘッダー右側のログイン状態 */
export function Account() {
  const session = useSession();
  const [open, setOpen] = useState(false);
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
    return (
      <div className="account">
        <a href="#/account" className="account-link" title={session.user.email} aria-label={`アカウント（${session.user.email}）`}>
          <span className="account-email">{session.user.email}</span>
          {PERSON}
        </a>
        <button
          onClick={async () => {
            await session.auth.signOut().catch(() => undefined);
            await session.refresh();
          }}
        >
          ログアウト
        </button>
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

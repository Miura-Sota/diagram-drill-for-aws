import { useState } from 'react';
import { useSession } from '../session';
import { AuthDialog } from './AuthDialog';

/** ヘッダー右側のログイン状態 */
export function Account() {
  const session = useSession();
  const [open, setOpen] = useState(false);
  if (session.status !== 'ready') return null;

  if (session.user) {
    return (
      <div className="account">
        <a href="#/account" className="account-link" title={session.user.email} aria-label={`アカウント（${session.user.email}）`}>
          <span className="account-email">{session.user.email}</span>
          <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.5-7 8-7s8 3 8 7" /></svg>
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

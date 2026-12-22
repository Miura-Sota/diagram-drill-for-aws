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
        <span className="account-email" title={session.user.email}>{session.user.email}</span>
        <button
          className="on-dark"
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
      <button className="on-dark" onClick={() => setOpen(true)}>ログイン</button>
      {open && (
        <AuthDialog
          auth={session.auth}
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

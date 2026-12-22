import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Auth } from '../auth';
import { authErrorMessage } from '../authErrors';

type Mode = 'signin' | 'signup' | 'confirm';

interface Props {
  auth: Auth;
  onClose: () => void;
  onSignedIn: () => void;
}

/** ログイン・新規登録・確認コード入力 */
export function AuthDialog({ auth, onClose, onSignedIn }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setInfo('');
    try {
      await fn();
    } catch (e) {
      setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const signInNow = async () => {
    const step = await auth.signIn(email, password);
    if (step === 'confirm') {
      setMode('confirm');
      setInfo('メールに届いた確認コードを入力してください');
      return;
    }
    onSignedIn();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'signin') return run(signInNow);
    if (mode === 'signup')
      return run(async () => {
        const step = await auth.signUp(email, password);
        if (step === 'confirm') {
          setMode('confirm');
          setInfo('メールに確認コードを送りました');
        } else {
          await signInNow();
        }
      });
    return run(async () => {
      await auth.confirm(email, code);
      // 確認できたらそのままログインする（パスワードが手元にある場合）
      if (password) await signInNow();
      else {
        setMode('signin');
        setInfo('確認できました。ログインしてください');
      }
    });
  };

  const title = mode === 'signin' ? 'ログイン' : mode === 'signup' ? '新規登録' : 'メールアドレスの確認';

  return (
    <dialog ref={ref} className="auth-dialog" onClose={onClose} aria-labelledby="auth-title">
      <form onSubmit={submit}>
        <h2 id="auth-title">{title}</h2>
        <p className="muted small">ログインすると、採点結果が保存されて履歴を見られます。</p>
        <label>
          メールアドレス
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={mode === 'confirm'} />
        </label>
        {mode !== 'confirm' && (
          <label>
            <span>
              パスワード{mode === 'signup' && <span className="muted small">（8文字以上・英大文字／英小文字／数字／記号を含む）</span>}
            </span>
            <input
              type="password"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {mode === 'confirm' && (
          <label>
            確認コード
            <input inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value.trim())} />
          </label>
        )}
        {info && <p className="info" role="status">{info}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? '処理中…' : mode === 'signin' ? 'ログイン' : mode === 'signup' ? '登録する' : '確認する'}
          </button>
          <button type="button" onClick={() => ref.current?.close()}>閉じる</button>
        </div>
        <p className="small">
          {mode === 'signin' && (
            <button type="button" className="link" onClick={() => { setMode('signup'); setError(''); setInfo(''); }}>はじめての方は新規登録</button>
          )}
          {mode === 'signup' && (
            <button type="button" className="link" onClick={() => { setMode('signin'); setError(''); setInfo(''); }}>登録済みの方はログイン</button>
          )}
          {mode === 'confirm' && (
            <button type="button" className="link" disabled={busy} onClick={() => run(async () => { await auth.resend(email); setInfo('確認コードを再送しました'); })}>
              確認コードを再送する
            </button>
          )}
        </p>
      </form>
    </dialog>
  );
}

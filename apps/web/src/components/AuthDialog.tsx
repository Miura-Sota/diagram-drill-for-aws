import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Auth } from '../auth';
import { authErrorMessage } from '../authErrors';

/**
 * signup は登録コードのメールを頼む画面、complete は届いた登録コードと、これから使うパスワードを入れる画面。
 * forgot はパスワード再設定のメールを頼む画面、reset は届いたコードと新しいパスワードを入れる画面。
 * confirm は、前の登録方法で確認が済んでいない人だけが通る
 */
type Mode = 'signin' | 'signup' | 'complete' | 'confirm' | 'forgot' | 'reset';

const TITLES: Record<Mode, string> = {
  signin: 'ログイン',
  signup: '新規登録',
  complete: '新規登録',
  confirm: 'メールアドレスの確認',
  forgot: 'パスワードの再設定',
  reset: 'パスワードの再設定',
};
const SUBMIT: Record<Mode, string> = {
  signin: 'ログイン',
  signup: '登録コードを送る',
  complete: '登録してログイン',
  confirm: '確認する',
  forgot: '確認コードを送る',
  reset: '変更してログイン',
};

interface Props {
  auth: Auth;
  /** 新規登録を受け付けているか */
  signUpOpen: boolean;
  onClose: () => void;
  onSignedIn: () => void;
}

/** ログイン・新規登録・確認コード入力・パスワードの再設定 */
export function AuthDialog({ auth, signUpOpen, onClose, onSignedIn }: Props) {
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

  const go = (next: Mode) => {
    setMode(next);
    setCode('');
    setError('');
    setInfo('');
  };

  const signInNow = async () => {
    const step = await auth.signIn(email, password);
    if (step === 'confirm') {
      setMode('confirm');
      setInfo('メールに届いた確認コードを入力してください');
      return;
    }
    if (step === 'newPassword') {
      // 登録の画面を閉じたあと、登録コードをパスワードの欄に入れて続きをする人
      setMode('complete');
      setCode(password);
      setPassword('');
      setInfo('登録コードを確かめました。これから使うパスワードを決めてください');
      return;
    }
    onSignedIn();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'signin') return run(signInNow);
    if (mode === 'signup')
      return run(async () => {
        await auth.signUp(email);
        setMode('complete');
        // ログインの画面で入れたパスワードを、これから使うパスワードの欄に残さない
        setPassword('');
        setCode('');
        // 登録の有無が分かる言い方をしない
        setInfo('まだ登録していないメールアドレスなら、登録コードが届きます。数分待っても届かないときは、迷惑メールのフォルダを確かめるか、日本時間の18時以降に送り直してください（1日に送れるメールの数に上限があります）');
      });
    if (mode === 'complete')
      return run(async () => {
        await auth.completeSignUp(email, code, password);
        onSignedIn();
      });
    if (mode === 'forgot')
      return run(async () => {
        await auth.forgot(email);
        setMode('reset');
        // 前の画面で入れた（忘れた）パスワードを、新しいパスワードの欄に残さない
        setPassword('');
        setCode('');
        // 登録の有無が分かる言い方をしない
        setInfo('登録済みのメールアドレスなら、確認コードが届きます');
      });
    if (mode === 'reset')
      return run(async () => {
        await auth.resetPassword(email, code, password);
        // ここまで来たら変更は済んでいる。ログインに失敗しても、使い終わったコードをもう一度入れさせない
        setMode('signin');
        setCode('');
        setInfo('パスワードを変更しました');
        await signInNow();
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

  const needsCode = mode === 'complete' || mode === 'confirm' || mode === 'reset';
  const newPassword = mode === 'complete' || mode === 'reset';

  return (
    <dialog ref={ref} className="auth-dialog" onClose={onClose} aria-labelledby="auth-title">
      <form onSubmit={submit}>
        <h2 id="auth-title">{TITLES[mode]}</h2>
        <p className="muted small">ログインすると、採点の履歴を見られ、描きかけの図の続きをほかの端末でも描けます。</p>
        <label>
          メールアドレス
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={needsCode} />
        </label>
        {needsCode && (
          <label>
            {mode === 'complete' ? '登録コード' : '確認コード'}
            <input inputMode={mode === 'complete' ? 'text' : 'numeric'} autoCapitalize="none" spellCheck={false} autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value.trim())} />
          </label>
        )}
        {(mode === 'signin' || newPassword) && (
          <label>
            <span>
              {mode === 'reset' ? '新しいパスワード' : mode === 'complete' ? 'これから使うパスワード' : 'パスワード'}{newPassword && <span className="muted small">（8文字以上・英大文字／英小文字／数字／記号を含む）</span>}
            </span>
            <input
              type="password"
              autoComplete={newPassword ? 'new-password' : 'current-password'}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        {info && <p role="status">{info}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? '送っています' : SUBMIT[mode]}
          </button>
          <button type="button" onClick={() => ref.current?.close()}>閉じる</button>
        </div>
        {mode === 'signup' && (
          <p className="muted small">
            アカウントを登録した時点で、「<a href="/terms" target="_blank" rel="noreferrer">利用規約</a>」に同意したものとみなします。保存する情報と利用目的は「<a href="/about" target="_blank" rel="noreferrer">このアプリについて</a>」に記載しています。
          </p>
        )}
        {mode === 'signin' && !signUpOpen && (
          <p className="muted small">新規登録の受付は停止しています。ログインしなくても、お題を解いて採点できます。</p>
        )}
        <p className="small dialog-links">
          {mode === 'signin' && (
            <>
              {signUpOpen && <button type="button" className="link" onClick={() => go('signup')}>はじめての方は新規登録</button>}
              <button type="button" className="link" onClick={() => go('forgot')}>パスワードを忘れた方</button>
            </>
          )}
          {mode === 'signup' && (
            <button type="button" className="link" onClick={() => go('signin')}>登録済みの方はログイン</button>
          )}
          {mode === 'complete' && (
            <>
              <button type="button" className="link" disabled={busy} onClick={() => go('signup')}>コードが届かない場合は送り直す</button>
              <button type="button" className="link" disabled={busy} onClick={() => go('signin')}>登録済みの方はログイン</button>
            </>
          )}
          {mode === 'forgot' && (
            <button type="button" className="link" onClick={() => go('signin')}>ログインに戻る</button>
          )}
          {mode === 'reset' && (
            <button type="button" className="link" disabled={busy} onClick={() => go('forgot')}>コードが届かない場合は送り直す</button>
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

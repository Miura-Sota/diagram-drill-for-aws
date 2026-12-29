import { useEffect, useState } from 'react';
import { leaveErrorMessage } from '../authErrors';
import { useSession } from '../session';
import { clearBrowserData, clearJustLeft, justLeft, markJustLeft } from '../storage';

/**
 * アカウント（ログイン中の人だけ）。今できるのは退会だけ。
 * 消えるもの・残るものの説明は、実際の動き（apps/api/src/leave.ts）と About.tsx に合わせること
 */
export function AccountPage() {
  const session = useSession();
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // 退会して読み込み直した直後か。知らせるのは1回だけ
  const [done] = useState(justLeft);
  useEffect(clearJustLeft, []);
  const back = <p><a href="/">お題の一覧へ戻る</a></p>;

  if (done) {
    return (
      <main className="list about">
        <h1>退会しました</h1>
        <p role="status">アカウントと、保存していたデータを消しました。お題はこれからも、ログインせずに解けます。</p>
        {back}
      </main>
    );
  }
  if (session.status === 'loading') return <main className="list about"><p className="muted" role="status">ログインを確かめています</p></main>;
  if (session.status === 'local' || !session.user) {
    return (
      <main className="list about">
        <h1>アカウント</h1>
        <p>{session.status === 'local' ? 'ログインの機能につながっていません。' : 'ログインしていません。退会するときは、右上の「ログイン」からログインしてください。'}</p>
        {back}
      </main>
    );
  }

  const { auth, user } = session;
  const leave = async () => {
    if (!sure || busy) return;
    setBusy(true);
    setError('');
    try {
      await auth.leave(user.email);
      clearBrowserData(user.id);
      markJustLeft();
      // 読み込み直して、前の人の情報を画面のどこにも残さずに「退会しました」を出す
      window.scrollTo(0, 0);
      location.reload();
    } catch (e) {
      setError(leaveErrorMessage(e));
      setBusy(false);
    }
  };

  return (
    <main className="list about">
      <h1>アカウント</h1>
      <p>{user.email} でログインしています。</p>

      <h2>退会する</h2>
      <p>アカウントと、次のデータを消します。消したものは元に戻せません。</p>
      <ul>
        <li>採点の履歴と最高点</li>
        <li>描きかけの図</li>
        <li>自分で作ったお題</li>
        <li>メールアドレスとパスワード</li>
        <li>このブラウザに残っている図と点数、「構成の理由を答える」で書いた答え</li>
      </ul>
      <p>ほかの端末のブラウザに残っている図・点数・答えは、ここからは消せません。その端末で、このサイトのデータを消してください。</p>
      <p>しばらく残る記録は「<a href="/about">このアプリについて</a>」に書いています。</p>
      <label className="option">
        <input type="checkbox" checked={sure} disabled={busy} onChange={(e) => setSure(e.target.checked)} />
        元に戻せないことを確かめました
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="danger" disabled={!sure || busy} onClick={leave}>{busy ? '消しています' : '退会する'}</button>
      </div>
      {busy && <p role="status">データが多いと数分かかります。終わるまで、この画面を閉じないでください。閉じてしまったときは、もう一度ログインしてここから続けられます。</p>}
      {back}
    </main>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CUSTOM_MAX, PROBLEMS, findProblem, toPracticeProblem } from '@dojo/shared';
import { About } from './components/About';
import { Account } from './components/Account';
import { AccountPage } from './components/AccountPage';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CustomProblemForm } from './components/CustomProblemForm';
import { useBestScores, useLikelySignedIn } from './hooks';
import { Practice } from './components/Practice';
import { read, write } from './storage';
import { useCustomProblems, type CustomProblems } from './useCustomProblems';

/** 難易度ごとにまとめる。お題のない難易度は出さない */
const LEVELS = [1, 2, 3]
  .map((difficulty) => ({ difficulty, problems: PROBLEMS.filter((p) => p.difficulty === difficulty) }))
  .filter((l) => l.problems.length > 0);

/** 自分のお題のまとまりの高さ（px）。次に開いたとき、読み込むまで同じ場所を空けておく */
const MINE_HEIGHT = 'dojo:mine-height';
const parseHeight = (v: unknown) => (typeof v === 'number' && v > 0 ? v : null);

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  // # の切り替えではブラウザが位置を戻さないので、下まで読んだ一覧から開くと、お題の途中から表示されてしまう
  const shown = useRef(hash);
  useLayoutEffect(() => {
    if (shown.current === hash) return;
    shown.current = hash;
    window.scrollTo(0, 0);
  }, [hash]);
  return hash;
}

/** 不正な %xx を含むURLでも落ちないようにする */
function safeDecode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return '';
  }
}

/** アカウントのお題の読み込みと、ブラウザからの移動の様子。伝えることが無ければ何も出さない */
export function CustomStatus({ custom: { loading, failed, moved, left, retry } }: { custom: Pick<CustomProblems, 'loading' | 'failed' | 'moved' | 'left' | 'retry'> }) {
  const again = <button type="button" onClick={retry}>もう一度試す</button>;
  if (loading) return <p className="custom-status muted" role="status">自分のお題を読み込んでいます</p>;
  if (failed) return <div className="custom-status" role="alert"><p>アカウントに保存したお題を読み込めませんでした。お題は消えていません。</p>{again}</div>;
  return (
    <>
      {moved > 0 && <p className="custom-status" role="status">このブラウザにあったお題{moved}問を、アカウントに保存しました。ほかの端末でも、ログインすると使えます。</p>}
      {left && (
        <div className="custom-status" role="alert">
          <p>
            {left.count}問は、まだこのブラウザの中だけにあります。
            {left.reason === 'limit' ? `アカウントに保存できるのは${CUSTOM_MAX}問までです。使わないお題を消すと、残りも保存します。` : 'アカウントに保存できませんでした。'}
          </p>
          {again}
        </div>
      )}
    </>
  );
}

export function App() {
  const hash = useHash();
  const [, myId, edit] = /^#\/my\/([^/]+)(\/edit)?$/.exec(hash) ?? [];
  const about = hash === '#/about';
  const account = hash === '#/account';
  const official = hash.startsWith('#/p/') ? findProblem(safeDecode(hash.slice(4))) : undefined;
  const custom = useCustomProblems(hash, !myId && !about && !account && !official && hash !== '#/new');
  const mine = custom.items.find((p) => p.id === myId);
  const editing = hash === '#/new' || Boolean(mine && edit);
  const problem = mine ? toPracticeProblem(mine) : official;
  // アカウントのお題は、読み込むまで中身が分からない。一覧に戻さずに待つ
  const waiting = Boolean(myId && !mine) && (custom.loading || custom.failed);
  const onList = !problem && !about && !account && !editing && !waiting;
  // 一覧に最高点を出す（ログイン中のみ）。問題画面から戻ったときに読み直す
  const best = useBestScores(onList);

  // 最高点と自分のお題は、一覧より遅れて届く。先に場所を空けておき、押そうとした行を動かさない
  const signedIn = useLikelySignedIn();
  const hasMine = custom.items.length > 0 || custom.failed;
  const space = custom.loading && signedIn && !hasMine ? read(MINE_HEIGHT, parseHeight) : null;
  const mineRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (onList && signedIn && !custom.loading) write(MINE_HEIGHT, mineRef.current?.offsetHeight ?? 0);
  }, [onList, signedIn, custom.loading, custom.failed, custom.items.length]);

  return (
    <div className="app">
      <header className="topbar">
        <a href="#/" className="brand">構成図ドリル for AWS</a>
        <Account />
      </header>
      {editing ? (
        <CustomProblemForm key={hash} problem={mine} store={custom} />
      ) : problem ? (
        <ErrorBoundary key={problem.id}>
          <Practice problem={problem} />
        </ErrorBoundary>
      ) : about ? (
        <About />
      ) : account ? (
        <AccountPage />
      ) : waiting ? (
        <main className="list">
          <CustomStatus custom={custom} />
          <p><a href="#/">お題の一覧へ戻る</a></p>
        </main>
      ) : (
        <main className="list">
          <div className="list-head">
            <h1>AWS構成図のお題 {PROBLEMS.length}問</h1>
            <p className="muted">要件を読んで構成図を描くと、お題ごとのチェック項目で採点します。難易度は3段階です。</p>
            <p><a href="#/new">自分でお題を作る</a></p>
          </div>
          {space !== null && (
            <section className="level" style={{ minHeight: space }}>
              <div className="level-head"><h2>自分のお題</h2></div>
              <p className="custom-status muted" role="status">自分のお題を読み込んでいます</p>
            </section>
          )}
          {hasMine && (
            <section className="level" ref={mineRef} aria-labelledby="level-custom">
              <div className="level-head">
                <h2 id="level-custom">自分のお題</h2>
                {!custom.failed && <span className="muted small">{custom.items.length}問</span>}
              </div>
              <div>
                <CustomStatus custom={custom} />
                <ul className="problem-list">
                  {custom.items.map((p) => (
                    <li key={p.id}>
                      <a href={`#/my/${p.id}`} className="problem">
                        <span className="problem-title">{p.title}</span>
                        <span className="muted">{p.scenario || p.requirements.join('、')}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          )}
          {LEVELS.map(({ difficulty, problems }) => (
            <section key={difficulty} className="level" aria-labelledby={`level-${difficulty}`}>
              <div className="level-head">
                <h2 id={`level-${difficulty}`}>難易度{difficulty}</h2>
                <span className="muted small">{problems.length}問</span>
              </div>
              <ul className={signedIn ? 'problem-list with-best' : 'problem-list'}>
                {problems.map((p) => (
                  <li key={p.id}>
                    <a href={`#/p/${p.id}`} className="problem">
                      <span className="problem-title">{p.title}</span>
                      <span className="muted">{p.scenario}</span>
                      <span className="muted small">練習になること: {p.focus}</span>
                      {best.has(p.id) && <span className="best">最高 <span className="best-score">{best.get(p.id)}点</span></span>}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </main>
      )}
      {/* アイコンの利用条件（CC BY-ND 2.0）で必要な出典表示。消さないこと */}
      <footer className="credits">
        アイコン: <a href="https://github.com/awslabs/aws-icons-for-plantuml/tree/v23.1" target="_blank" rel="noreferrer">AWS Icons for PlantUML v23.1</a>
        {' '}© Amazon.com, Inc. or its affiliates（
        <a href="https://creativecommons.org/licenses/by-nd/2.0/" target="_blank" rel="noreferrer license">CC BY-ND 2.0</a>
        、改変なし）。このアプリは個人が開発したもので、AWS による提供・承認・後援を受けたものではありません。
        AWS、Amazon Web Services は、Amazon.com, Inc. またはその関連会社の商標です。
        {' '}<a href="#/about">このアプリについて（保存する情報と使い道）</a>
      </footer>
    </div>
  );
}

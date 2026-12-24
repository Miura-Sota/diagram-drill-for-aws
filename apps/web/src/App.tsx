import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PROBLEMS, findProblem, toPracticeProblem } from '@dojo/shared';
import { About } from './components/About';
import { Account } from './components/Account';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CustomProblemForm } from './components/CustomProblemForm';
import { loadCustomProblems } from './customProblems';
import { useBestScores } from './hooks';
import { Practice } from './components/Practice';

/** 難易度ごとにまとめる。お題のない難易度は出さない */
const LEVELS = [1, 2, 3]
  .map((difficulty) => ({ difficulty, problems: PROBLEMS.filter((p) => p.difficulty === difficulty) }))
  .filter((l) => l.problems.length > 0);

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

export function App() {
  const hash = useHash();
  // 自分のお題。作る・直す・消すと画面が移るので、移るたびに読み直す
  const custom = useMemo(loadCustomProblems, [hash]);
  const [, myId, edit] = /^#\/my\/([^/]+)(\/edit)?$/.exec(hash) ?? [];
  const mine = custom.find((p) => p.id === myId);
  const editing = hash === '#/new' || Boolean(mine && edit);
  const problem = mine ? toPracticeProblem(mine) : hash.startsWith('#/p/') ? findProblem(safeDecode(hash.slice(4))) : undefined;
  // 一覧に最高点を出す（ログイン中のみ）。問題画面から戻ったときに読み直す
  const about = hash === '#/about';
  const best = useBestScores(!problem && !about && !editing);

  return (
    <div className="app">
      <header className="topbar">
        <a href="#/" className="brand">構成図ドリル for AWS</a>
        <Account />
      </header>
      {editing ? (
        <CustomProblemForm key={hash} problem={mine} />
      ) : problem ? (
        <ErrorBoundary key={problem.id}>
          <Practice problem={problem} />
        </ErrorBoundary>
      ) : about ? (
        <About />
      ) : (
        <main className="list">
          <div className="list-head">
            <h1>AWS構成図のお題 {PROBLEMS.length}問</h1>
            <p className="muted">要件を読んで構成図を描くと、お題ごとのチェック項目で採点します。難易度は3段階です。</p>
            <p><a href="#/new">自分でお題を作る</a></p>
          </div>
          {custom.length > 0 && (
            <section className="level" aria-labelledby="level-custom">
              <div className="level-head">
                <h2 id="level-custom">自分のお題</h2>
                <span className="muted small">{custom.length}問</span>
              </div>
              <ul className="problem-list">
                {custom.map((p) => (
                  <li key={p.id}>
                    <a href={`#/my/${p.id}`} className="problem">
                      <span className="problem-title">{p.title}</span>
                      <span className="muted">{p.scenario || p.requirements.join('、')}</span>
                      <span className="muted small">要件{p.requirements.length}つ、チェック{p.checks.length}項目</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {LEVELS.map(({ difficulty, problems }) => (
            <section key={difficulty} className="level" aria-labelledby={`level-${difficulty}`}>
              <div className="level-head">
                <h2 id={`level-${difficulty}`}>難易度{difficulty}</h2>
                <span className="muted small">{problems.length}問</span>
              </div>
              <ul className="problem-list">
                {problems.map((p) => (
                  <li key={p.id}>
                    <a href={`#/p/${p.id}`} className="problem">
                      <span className="problem-title">{p.title}</span>
                      <span className="muted">{p.scenario}</span>
                      <span className="muted small">要件{p.requirements.length}つ、チェック{p.checks.length}項目</span>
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

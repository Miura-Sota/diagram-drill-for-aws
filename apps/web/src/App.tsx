import { useEffect, useState } from 'react';
import { PROBLEMS, findProblem } from '@dojo/shared';
import { Account } from './components/Account';
import { ErrorBoundary } from './components/ErrorBoundary';
import { bestScores, useHistory } from './hooks';
import { Practice } from './components/Practice';

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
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
  const problem = hash.startsWith('#/p/') ? findProblem(safeDecode(hash.slice(4))) : undefined;
  // 一覧に最高点を出す（ログイン中のみ）。問題画面から戻ったときに読み直す
  // 最高点が古い提出から漏れないよう最大10ページ（500件）までたどる
  const history = useHistory({ active: !problem, maxPages: 10 });
  const best = bestScores(history.items);

  return (
    <div className="app">
      <header className="topbar">
        <a href="#/" className="brand">AWSダイアグラム道場</a>
        <Account />
      </header>
      {problem ? (
        <ErrorBoundary key={problem.id}>
          <Practice problem={problem} />
        </ErrorBoundary>
      ) : (
        <main className="list">
          <h1>お題を選ぶ</h1>
          <p className="muted">要件を読んで構成図を描き、チェック項目で採点します。</p>
          <ul className="problem-list">
            {[...PROBLEMS].sort((a, b) => a.difficulty - b.difficulty).map((p) => (
              <li key={p.id}>
                <a href={`#/p/${p.id}`} className="problem-card">
                  <span className="stars">{'★'.repeat(p.difficulty)}{'☆'.repeat(3 - p.difficulty)}</span>
                  <strong>
                    {p.title}
                    {best.has(p.id) && <span className="best">最高 {best.get(p.id)}点</span>}
                  </strong>
                  <span className="muted">{p.scenario}</span>
                </a>
              </li>
            ))}
          </ul>
        </main>
      )}
    </div>
  );
}

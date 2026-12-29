import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CUSTOM_MAX, PROBLEMS, findProblem, toPracticeProblem } from '@dojo/shared';
import { About } from './components/About';
import { Account } from './components/Account';
import { AccountPage } from './components/AccountPage';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CustomProblemForm } from './components/CustomProblemForm';
import { useBestScores, useLikelySignedIn, useOwner } from './hooks';
import { sendLeft } from './drafts';
import { useSession } from './session';
import { Filters } from './components/Filters';
import { Practice } from './components/Practice';
import { Terms } from './components/Terms';
import { filterProblems, LEVELS, parseFilter, searchOf } from './filter';
import { hasStarted, read, readBests, write } from './storage';
import { fullTitle, pagesOf, problemPath } from './pages';
import { replaceSearch, usePath, useSearch } from './router';
import { ICON_CREDIT } from './serviceIcons';
import { useCustomProblems, type CustomProblems } from './useCustomProblems';

/** 初めての人にすすめるお題。いちばん易しい難易度の先頭 */
const FIRST = PROBLEMS.find((p) => p.difficulty === LEVELS[0])!;

/**
 * 一覧に出す最高点。アカウントの点数を出し、ログイン前にこのブラウザで取った点のほうが高ければ、アカウントには無い点（unsaved）として出す。
 * アカウントの記録は書き換えない。account が null（まだ分からない・読めなかった）の間は、違うかもしれない点数を出さない
 */
export function bestOf(id: string, signedIn: boolean, account: Map<string, number> | null, local: Map<string, number>): { score: number; unsaved: boolean } | null {
  if (signedIn && !account) return null;
  const saved = signedIn ? account?.get(id) : undefined;
  const here = local.get(id);
  if (here !== undefined && here > (saved ?? -1)) return { score: here, unsaved: signedIn };
  return saved === undefined ? null : { score: saved, unsaved: false };
}

/** 自分のお題のまとまりの高さ（px）。次に開いたとき、読み込むまで同じ場所を空けておく */
const MINE_HEIGHT = 'dojo:mine-height';
const parseHeight = (v: unknown) => (typeof v === 'number' && v > 0 ? v : null);

const PAGES = pagesOf(PROBLEMS);

/** 画面が切り替わったら、上から見せて、題名と正式なURLをその画面のものにする（スマホの「共有」は、正式なURLを渡すことがある） */
function useScreen(path: string, title: string) {
  // 読み込み直さない切り替えでは位置が変わらないので、下まで読んだ一覧から開くと、お題の途中から表示されてしまう
  const shown = useRef(path);
  useLayoutEffect(() => {
    if (shown.current === path) return;
    shown.current = path;
    window.scrollTo(0, 0);
  }, [path]);
  useEffect(() => {
    document.title = fullTitle(title);
  }, [title]);
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (link) link.href = new URL(path, link.href).href;
  }, [path]);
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
  const path = usePath();
  const [, myId, edit] = /^\/my\/([^/]+)(\/edit)?$/.exec(path) ?? [];
  const about = path === '/about';
  const terms = path === '/terms';
  const account = path === '/account';
  const official = path.startsWith('/p/') ? findProblem(safeDecode(path.slice(3))) : undefined;
  const custom = useCustomProblems(path, !myId && !about && !terms && !account && !official && path !== '/new');
  const mine = custom.items.find((p) => p.id === myId);
  const editing = path === '/new' || Boolean(mine && edit);
  const problem = mine ? toPracticeProblem(mine) : official;
  // アカウントのお題は、読み込むまで中身が分からない。一覧に戻さずに待つ
  const waiting = Boolean(myId && !mine) && (custom.loading || custom.failed);
  const onList = !problem && !about && !terms && !account && !editing && !waiting;
  useScreen(path, mine?.title ?? (PAGES.find((p) => p.path === path) ?? PAGES[0]).title);
  // 一覧に出す最高点と、解き始めたことがあるか。問題画面から戻ったときに読み直す
  const { scores: saved, failed: savedFailed } = useBestScores(onList);
  const owner = useOwner();
  const [local, started] = useMemo(() => [readBests(PROBLEMS.map((p) => p.id)), hasStarted(owner)] as const, [onList, owner]);
  // アカウントに送れずに残っていた図を、一覧を開いたときに送る
  const session = useSession();
  const api = session.status === 'ready' && session.user ? session.api : null;
  useEffect(() => {
    if (!onList || !api || !owner) return;
    let active = true;
    void sendLeft(api, owner, () => active);
    return () => {
      active = false;
    };
  }, [onList, api, owner]);

  // 最高点と自分のお題は、一覧より遅れて届く。先に場所を空けておき、押そうとした行を動かさない
  const signedIn = useLikelySignedIn();
  // まだ1問も解き始めていない人にだけ、最初の1問を案内する
  const beginner = !started && !(signedIn && saved && saved.size > 0);
  // URLの条件で絞る。点数が分からない間は、出したお題があとから消えないよう、「まだ解いていないもの」を出さずに待つ
  const filter = parseFilter(useSearch());
  const scoresUnknown = signedIn && !saved;
  const waitingScores = filter.unsolved && scoresUnknown && !savedFailed;
  const shown = waitingScores ? [] : filterProblems(PROBLEMS, scoresUnknown ? { ...filter, unsolved: false } : filter, (id) => bestOf(id, signedIn, saved, local) !== null);
  const levels = LEVELS.map((difficulty) => ({ difficulty, problems: shown.filter((p) => p.difficulty === difficulty) })).filter((l) => l.problems.length > 0);
  const hasMine = custom.items.length > 0 || custom.failed;
  const space = custom.loading && signedIn && !hasMine ? read(MINE_HEIGHT, parseHeight) : null;
  const mineRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (onList && signedIn && !custom.loading) write(MINE_HEIGHT, mineRef.current?.offsetHeight ?? 0);
  }, [onList, signedIn, custom.loading, custom.failed, custom.items.length]);

  return (
    <div className="app">
      <header className="topbar">
        <a href="/" className="brand">構成図ドリル for AWS</a>
        <Account />
      </header>
      {editing ? (
        <CustomProblemForm key={path} problem={mine} store={custom} />
      ) : problem ? (
        <ErrorBoundary key={problem.id}>
          <Practice problem={problem} />
        </ErrorBoundary>
      ) : about ? (
        <About />
      ) : terms ? (
        <Terms />
      ) : account ? (
        <AccountPage />
      ) : waiting ? (
        <main className="list">
          <CustomStatus custom={custom} />
          <p><a href="/">お題の一覧へ戻る</a></p>
        </main>
      ) : (
        <main className="list">
          <div className="list-head">
            <h1>AWS構成図のお題 {PROBLEMS.length}問</h1>
            <p className="muted">要件を読んで構成図を描くと、お題ごとのチェック項目で採点します。難易度は3段階です。</p>
            {beginner && (
              // ログイン中は、アカウントに記録が無いと分かるまで場所だけを空けておく
              <div className="first" style={{ visibility: signedIn && !saved ? 'hidden' : undefined }}>
                <a href={problemPath(FIRST.id)} className="button primary">最初の1問を解く</a>
                <span className="muted small">{FIRST.title}（アイコン{FIRST.modelAnswer.nodes.length}つと矢印{FIRST.modelAnswer.edges.length}本ほど）。{!signedIn && '登録はいりません。'}</span>
              </div>
            )}
            <p><a href="/new">自分でお題を作る</a></p>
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
                      <a href={`/my/${p.id}`} className="problem">
                        <span className="problem-title">{p.title}</span>
                        <span className="muted">{p.scenario || p.requirements.join('、')}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          )}
          <Filters
            filter={filter}
            onChange={(f) => replaceSearch(searchOf(f))}
            count={waitingScores ? null : shown.length}
            scoresFailed={filter.unsolved && scoresUnknown && savedFailed}
          />
          {levels.map(({ difficulty, problems }) => (
            <section key={difficulty} className="level" aria-labelledby={`level-${difficulty}`}>
              <div className="level-head">
                <h2 id={`level-${difficulty}`}>難易度{difficulty}</h2>
                <span className="muted small">{problems.length}問</span>
              </div>
              <ul className={signedIn || local.size > 0 ? 'problem-list with-best' : 'problem-list'}>
                {problems.map((p) => {
                  const best = bestOf(p.id, signedIn, saved, local);
                  return (
                    <li key={p.id}>
                      <a href={problemPath(p.id)} className="problem">
                        <span className="problem-title">{p.title}</span>
                        <span className="muted">{p.scenario}</span>
                        <span className="muted small">練習になること: {p.focus}</span>
                        {best && <span className="best">{best.unsaved ? '未保存' : '最高'} <span className="best-score">{best.score}点</span></span>}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </main>
      )}
      {/* アイコンの利用条件（CC BY-ND 2.0）で必要な出典表示。消さないこと */}
      <footer className="credits">
        アイコン: <a href={ICON_CREDIT.url} target="_blank" rel="noreferrer">{ICON_CREDIT.title}</a>
        {' '}© {ICON_CREDIT.owner}（
        <a href={ICON_CREDIT.licenseUrl} target="_blank" rel="noreferrer license">{ICON_CREDIT.license}</a>
        、改変なし）。このアプリは個人が開発したもので、AWS による提供・承認・後援を受けたものではありません。
        AWS、Amazon Web Services は、Amazon.com, Inc. またはその関連会社の商標です。
        {' '}<a href="/about">このアプリについて（保存する情報と使い道）</a>
        {' '}<a href="/terms">利用規約</a>
      </footer>
    </div>
  );
}

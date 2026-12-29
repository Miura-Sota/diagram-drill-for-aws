import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Diagram, PracticeProblem, Problem, ScoreResult } from '@dojo/shared';
import { ACCOUNT_LEAVING, scoreDiagram } from '@dojo/shared';
import { ApiError } from '../api';
import { countOnce } from '../counts';
import { DraftFile, hasOwn } from '../drafts';
import { useHistory, useLikelySignedIn, useOwner, useReviewQuota, useWide } from '../hooks';
import { useSession } from '../session';
import { openDraft, sameContent, saveBest } from '../storage';
import { AiReview } from './AiReview';
import { DraftNotice } from './DraftNotice';
import { Editor } from './Editor';
import { History } from './History';
import { Reasons } from './Reasons';
import { Result } from './Result';
import { SavePicture } from './SavePicture';
import { edit, redo, startSteps, undo } from './undo';

type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'leaving';

const BLANK: Diagram = { nodes: [], edges: [] };

/**
 * ログアウトしたり人が変わったりしたら、前の人の図と答えを画面に残さないよう作り直す。
 * 描いている途中でログインしたときは、図・採点の結果・書いた答えをそのまま使う（その人の図がこのブラウザに残っていれば、作り直して選んでもらう）
 */
export function Practice({ problem }: { problem: Problem | PracticeProblem }) {
  const owner = useOwner(problem.id);
  const [shown, setShown] = useState({ owner, times: 0 });
  if (shown.owner !== owner) {
    const keep = shown.owner === null && owner !== null && !hasOwn(problem.id, owner);
    setShown({ owner, times: keep ? shown.times : shown.times + 1 });
  }
  return <PracticeOf key={shown.times} problem={problem} owner={owner} />;
}

function PracticeOf({ problem, owner }: { problem: Problem | PracticeProblem; owner: string | null }) {
  // 自分のお題には、模範解答・理由の質問・AIレビュー・結果の保存がない
  const official = 'modelAnswer' in problem ? problem : null;
  const network = official?.network;
  const [opened] = useState(() => openDraft(problem.id, owner));
  // 元に戻すための前の図は、保存しない（開き直すと、そこから先だけを戻せる）
  const [steps, setSteps] = useState(() => startSteps(opened.diagram));
  const diagram = steps.now;
  const change = (d: Diagram, group?: string) => setSteps((s) => edit(s, d, group));
  const [previous, setPrevious] = useState(opened.previous);
  // 前回の図を開いたとき、全体が見える位置に合わせ直すために図を作り直す
  const [editorKey, setEditorKey] = useState(0);
  // 採点した図も持っておき、そのあと図が変わったかを見分ける
  const [graded, setGraded] = useState<{ result: ScoreResult; of: Diagram } | null>(null);
  const [showAnswer, setShowAnswer] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const resultRef = useRef<HTMLElement>(null);
  const session = useSession();
  const signedIn = session.status === 'ready' && Boolean(session.user);
  // ログインを確かめている間に採点しても、ログイン中の人の点をブラウザに残さないため
  const likelySignedIn = useLikelySignedIn();
  const history = useHistory(problem.id, Boolean(official));
  const quota = useReviewQuota(Boolean(official));

  // 図の保存（drafts.ts）。まずブラウザに残し、ログイン中はアカウントとも合わせる
  const [file] = useState(() => new DraftFile(problem.id, owner));
  const [, redraw] = useState(0);
  // 開いただけの図は保存しない。採点が済んだ図を、白紙で上書きしないため
  const kept = useRef(diagram);
  // 下の connect が取り込む図より先に動かす。あとから動くと、取り込んだ図を開いたときの白紙で上書きする
  const rendered = useRef(diagram);
  useLayoutEffect(() => {
    if (rendered.current === diagram) return;
    rendered.current = diagram;
    if (kept.current === diagram) return;
    kept.current = diagram;
    file.set(diagram);
  }, [file, diagram]);
  file.onChange = () => redraw((n) => n + 1);
  file.onTake = (d) => {
    // 開いたときと同じく、採点が済んだままの図は白紙から始める。すでに図が出ていれば、白紙に戻さずに替える
    const next = d.graded && kept.current.nodes.length === 0 ? BLANK : d.diagram;
    kept.current = next;
    setSteps(startSteps(next));
    if (d.graded) setPrevious(d.diagram);
    setEditorKey((k) => k + 1);
  };
  const choose = (which: 'mine' | 'other') => {
    const { other } = file;
    file.choose(which);
    if (which === 'mine' || !other) return;
    // 選んだあとでも、「元に戻す」で前の図に戻せる
    kept.current = other.diagram;
    change(other.diagram);
    if (other.graded) setPrevious(other.diagram);
    setEditorKey((k) => k + 1);
  };
  const api = session.status === 'ready' && session.user ? session.api : null;
  // 画面を出す前に、ログインする前の図を引き継ぐ
  useLayoutEffect(() => {
    if (api && owner) file.connect(api, owner);
  }, [file, api, owner]);
  // 間引いている間に画面を離れても最後の変更を失わないよう、離れるときにも保存する。スマホでは、閉じる前に裏に回ったことだけが分かる
  useEffect(() => {
    const leave = () => {
      file.flush();
      void file.send();
    };
    const onVisible = () => (document.visibilityState === 'hidden' ? leave() : file.recheck());
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', onVisible);
      file.close();
    };
  }, [file]);

  // 図を直しても、採点の結果は残す（理由を読みながら直せるように）。最初からやり直すときだけ消す。消した図は「元に戻す」で戻せるが、結果は戻らない
  const attempt = useRef(0);
  const startOver = () => {
    attempt.current++;
    change({ nodes: [], edges: [] });
    setGraded(null);
    setSaveState('idle');
  };

  // 採点はブラウザ内ですぐ出す。点数は、ログイン中なら提出としてアカウントに（サーバーでも同じロジックで再採点）、していなければブラウザに残す
  const grade = async () => {
    const result = scoreDiagram(diagram, problem.checks);
    setGraded({ result, of: diagram });
    file.grade(diagram);
    if (diagram.nodes.length > 0) setPrevious(diagram);
    // スマホでは結果が画面の下に隠れるので、見える位置まで動かす（見えていれば動かない）
    requestAnimationFrame(() => {
      resultRef.current?.scrollTo(0, 0);
      resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    if (!official) return;
    if (!likelySignedIn) saveBest(problem.id, result.score);
    if (session.status !== 'ready' || !session.user) return;
    const mine = ++attempt.current;
    setSaveState('saving');
    try {
      await session.api.submit(problem.id, diagram);
      if (mine === attempt.current) setSaveState('saved');
      void history.reload();
    } catch (e) {
      if (mine === attempt.current) setSaveState(e instanceof ApiError && e.code === ACCOUNT_LEAVING ? 'leaving' : 'error');
    }
  };

  // お題ごとの人数（counts.ts）。自分のお題は数えない。画面を出したあとに送るので、開くことも採点も待たせない
  const countUrl = official && session.status === 'ready' ? session.apiUrl : null;
  useEffect(() => {
    if (countUrl) countOnce(countUrl, problem.id, ['opened']);
  }, [countUrl, problem.id]);
  useEffect(() => {
    if (countUrl && graded) countOnce(countUrl, problem.id, graded.result.score === 100 ? ['graded', 'perfect'] : ['graded']);
  }, [countUrl, problem.id, graded]);

  // 広い画面では図の横、狭い画面では図の下に出す
  const beside = useWide();
  const resultView = graded && (
    <Result
      result={graded.result}
      stale={!sameContent(graded.of, diagram)}
      beside={beside}
      ref={resultRef}
      note={official && session.status === 'ready' && !signedIn && <p className="muted small">点数は、このブラウザの中だけに残ります。ログインして採点すると、アカウントに保存します</p>}
    >
      {saveState === 'saving' && <p className="muted small">結果を保存しています</p>}
      {saveState === 'saved' && <p className="small" role="status">結果を保存しました</p>}
      {saveState === 'error' && <p className="error small" role="alert">結果を保存できませんでした（採点結果は表示しています）</p>}
      {saveState === 'leaving' && <p className="error small" role="alert">退会の途中なので、結果は保存していません。<a href="/account">アカウントの画面</a>で退会を終わらせてください</p>}
    </Result>
  );

  return (
    <main className="practice">
      <section className="brief">
        <h1>{problem.title}</h1>
        <div className="scenario">
          {problem.scenario && <p>{problem.scenario}</p>}
          {!official && <p><a href={`/my/${problem.id}/edit`}>このお題を直す・消す</a></p>}
        </div>
        <div className="requirements">
          <h2>要件</h2>
          <ul>
            {problem.requirements.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      </section>

      <DraftNotice other={file.other} status={file.status} given={network?.nodes} onChoose={choose} />

      {previous && diagram.nodes.length === 0 && (
        <p className="previous">
          <button
            onClick={() => {
              change(previous);
              setEditorKey((k) => k + 1);
            }}
          >
            前回の図を開く
          </button>
          <span className="muted small">前に採点した図の続きから描けます</span>
        </p>
      )}

      {network && (
        <p className="muted small">最初からある枠やアイコンは固定されています。どの枠の中に置いたかは採点しません。</p>
      )}
      <Editor
        key={editorKey}
        diagram={diagram}
        given={network?.nodes}
        onChange={change}
        history={{ undo: steps.past.at(-1), redo: steps.next[0], go: (to) => setSteps(to === 'undo' ? undo : redo) }}
        palette={problem.palette}
        side={beside ? resultView : null}
      />

      <div className="actions">
        <button className="primary" onClick={grade} disabled={saveState === 'saving'}>採点する</button>
        {official && <button onClick={() => setShowAnswer((v) => !v)}>{showAnswer ? '模範解答を閉じる' : '模範解答を見る'}</button>}
        <SavePicture diagram={diagram} title={problem.title} given={network?.nodes} />
        <button
          className="danger"
          onClick={() => {
            if (confirm('描いた図を消して最初からやり直しますか？')) startOver();
          }}
        >
          図を消す
        </button>
      </div>

      {!beside && resultView}

      {official && <AiReview quota={quota} problemId={problem.id} diagram={diagram} />}

      {official && showAnswer && (
        <section className="answer">
          <h2>模範解答（1パターンの例）</h2>
          <p className="muted">正解はひとつではありません。チェック項目を満たしていれば別の組み方でもOKです。</p>
          <Editor diagram={official.modelAnswer} given={network?.nodes} readOnly />
          {official.modelAnswerNote && <p><strong>補足</strong>　{official.modelAnswerNote}</p>}
        </section>
      )}
      {official && <Reasons problem={official} owner={owner} hidden={!graded} quota={quota} />}
      {history.enabled && <History items={history.items} loading={history.loading} error={history.error} />}
    </main>
  );
}

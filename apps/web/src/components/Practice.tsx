import { useEffect, useRef, useState } from 'react';
import type { Diagram, PracticeProblem, Problem, ScoreResult } from '@dojo/shared';
import { ACCOUNT_LEAVING, scoreDiagram } from '@dojo/shared';
import { ApiError } from '../api';
import { useHistory, useReviewQuota } from '../hooks';
import { useSession } from '../session';
import { openDraft, saveDraft, saveGraded } from '../storage';
import { AiReview } from './AiReview';
import { Editor } from './Editor';
import { History } from './History';
import { Reasons } from './Reasons';

type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'leaving';

export function Practice({ problem }: { problem: Problem | PracticeProblem }) {
  // 自分のお題には、模範解答・理由の質問・AIレビュー・結果の保存がない
  const official = 'modelAnswer' in problem ? problem : null;
  const [opened] = useState(() => openDraft(problem.id));
  const [diagram, setDiagram] = useState<Diagram>(opened.diagram);
  const [previous, setPrevious] = useState(opened.previous);
  // 前回の図を開いたとき、全体が見える位置に合わせ直すために図を作り直す
  const [editorKey, setEditorKey] = useState(0);
  const [result, setResult] = useState<ScoreResult | null>(null);
  const [showAnswer, setShowAnswer] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const resultRef = useRef<HTMLElement>(null);
  const session = useSession();
  const signedIn = session.status === 'ready' && Boolean(session.user);
  const history = useHistory(problem.id, Boolean(official));
  const quota = useReviewQuota(Boolean(official));

  // ドラッグ中は毎フレーム変わるので、止まってから保存する
  const latest = useRef(diagram);
  latest.current = diagram;
  useEffect(() => {
    const t = setTimeout(() => saveDraft(problem.id, diagram), 300);
    return () => clearTimeout(t);
  }, [problem.id, diagram]);
  // 間引いている間に画面を離れても最後の変更を失わないよう、離れるときにも保存する
  useEffect(() => {
    const flush = () => saveDraft(problem.id, latest.current);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [problem.id]);

  // 保存中に図を編集したら、その保存の結果表示は捨てる（編集後に「保存しました」と出さない）
  const attempt = useRef(0);
  const onChange = (d: Diagram) => {
    attempt.current++;
    setDiagram(d);
    setResult(null);
    setSaveState('idle');
  };

  // 採点はブラウザ内ですぐ出す。ログイン中なら提出として保存する（サーバーでも同じロジックで再採点）
  const grade = async () => {
    setResult(scoreDiagram(diagram, problem.checks));
    saveGraded(problem.id, diagram);
    if (diagram.nodes.length > 0) setPrevious(diagram);
    // スマホでは結果が画面の下に隠れるので、見える位置まで動かす（見えていれば動かない）
    requestAnimationFrame(() => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    if (!official || session.status !== 'ready' || !session.user) return;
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

  return (
    <main className="practice">
      <section className="brief">
        <h1>{problem.title}</h1>
        <div className="scenario">
          {problem.scenario && <p>{problem.scenario}</p>}
          {!official && <p><a href={`#/my/${problem.id}/edit`}>このお題を直す・消す</a></p>}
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

      {previous && diagram.nodes.length === 0 && (
        <p className="previous">
          <button
            onClick={() => {
              onChange(previous);
              setEditorKey((k) => k + 1);
            }}
          >
            前回の図を開く
          </button>
          <span className="muted small">前に採点した図の続きから描けます</span>
        </p>
      )}

      <Editor key={editorKey} diagram={diagram} onChange={onChange} palette={problem.palette} />

      <div className="actions">
        <button className="primary" onClick={grade} disabled={saveState === 'saving'}>採点する</button>
        {official && <button onClick={() => setShowAnswer((v) => !v)}>{showAnswer ? '模範解答を閉じる' : '模範解答を見る'}</button>}
        <button
          className="danger"
          onClick={() => {
            if (confirm('描いた図を消して最初からやり直しますか？')) onChange({ nodes: [], edges: [] });
          }}
        >
          リセット
        </button>
      </div>

      {result && (
        <section className="result" ref={resultRef}>
          <h2>採点結果</h2>
          <p className="score">
            <span className="score-value"><b>{result.score}</b>点</span>
            <span>
              {result.passed === result.total ? `${result.total}項目すべてを満たしています` : `${result.total}項目のうち${result.passed}項目を満たしています`}
            </span>
          </p>
          {saveState === 'saving' && <p className="muted small">結果を保存しています…</p>}
          {saveState === 'saved' && <p className="small" role="status">結果を保存しました</p>}
          {saveState === 'error' && <p className="error small" role="alert">結果を保存できませんでした（採点結果は表示しています）</p>}
          {saveState === 'leaving' && <p className="error small" role="alert">退会の途中なので、結果は保存していません。<a href="#/account">アカウントの画面</a>で退会を終わらせてください</p>}
          {official && session.status === 'ready' && !signedIn && <p className="muted small">ログインすると採点結果が保存されます</p>}
          <div className="checks">
            <CheckGroup title="足りない項目" results={result.results.filter((r) => !r.passed)} />
            <CheckGroup title="満たした項目" results={result.results.filter((r) => r.passed)} />
          </div>
        </section>
      )}

      {official && <AiReview quota={quota} problemId={problem.id} diagram={diagram} />}

      {official && showAnswer && (
        <section className="answer">
          <h2>模範解答（1パターンの例）</h2>
          <p className="muted">正解はひとつではありません。チェック項目を満たしていれば別の組み方でもOKです。</p>
          <Editor diagram={official.modelAnswer} readOnly />
          {official.modelAnswerNote && <p><strong>補足</strong>　{official.modelAnswerNote}</p>}
        </section>
      )}
      {official && <Reasons problem={official} hidden={!result} quota={quota} />}
      {history.enabled && <History items={history.items} loading={history.loading} error={history.error} />}
    </main>
  );
}

/** 採点した項目のまとまり。足りない項目を先に読めるよう、満たした項目と分けて出す */
function CheckGroup({ title, results }: { title: string; results: ScoreResult['results'] }) {
  if (results.length === 0) return null;
  return (
    <div>
      <h3>{title}（{results.length}）</h3>
      <ul className="checklist">
        {results.map((r) => (
          <li key={r.id} className={r.passed ? 'ok' : 'ng'}>
            <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d={r.passed ? 'M5 12.5l4.5 4.5L19 7.5' : 'M6.5 6.5l11 11M17.5 6.5l-11 11'} />
            </svg>
            <span>
              {r.label}
              {r.hint && <span className="hint">{r.hint}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

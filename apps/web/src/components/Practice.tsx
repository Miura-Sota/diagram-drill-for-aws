import { useEffect, useRef, useState } from 'react';
import type { Diagram, Problem, ScoreResult } from '@dojo/shared';
import { scoreProblem } from '@dojo/shared';
import { useHistory } from '../hooks';
import { useSession } from '../session';
import { openDraft, saveDraft, saveGraded } from '../storage';
import { AiReview } from './AiReview';
import { Editor } from './Editor';
import { History } from './History';

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export function Practice({ problem }: { problem: Problem }) {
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
  const history = useHistory(problem.id);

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
    setResult(scoreProblem(diagram, problem));
    saveGraded(problem.id, diagram);
    if (diagram.nodes.length > 0) setPrevious(diagram);
    // スマホでは結果が画面の下に隠れるので、見える位置まで動かす（見えていれば動かない）
    requestAnimationFrame(() => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    if (session.status !== 'ready' || !session.user) return;
    const mine = ++attempt.current;
    setSaveState('saving');
    try {
      await session.api.submit(problem.id, diagram);
      if (mine === attempt.current) setSaveState('saved');
      void history.reload();
    } catch {
      if (mine === attempt.current) setSaveState('error');
    }
  };

  return (
    <main className="practice">
      <section className="brief">
        <h2>{problem.title}</h2>
        <p>{problem.scenario}</p>
        <h4>要件</h4>
        <ul>
          {problem.requirements.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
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
        <button onClick={() => setShowAnswer((v) => !v)}>{showAnswer ? '模範解答を閉じる' : '模範解答を見る'}</button>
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
          <h3>
            {result.score}点 <span className="muted">（{result.passed} / {result.total} 項目）</span>
          </h3>
          {saveState === 'saving' && <p className="muted small">結果を保存しています…</p>}
          {saveState === 'saved' && <p className="info small" role="status">結果を保存しました</p>}
          {saveState === 'error' && <p className="error small" role="alert">結果を保存できませんでした（採点結果は表示しています）</p>}
          {session.status === 'ready' && !signedIn && <p className="muted small">ログインすると採点結果が保存されます</p>}
          <ul className="checklist">
            {result.results.map((r) => (
              <li key={r.id} className={r.passed ? 'ok' : 'ng'}>
                <span className="mark">{r.passed ? '✓' : '✗'}</span>
                <span>
                  {r.label}
                  {r.hint && <small className="hint">{r.hint}</small>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <AiReview problemId={problem.id} diagram={diagram} />

      {showAnswer && (
        <section className="answer">
          <h3>模範解答（1パターンの例）</h3>
          <p className="muted">正解はひとつではありません。チェック項目を満たしていれば別の組み方でもOKです。</p>
          <Editor diagram={problem.modelAnswer} readOnly />
          {problem.modelAnswerNote && <p className="note">💡 {problem.modelAnswerNote}</p>}
        </section>
      )}
      {history.enabled && <History items={history.items} loading={history.loading} error={history.error} />}
    </main>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { Diagram, Problem, ScoreResult } from '@dojo/shared';
import { scoreProblem } from '@dojo/shared';
import { loadDraft, saveDraft } from '../storage';
import { Editor } from './Editor';

export function Practice({ problem }: { problem: Problem }) {
  const [diagram, setDiagram] = useState<Diagram>(() => loadDraft(problem.id));
  const [result, setResult] = useState<ScoreResult | null>(null);
  const [showAnswer, setShowAnswer] = useState(false);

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

  const onChange = (d: Diagram) => {
    setDiagram(d);
    setResult(null);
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

      <Editor diagram={diagram} onChange={onChange} palette={problem.palette} />

      <div className="actions">
        <button className="primary" onClick={() => setResult(scoreProblem(diagram, problem))}>採点する</button>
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
        <section className="result">
          <h3>
            {result.score}点 <span className="muted">（{result.passed} / {result.total} 項目）</span>
          </h3>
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

      {showAnswer && (
        <section className="answer">
          <h3>模範解答（1パターンの例）</h3>
          <p className="muted">正解はひとつではありません。チェック項目を満たしていれば別の組み方でもOKです。</p>
          <Editor diagram={problem.modelAnswer} readOnly />
          {problem.modelAnswerNote && <p className="note">💡 {problem.modelAnswerNote}</p>}
        </section>
      )}
    </main>
  );
}

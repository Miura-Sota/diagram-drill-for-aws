import type { ReactNode, Ref } from 'react';
import type { ScoreResult } from '@dojo/shared';

interface Props {
  result: ScoreResult;
  /** 採点のあとに図が変わっている。結果は消さず、前のものだと分かるように出す */
  stale: boolean;
  /** 図の横の欄の中に出しているとき。長い結果は欄の中で動かして読むので、キーボードでも動かせるようにする */
  beside: boolean;
  ref?: Ref<HTMLElement>;
  /** 保存の様子など。点数のすぐ下に出す */
  children?: ReactNode;
  /** 急がない案内。足りない項目を先に読めるよう、いちばん下に出す */
  note?: ReactNode;
}

/** 採点の結果。理由を読みながら図を直せるよう、直し始めても残す */
export function Result({ result, stale, beside, ref, children, note }: Props) {
  const { score, passed, total, results } = result;
  return (
    <section className={stale ? 'result stale' : 'result'} ref={ref} aria-labelledby="result-title" tabIndex={beside ? 0 : undefined}>
      <h2 id="result-title">{stale ? '前の採点結果' : '採点結果'}</h2>
      <p className="score">
        <span className="score-value"><b>{score}</b>点</span>
        {/* 同じ場所の文を替えるだけにして、読んでいる理由の位置を動かさない */}
        <span role="status">
          {stale ? 'もう一度採点すると変わります' : passed === total ? `${total}項目すべてを満たしています` : `${total}項目のうち${passed}項目を満たしています`}
        </span>
      </p>
      {children}
      <div className="checks">
        <CheckGroup title="足りない項目" results={results.filter((r) => !r.passed)} />
        <CheckGroup title="満たした項目" results={results.filter((r) => r.passed)} />
      </div>
      {note}
    </section>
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

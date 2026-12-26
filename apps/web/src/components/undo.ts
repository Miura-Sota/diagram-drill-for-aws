import type { Diagram } from '@dojo/shared';

// 「元に戻す」「やり直す」の計算。画面に触らない関数だけを置く（テストしやすいように）

/** 図と、その前後の図。ひと続きの操作（1回のドラッグなど）は group が同じで、1手にまとめる */
export interface Steps {
  past: Diagram[];
  now: Diagram;
  /** 元に戻した図。近いものが先頭 */
  next: Diagram[];
  group?: string;
}

/** 戻せる手の数。変わっていないアイコンは前の図と共有するので、これだけ持っても重くない */
export const MAX_STEPS = 100;

export const startSteps = (now: Diagram): Steps => ({ past: [], now, next: [] });

/** 図を変える。何も変わらない操作は1手に数えない（戻しても何も起きない手を作らないため） */
export function edit(s: Steps, d: Diagram, group?: string): Steps {
  if (JSON.stringify(s.now) === JSON.stringify(d)) return s;
  if (group && group === s.group) return { ...s, now: d };
  return { past: [...s.past, s.now].slice(-MAX_STEPS), now: d, next: [], group };
}

export function undo(s: Steps): Steps {
  const now = s.past.at(-1);
  return now ? { past: s.past.slice(0, -1), now, next: [s.now, ...s.next] } : s;
}

export function redo(s: Steps): Steps {
  const [now, ...next] = s.next;
  return now ? { past: [...s.past, s.now], now, next } : s;
}

/** to にしたときに、位置や設定が変わるか現れるアイコンと、現れる矢印の両端。画面の外にあれば、見えるようにするために使う */
export function changedNodes(from: Diagram, to: Diagram) {
  const ends = new Set(to.edges.filter((e) => !from.edges.includes(e)).flatMap((e) => [e.from, e.to]));
  return to.nodes.filter((n) => !from.nodes.includes(n) || ends.has(n.id));
}

/** Ctrl+Z（Mac は Command+Z）なら 'undo'、Shift を足すか Ctrl+Y なら 'redo' */
export function undoKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): 'undo' | 'redo' | null {
  if (e.altKey || !(e.ctrlKey || e.metaKey)) return null;
  const key = e.key.toLowerCase();
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
  // Mac の Command+Y は、ブラウザの履歴を開くキーなので使わない
  return key === 'y' && e.ctrlKey && !e.shiftKey ? 'redo' : null;
}

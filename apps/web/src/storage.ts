import { normalizeDiagram, type Diagram } from '@dojo/shared';

/** 描いている途中の図 */
const draftKey = (problemId: string) => `dojo:draft:${problemId}`;
/** 最後に採点した図 */
const gradedKey = (problemId: string) => `dojo:graded:${problemId}`;

function read(key: string): Diagram | null {
  try {
    const raw = localStorage.getItem(key);
    // 形が壊れた・古い形式のものは捨てる
    return raw ? normalizeDiagram(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** 容量切れなどで保存できなくても、採点や提出は止めない */
function write(key: string, d: Diagram) {
  try {
    localStorage.setItem(key, JSON.stringify(d));
  } catch {
    /* 次に開いたとき続きから描けないだけ */
  }
}

/** 位置と大きさを除いた中身。採点後にアイコンを動かしただけなら「同じ図」とみなす */
const content = (d: Diagram) =>
  JSON.stringify([d.nodes.map((n) => [n.id, n.serviceId, Object.keys(n.options ?? {})]), d.edges.map((e) => [e.from, e.to])]);

/**
 * お題を開いたときの図。採点が済んだままの図なら白紙から始め、previous で前回の図を呼び出せるようにする。
 * 採点前や、採点後に描き直している途中の図は、そのまま続きから開く
 */
export function openDraft(problemId: string): { diagram: Diagram; previous: Diagram | null } {
  const draft = read(draftKey(problemId)) ?? { nodes: [], edges: [] };
  const previous = read(gradedKey(problemId));
  const graded = previous !== null && content(draft) === content(previous);
  return { diagram: graded ? { nodes: [], edges: [] } : draft, previous };
}

export function saveDraft(problemId: string, d: Diagram) {
  write(draftKey(problemId), d);
}

/** 採点した図を覚える。白紙の採点では、前回の図を消さない */
export function saveGraded(problemId: string, d: Diagram) {
  if (d.nodes.length > 0) write(gradedKey(problemId), d);
}

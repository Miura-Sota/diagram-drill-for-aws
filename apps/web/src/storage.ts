import { normalizeDiagram, type Diagram } from '@dojo/shared';

const key = (problemId: string) => `dojo:draft:${problemId}`;

export function loadDraft(problemId: string): Diagram {
  try {
    const raw = localStorage.getItem(key(problemId));
    // 形が壊れた・古い形式の下書きは捨てる
    const d = raw ? normalizeDiagram(JSON.parse(raw)) : null;
    if (d) return d;
  } catch {
    /* 壊れたデータは無視 */
  }
  return { nodes: [], edges: [] };
}

export function saveDraft(problemId: string, d: Diagram) {
  localStorage.setItem(key(problemId), JSON.stringify(d));
}

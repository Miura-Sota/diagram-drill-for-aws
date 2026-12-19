import type { Diagram } from '@dojo/shared';

const key = (problemId: string) => `dojo:draft:${problemId}`;

export function loadDraft(problemId: string): Diagram {
  try {
    const raw = localStorage.getItem(key(problemId));
    if (raw) return JSON.parse(raw) as Diagram;
  } catch {
    /* 壊れたデータは無視 */
  }
  return { nodes: [], edges: [] };
}

export function saveDraft(problemId: string, d: Diagram) {
  localStorage.setItem(key(problemId), JSON.stringify(d));
}

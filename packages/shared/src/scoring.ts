import { SERVICE_MAP } from './services';
import type { Check, CheckRule, Diagram, DiagramNode, NodeSelector, Problem, ScoreResult } from './types';

function matches(node: DiagramNode, sel: NodeSelector): boolean {
  if ('service' in sel) return node.serviceId === sel.service;
  return SERVICE_MAP[node.serviceId]?.roles.includes(sel.role) ?? false;
}

function adjacency(d: Diagram): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  for (const n of d.nodes) adj.set(n.id, []);
  for (const e of d.edges) adj.get(e.from)?.push(e.to);
  return adj;
}

/**
 * from→to へ有向辺をたどれるか。via は順番に経由する必要がある。
 * 状態 (ノード, 経由済み数) でBFSするので、間に何が挟まっていてもよい。
 */
function hasPath(d: Diagram, from: NodeSelector, to: NodeSelector, via: NodeSelector[] = []): boolean {
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const adj = adjacency(d);
  const advance = (nodeId: string, k: number) => {
    let i = k;
    while (i < via.length && matches(byId.get(nodeId)!, via[i])) i++;
    return i;
  };
  const queue: [string, number][] = [];
  const seen = new Set<string>();
  for (const n of d.nodes) {
    if (!matches(n, from)) continue;
    // 始点自身は via に数えない（例: CloudFront→…→S3 で cache 経由を始点で満たさない）
    queue.push([n.id, 0]);
    seen.add(`${n.id}|0`);
  }
  while (queue.length) {
    const [id, k] = queue.shift()!;
    for (const next of adj.get(id) ?? []) {
      const nk = advance(next, k);
      const node = byId.get(next)!;
      if (nk === via.length && matches(node, to)) return true;
      const key = `${next}|${nk}`;
      if (!seen.has(key)) {
        seen.add(key);
        queue.push([next, nk]);
      }
    }
  }
  return false;
}

export function evaluateRule(d: Diagram, rule: CheckRule): boolean {
  switch (rule.type) {
    case 'exists':
      return d.nodes.filter((n) => matches(n, rule.target)).length >= (rule.min ?? 1);
    case 'option':
      return d.nodes.some((n) => matches(n, rule.target) && n.options[rule.option]);
    case 'path':
      return hasPath(d, rule.from, rule.to, rule.via);
    case 'noDirectEdge': {
      const byId = new Map(d.nodes.map((n) => [n.id, n]));
      return !d.edges.some((e) => {
        const a = byId.get(e.from);
        const b = byId.get(e.to);
        return a && b && matches(a, rule.from) && matches(b, rule.to);
      });
    }
  }
}

export function scoreDiagram(d: Diagram, checks: Check[]): ScoreResult {
  const results = checks.map((c) => {
    const passed = evaluateRule(d, c.rule);
    return { id: c.id, label: c.label, passed, hint: passed ? undefined : c.hint };
  });
  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  return { score: total ? Math.round((passed / total) * 100) : 0, passed, total, results };
}

export function scoreProblem(d: Diagram, p: Problem): ScoreResult {
  return scoreDiagram(d, p.checks);
}

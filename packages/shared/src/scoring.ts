import { findService } from './services';
import type { Check, CheckRule, Diagram, DiagramNode, NodeSelector, Problem, ScoreResult } from './types';

export function matches(node: DiagramNode | undefined, sel: NodeSelector): boolean {
  if (!node) return false;
  if ('anyOf' in sel) return sel.anyOf.some((s) => matches(node, s));
  if ('service' in sel) return node.serviceId === sel.service;
  return findService(node.serviceId)?.roles.includes(sel.role) ?? false;
}

/** 存在するノード同士の矢印だけを隣接リストにする（壊れた矢印は無視） */
function graph(d: Diagram) {
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const n of d.nodes) adj.set(n.id, []);
  for (const e of d.edges) {
    if (byId.has(e.from) && byId.has(e.to)) adj.get(e.from)!.push(e.to);
  }
  return { byId, adj };
}

/** start から到達できるノードID（start 自身は、閉路で戻ってこない限り含まない） */
function reachable(adj: Map<string, string[]>, starts: string[], blocked: (id: string) => boolean = () => false) {
  const seen = new Set<string>();
  const queue = [...starts];
  while (queue.length) {
    const id = queue.shift()!;
    for (const next of adj.get(id) ?? []) {
      if (seen.has(next) || blocked(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

/**
 * from→to へ有向辺をたどれるか。via は順番に経由する必要がある。
 * - 1つのノードが満たせる via は1つだけ。始点・終点は via に数えない
 * - 始点や経由に使ったノードは終点にできない（Lambda→SQS→同じLambda の自己ループは不可）
 * 状態 (ノード, 始点, 経由に使ったノード) でBFSするので、間に何が挟まっていてもよい。
 */
export function hasPath(d: Diagram, from: NodeSelector, to: NodeSelector, via: NodeSelector[] = []): boolean {
  const { byId, adj } = graph(d);
  type State = { id: string; start: string; used: string[] };
  const queue: State[] = [];
  const seen = new Set<string>();
  const push = (s: State) => {
    const key = [s.id, s.start, ...s.used].join('|');
    if (!seen.has(key)) {
      seen.add(key);
      queue.push(s);
    }
  };
  for (const n of d.nodes) if (matches(n, from)) push({ id: n.id, start: n.id, used: [] });
  while (queue.length) {
    const { id, start, used } = queue.shift()!;
    const k = used.length;
    for (const next of adj.get(id) ?? []) {
      const node = byId.get(next);
      if (k === via.length && next !== start && !used.includes(next) && matches(node, to)) return true;
      push({ id: next, start, used });
      if (k < via.length && !used.includes(next) && matches(node, via[k])) push({ id: next, start, used: [...used, next] });
    }
  }
  return false;
}

export function evaluateRule(d: Diagram, rule: CheckRule): boolean {
  const { byId, adj } = graph(d);
  const idsOf = (sel: NodeSelector) => d.nodes.filter((n) => matches(n, sel)).map((n) => n.id);

  switch (rule.type) {
    case 'exists':
      return idsOf(rule.target).length >= (rule.min ?? 1);
    case 'option': {
      const starts = idsOf(rule.from);
      const candidates = [...new Set([...starts, ...reachable(adj, starts)])]
        .map((id) => byId.get(id)!)
        .filter((n) => matches(n, rule.target));
      const on = (n: (typeof candidates)[number]) => n.options?.[rule.option] === true;
      return rule.all ? candidates.length > 0 && candidates.every(on) : candidates.some(on);
    }
    case 'path':
      return hasPath(d, rule.from, rule.to, rule.via);
    case 'mustPass': {
      const isThrough = (id: string) => matches(byId.get(id), rule.through);
      const starts = idsOf(rule.from).filter((id) => !isThrough(id));
      const r = reachable(adj, starts, isThrough);
      return ![...r].some((id) => matches(byId.get(id), rule.to));
    }
    case 'reachableCount': {
      const r = reachable(adj, idsOf(rule.from));
      return [...r].filter((id) => matches(byId.get(id), rule.target)).length >= rule.min;
    }
    case 'noDirectEdge':
      return !d.edges.some((e) => matches(byId.get(e.from), rule.from) && matches(byId.get(e.to), rule.to));
    case 'anyOf':
      return rule.rules.some((r) => evaluateRule(d, r));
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

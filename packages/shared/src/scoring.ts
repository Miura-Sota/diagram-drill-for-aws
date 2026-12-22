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

/** 厳密な探索で調べる状態数の上限。超えたら軽い近似の探索に切り替える（大きな図でCPUを使い切らないため） */
export const PATH_STATE_BUDGET = 20000;

/**
 * from→to へ有向辺をたどれるか。via は順番に経由する必要がある。
 * - 1つのノードが満たせる via は1つだけ。始点・終点は via に数えない
 * - 始点や経由に使ったノードは終点にできない（Lambda→SQS→同じLambda の自己ループは不可）
 * 状態 (ノード, 始点, 経由に使ったノード) でBFSするので、間に何が挟まっていてもよい。
 * 衝突しうるノード（後の経由・終点の条件に合うもの）だけを覚えて状態を減らす。
 * それでも状態が PATH_STATE_BUDGET を超える巨大な図では、直前の経由ノードだけを覚える近似に切り替える。
 */
export function hasPath(d: Diagram, from: NodeSelector, to: NodeSelector, via: NodeSelector[] = []): boolean {
  const g = graph(d);
  const exact = searchPath(d, g, from, to, via, PATH_STATE_BUDGET);
  return exact ?? approxPath(d, g, from, to, via);
}

type Graph = ReturnType<typeof graph>;

function searchPath(d: Diagram, { byId, adj }: Graph, from: NodeSelector, to: NodeSelector, via: NodeSelector[], budget: number): boolean | null {
  // k 段目以降の経由・終点と衝突しうるか（覚えておく必要があるか）
  const mayConflict = (node: DiagramNode | undefined, k: number) =>
    matches(node, to) || via.slice(k).some((sel) => matches(node, sel));
  type State = { id: string; k: number; used: string[] };
  const queue: State[] = [];
  const seen = new Set<string>();
  const push = (s: State) => {
    const key = [s.id, s.k, ...s.used].join('|');
    if (!seen.has(key)) {
      seen.add(key);
      queue.push(s);
    }
  };
  for (const n of d.nodes) if (matches(n, from)) push({ id: n.id, k: 0, used: mayConflict(n, 0) ? [n.id] : [] });
  while (queue.length) {
    if (seen.size > budget) return null;
    const { id, k, used } = queue.shift()!;
    for (const next of adj.get(id) ?? []) {
      const node = byId.get(next);
      if (used.includes(next)) {
        push({ id: next, k, used });
        continue;
      }
      if (k === via.length && matches(node, to)) return true;
      push({ id: next, k, used });
      if (k < via.length && matches(node, via[k])) push({ id: next, k: k + 1, used: mayConflict(node, k + 1) ? [...used, next] : used });
    }
  }
  return false;
}

/** 近似: 状態 (ノード, 段, 直前の経由ノード)。直前の経由ノードと始点だけを終点・次の経由から除く */
function approxPath(d: Diagram, { byId, adj }: Graph, from: NodeSelector, to: NodeSelector, via: NodeSelector[]): boolean {
  type State = { id: string; k: number; last: string };
  const queue: State[] = [];
  const seen = new Set<string>();
  const push = (s: State) => {
    const key = `${s.id}|${s.k}|${s.last}`;
    if (!seen.has(key)) {
      seen.add(key);
      queue.push(s);
    }
  };
  for (const n of d.nodes) if (matches(n, from)) push({ id: n.id, k: 0, last: n.id });
  while (queue.length) {
    const { id, k, last } = queue.shift()!;
    for (const next of adj.get(id) ?? []) {
      const node = byId.get(next);
      if (k === via.length && next !== last && matches(node, to)) return true;
      push({ id: next, k, last });
      if (k < via.length && next !== last && matches(node, via[k])) push({ id: next, k: k + 1, last: next });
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

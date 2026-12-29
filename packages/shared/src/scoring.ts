import { contentsOf, frameAround, vpcAround } from './frames';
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

/** 経路探索で調べる状態数の上限。超えたら不合格として打ち切る（大きな図でCPUを使い切らないため） */
export const PATH_STATE_BUDGET = 20000;

/**
 * from→to へ有向辺をたどれるか。via は順番に経由する必要がある。
 * - 1つのノードが満たせる via は1つだけ。始点・終点は via に数えない
 * - 始点や経由に使ったノードは終点にできない（Lambda→SQS→同じLambda の自己ループは不可）
 * 状態 (ノード, 始点, 経由に使ったノード) でBFSするので、間に何が挟まっていてもよい。
 * 衝突しうるノード（後の経由・終点の条件に合うもの）だけを覚えて状態を減らす。
 * それでも状態が PATH_STATE_BUDGET を超える図は、甘い判定にならないよう不合格にする（普通の構成図では届かない）。
 */
export function hasPath(d: Diagram, from: NodeSelector, to: NodeSelector, via: NodeSelector[] = []): boolean {
  return searchPath(d, graph(d), from, to, via, PATH_STATE_BUDGET) ?? false;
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

type OptionRule = Extract<CheckRule, { type: 'option' }>;

/** option の対象になるノード。from から到達できる（または from 自身の）ものだけ */
function optionTargets(d: Diagram, rule: OptionRule): DiagramNode[] {
  const { byId, adj } = graph(d);
  const starts = d.nodes.filter((n) => matches(n, rule.from)).map((n) => n.id);
  return [...new Set([...starts, ...reachable(adj, starts)])].map((id) => byId.get(id)!).filter((n) => matches(n, rule.target));
}

/** 設定の代わりに別のアイコンで描いたもの。ほかの target からの矢印だけを受けるノード */
function optionIcons(d: Diagram, target: NodeSelector): Set<string> {
  const { byId, adj } = graph(d);
  const icons = new Set<string>();
  const others = new Set<string>();
  for (const [from, nexts] of adj) {
    for (const to of nexts) if (from !== to) (matches(byId.get(from), target) ? icons : others).add(to);
  }
  return new Set([...icons].filter((id) => !others.has(id) && matches(byId.get(id), target)));
}

const NOT_CONNECTED_HINT = '設定は入っていますが、そのサービスまで矢印がつながっていません';

type MustPassRule = Extract<CheckRule, { type: 'mustPass' }>;

/** 迂回を禁止する先まで、届いているか。届いていない図は、禁止を守ったことにしない（白紙でも合格してしまうため） */
function reaches(d: Diagram, { from, to }: MustPassRule): boolean {
  const { byId, adj } = graph(d);
  const starts = d.nodes.filter((n) => matches(n, from)).map((n) => n.id);
  return [...reachable(adj, starts)].some((id) => matches(byId.get(id), to));
}

type PlacedRule = Extract<CheckRule, { type: 'placed' }>;

/** placed で置き場所を見る相手 */
function placedTargets(d: Diagram, { target, from }: PlacedRule): DiagramNode[] {
  if (!from) return d.nodes.filter((n) => matches(n, target));
  const { byId, adj } = graph(d);
  const starts = d.nodes.filter((n) => matches(n, from)).map((n) => n.id);
  return [...reachable(adj, starts)].map((id) => byId.get(id)!).filter((n) => matches(n, target));
}

const NOT_REACHED_HINT = 'この項目で見るサービスまで、まだ矢印がつながっていません。つなぐと採点できます';

/** 入口からつながっていないかを試す、途切れた矢印の始まりの数。大きな図で採点が遅くならないよう、先頭だけを見る */
const LOOSE_START_LIMIT = 3;

/**
 * 入口からつなぐだけで合格する図なら、その途切れた矢印の始まり（どこからも矢印が来ていないアイコン）を返す。
 * 合格するかは、仮のユーザーから1本つないで採点し直して確かめる
 */
function looseStart(d: Diagram, rule: CheckRule): DiagramNode | undefined {
  const { byId, adj } = graph(d);
  const reached = new Set([...adj.values()].flat());
  const starts = d.nodes.filter((n) => !reached.has(n.id) && adj.get(n.id)!.length > 0 && !matches(n, { anyOf: [{ role: 'client' }, { role: 'device' }, { role: 'on-premises' }] }));
  let id = 'entry';
  while (byId.has(id)) id += '_';
  const nodes = [...d.nodes, { id, serviceId: 'user', x: 0, y: 0, w: 0, h: 0, options: {} }];
  return starts.slice(0, LOOSE_START_LIMIT).find((n) => evaluateRule({ nodes, edges: [...d.edges, { id, from: id, to: n.id }] }, rule));
}

/**
 * 直す場所を間違えないよう、図の状態に合わせて言い方を変える。
 * - 迂回を禁止する先や、置き場所を見る相手までまだ描いていないとき（「迂回する経路があります」では合わない）
 * - 設定は入れたのに経路がないとき（「設定が有効になっていません」では合わない）
 * - 途中からは描けていて、入口からの矢印だけがないとき（「キューが2つ以上ありません」などでは合わない）
 */
function hintFor(d: Diagram, { rule, hint }: Check): string {
  const parts = rule.type === 'allOf' ? rule.rules : [rule];
  if (parts.some((r) => r.type === 'mustPass' && !reaches(d, r))) return NOT_REACHED_HINT;
  if (parts.some((r) => r.type === 'placed' && placedTargets(d, r).length === 0 && r.from)) return NOT_REACHED_HINT;
  if (rule.type === 'option' && optionTargets(d, rule).length === 0 && d.nodes.some((n) => matches(n, rule.target) && n.options?.[rule.option] === true)) return NOT_CONNECTED_HINT;
  const start = looseStart(d, rule);
  return start ? `「${findService(start.serviceId)!.name}」から先は描けていますが、入口（ユーザーなど）から矢印がつながっていません` : hint;
}

export function evaluateRule(d: Diagram, rule: CheckRule): boolean {
  const { byId, adj } = graph(d);
  const idsOf = (sel: NodeSelector) => d.nodes.filter((n) => matches(n, sel)).map((n) => n.id);

  switch (rule.type) {
    case 'exists':
      return idsOf(rule.target).length >= (rule.min ?? 1);
    case 'option': {
      const targets = optionTargets(d, rule);
      const icons = rule.asIcon ? optionIcons(d, rule.target) : new Set<string>();
      const candidates = targets.filter((n) => !icons.has(n.id));
      const on = (n: DiagramNode) => n.options?.[rule.option] === true || (adj.get(n.id) ?? []).some((id) => icons.has(id));
      return rule.all ? candidates.length > 0 && candidates.every(on) : candidates.some(on);
    }
    case 'path':
      return hasPath(d, rule.from, rule.to, rule.via);
    case 'mustPass': {
      const isThrough = (id: string) => matches(byId.get(id), rule.through);
      const starts = idsOf(rule.from).filter((id) => !isThrough(id));
      const r = reachable(adj, starts, isThrough);
      return reaches(d, rule) && ![...r].some((id) => matches(byId.get(id), rule.to));
    }
    case 'reachableCount': {
      const { stopAt, reaches: ends = [], notReachableFrom: other } = rule;
      const forward = stopAt ? new Map([...adj].filter(([id]) => !matches(byId.get(id), stopAt))) : adj;
      const avoided = (id: string) => other?.avoiding !== undefined && matches(byId.get(id), other.avoiding);
      const reachedFrom = (starts: string[], skip: (id: string) => boolean) => reachable(adj, starts.filter((id) => !skip(id)), skip);
      const others = other ? idsOf(other.from) : [];
      const excluded = reachedFrom(others, avoided);
      // 自分から出て自分へ戻る矢印（処理から、読んだキューへ送り直すなど）は、別の所から届いたことにしない
      const fromOthers = (id: string, skip: (id: string) => boolean) => reachedFrom(others.filter((o) => o !== id), skip).has(id);
      const icons = other?.ownIcons ? optionIcons(d, rule.target) : new Set<string>();
      // 自分の専用のノードから戻ってくるだけで、ほかからは届かない
      const onlyReturns = (id: string) => {
        const own = new Set(adj.get(id)!.filter((next) => icons.has(next)));
        if (own.size === 0) return false;
        const isOwn = (n: string) => own.has(n);
        return reachable(adj, idsOf(rule.from), isOwn).has(id) && !fromOthers(id, (n) => avoided(n) || isOwn(n));
      };
      const counts = (id: string) => {
        if (!matches(byId.get(id), rule.target) || (excluded.has(id) && fromOthers(id, avoided) && !onlyReturns(id))) return false;
        if (ends.length === 0) return true;
        const next = [...reachable(adj, [id])];
        return ends.every((sel) => next.some((n) => matches(byId.get(n), sel)));
      };
      return [...reachable(forward, idsOf(rule.from))].filter(counts).length >= rule.min;
    }
    case 'noDirectEdge':
      return !d.edges.some((e) => matches(byId.get(e.from), rule.from) && matches(byId.get(e.to), rule.to));
    case 'noBypass': {
      const middles = idsOf(rule.through);
      return !d.edges.some((e) => {
        const [from, to] = [byId.get(e.from), byId.get(e.to)];
        if (!from || !to || !matches(from, rule.from) || !matches(to, rule.to)) return false;
        const [a, b] = [vpcAround(d, from), vpcAround(d, to)];
        if (a && b) return a.id !== b.id;
        // この矢印の両端を行き来する道は、through を通っても迂回にならない
        const before = reachable(adj, [from.id], (id) => id === to.id);
        return middles.some((m) => before.has(m) && reachable(adj, [m], (id) => id === from.id).has(to.id));
      });
    }
    case 'sameVpc': {
      const vpcs = [...reachable(adj, idsOf(rule.from))].map((id) => byId.get(id)!).filter((n) => matches(n, rule.target)).map((n) => vpcAround(d, n));
      return vpcs.some((vpc) => vpc && rule.with.every((sel) => contentsOf(d.nodes, vpc).some((n) => matches(n, sel))));
    }
    case 'joined': {
      const reached = rule.links.map(({ from }) => (from ? reachable(adj, idsOf(from)) : new Set<string>()));
      return idsOf(rule.target).some((id) => {
        const next = [...reachable(adj, [id])];
        return rule.links.every(({ to }, i) => reached[i]!.has(id) || (to !== undefined && next.some((n) => matches(byId.get(n), to))));
      });
    }
    case 'placed': {
      const targets = placedTargets(d, rule);
      const place = rule.in;
      return (
        targets.length > 0 &&
        targets.every((n) => {
          const frame = frameAround(d, n);
          return place === 'outside' ? !frame || matches(frame, { role: 'region' }) : matches(frame, place);
        })
      );
    }
    case 'anyOf':
      return rule.rules.some((r) => evaluateRule(d, r));
    case 'allOf':
      return rule.rules.every((r) => evaluateRule(d, r));
  }
}

export function scoreDiagram(d: Diagram, checks: Check[]): ScoreResult {
  const results = checks.map((c) => {
    const passed = evaluateRule(d, c.rule);
    return { id: c.id, label: c.label, passed, hint: passed ? undefined : hintFor(d, c) };
  });
  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  return { score: total ? Math.round((passed / total) * 100) : 0, passed, total, results };
}

export function scoreProblem(d: Diagram, p: Problem): ScoreResult {
  return scoreDiagram(d, p.checks);
}

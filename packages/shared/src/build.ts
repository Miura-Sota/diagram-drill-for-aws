import { isFrame } from './services';
import type { Diagram, DiagramNode } from './types';

/** 図を簡潔に書くためのヘルパー: [id, serviceId, x, y, options?, [w, h]?] と [from, to]。大きさは、枠のときだけ書く */
export function buildDiagram(nodes: [string, string, number, number, string[]?, [number, number]?][], edges: [string, string][]): Diagram {
  return {
    nodes: nodes.map(([id, serviceId, x, y, opts = [], [w, h] = [120, 64]]) => ({
      id,
      serviceId,
      x,
      y,
      w,
      h,
      options: Object.fromEntries(opts.map((o) => [o, true])),
    })),
    edges: edges.map(([from, to], i) => ({ id: `e${i}`, from, to })),
  };
}

/**
 * テスト用: 座標を省略して書く。4つ目に枠のidを書くと、その枠の中に置く（枠の大きさは中身に合わせる）。
 * 枠は、中に入れるものより先に書く
 */
export function graphOf(nodes: [string, string, string[]?, string?][], edges: [string, string][]): Diagram {
  const GAP = 20;
  const built = new Map<string, DiagramNode>();
  /** 1つ置いて、その右端を返す。枠は、中身を左から並べ終えてから大きさが決まる */
  const put = ([id, serviceId, options = []]: [string, string, string[]?, string?], x: number, y: number): number => {
    const inside = nodes.filter((n) => n[3] === id);
    const node = buildDiagram([[id, serviceId, x, y, options]], []).nodes[0]!;
    built.set(id, node);
    if (!isFrame(node)) return x + node.w;
    let right = x + GAP;
    for (const n of inside) right = put(n, right, y + GAP) + GAP;
    node.w = Math.max(node.w, right - x);
    node.h = GAP * 2 + Math.max(node.h, ...inside.map((n) => built.get(n[0])!.h));
    return x + node.w;
  };
  let right = 0;
  for (const n of nodes) if (!n[3]) right = put(n, right, 0) + 30;
  const missing = nodes.find((n) => !built.has(n[0]));
  if (missing) throw new Error(`入れる枠がありません: ${missing[0]}`);
  return { nodes: nodes.map((n) => built.get(n[0])!), edges: buildDiagram([], edges).edges };
}

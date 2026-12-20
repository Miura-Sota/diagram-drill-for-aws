import type { Diagram } from './types';

/** 図を簡潔に書くためのヘルパー: [id, serviceId, x, y, options?] と [from, to] */
export function buildDiagram(nodes: [string, string, number, number, string[]?][], edges: [string, string][]): Diagram {
  return {
    nodes: nodes.map(([id, serviceId, x, y, opts = []]) => ({
      id,
      serviceId,
      x,
      y,
      w: 120,
      h: 64,
      options: Object.fromEntries(opts.map((o) => [o, true])),
    })),
    edges: edges.map(([from, to], i) => ({ id: `e${i}`, from, to })),
  };
}

/** テスト用: 座標を省略して書く */
export const graphOf = (nodes: [string, string, string[]?][], edges: [string, string][]) =>
  buildDiagram(nodes.map(([id, s, o], i) => [id, s, i * 150, 0, o]), edges);

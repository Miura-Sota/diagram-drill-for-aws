import { findService, isFrame } from './services';
import type { Diagram, DiagramNode, DiagramEdge } from './types';

export const LIMITS = { nodes: 100, edges: 300, idLength: 64, coord: 10000, size: 2000 } as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= LIMITS.idLength;
const num = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null;

/**
 * 外から来た図（API入力・localStorage）を検証して正規化する。
 * - 形が壊れている、件数超過、未知のサービス、存在しないノードへの矢印 → null
 * - オプションはそのサービスで定義済みのものだけ true/false で残す
 * - 重複した矢印・自己ループ・枠（VPCなど）につないだ矢印は落とす
 */
export function normalizeDiagram(input: unknown): Diagram | null {
  if (!isObj(input) || !Array.isArray(input.nodes) || !Array.isArray(input.edges)) return null;
  if (input.nodes.length > LIMITS.nodes || input.edges.length > LIMITS.edges) return null;

  const nodes: DiagramNode[] = [];
  const ids = new Set<string>();
  for (const raw of input.nodes) {
    if (!isObj(raw) || !isId(raw.id) || ids.has(raw.id)) return null;
    const service = findService(raw.serviceId);
    if (!service) return null;
    const x = num(raw.x, 0, LIMITS.coord);
    const y = num(raw.y, 0, LIMITS.coord);
    const w = num(raw.w, 1, LIMITS.size);
    const h = num(raw.h, 1, LIMITS.size);
    if (x === null || y === null || w === null || h === null) return null;
    const rawOpts = isObj(raw.options) ? raw.options : {};
    const options: Record<string, boolean> = {};
    for (const o of service.options) {
      if (Object.hasOwn(rawOpts, o.id) && rawOpts[o.id] === true) options[o.id] = true;
    }
    ids.add(raw.id);
    nodes.push({ id: raw.id, serviceId: service.id, x, y, w, h, options });
  }

  const edges: DiagramEdge[] = [];
  const edgeIds = new Set<string>();
  const pairs = new Set<string>();
  const frames = new Set(nodes.filter(isFrame).map((n) => n.id));
  for (const raw of input.edges) {
    if (!isObj(raw) || !isId(raw.id) || !isId(raw.from) || !isId(raw.to)) return null;
    if (!ids.has(raw.from) || !ids.has(raw.to)) return null;
    const pair = `${raw.from}\u0000${raw.to}`;
    if (raw.from === raw.to || frames.has(raw.from) || frames.has(raw.to) || pairs.has(pair) || edgeIds.has(raw.id)) continue;
    pairs.add(pair);
    edgeIds.add(raw.id);
    edges.push({ id: raw.id, from: raw.from, to: raw.to });
  }
  return { nodes, edges };
}

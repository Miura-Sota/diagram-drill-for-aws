import { contentsOf, framesOf, isFrame, type Diagram, type DiagramNode } from '@dojo/shared';
import { boundaryPoint, center, FRAME_BAR, hit } from './geometry';

// 図の表示範囲（移動・拡大縮小）と、押した場所にあるものを探す計算。画面に触らない関数だけを置く（テストしやすいように）

type Point = { x: number; y: number };
type Size = { w: number; h: number };
type Rect = Point & Size;

/** 表示範囲。x, y は左上に見えている図の座標、s は倍率 */
export type View = Point & { s: number };

export const IDENTITY: View = { x: 0, y: 0, s: 1 };
const MIN_SCALE = 0.3;
const MAX_SCALE = 2;
/** 新しいアイコンの大きさと、並べる間隔 */
const NEW = { w: 120, h: 64, stepX: 150, stepY: 110 };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
export const clampScale = (s: number) => clamp(s, MIN_SCALE, MAX_SCALE);

/** キャンバス左上からの位置（px）を図の座標に直す */
export const toWorld = (v: View, p: Point): Point => ({ x: v.x + p.x / v.s, y: v.y + p.y / v.s });

/** 図の座標 world が、キャンバス上の位置 at に来る表示範囲 */
export const viewWith = (world: Point, at: Point, s: number): View => ({ x: world.x - at.x / s, y: world.y - at.y / s, s });

/** 図を見失わないよう、少なくとも端の一部が見える範囲に収める */
export function clampView(v: View, nodes: Rect[]): View {
  const keep = 80 / v.s;
  const right = Math.max(0, ...nodes.map((n) => n.x + n.w));
  const bottom = Math.max(0, ...nodes.map((n) => n.y + n.h));
  return { x: clamp(v.x, 0, Math.max(0, right - keep)), y: clamp(v.y, 0, Math.max(0, bottom - keep)), s: v.s };
}

/** 図全体が見える表示範囲。等倍で収まるなら等倍のまま */
export function fitView(nodes: Rect[], size: Size): View {
  if (nodes.length === 0 || size.w <= 0 || size.h <= 0) return IDENTITY;
  const pad = 16;
  const right = Math.max(...nodes.map((n) => n.x + n.w)) + pad;
  const bottom = Math.max(...nodes.map((n) => n.y + n.h)) + pad;
  if (right <= size.w && bottom <= size.h) return IDENTITY;
  const x = Math.max(0, Math.min(...nodes.map((n) => n.x)) - pad);
  const y = Math.max(0, Math.min(...nodes.map((n) => n.y)) - pad);
  return { x, y, s: clamp(Math.min(size.w / (right - x), size.h / (bottom - y)), MIN_SCALE, 1) };
}

export const isVisible = (n: Rect, v: View, size: Size) =>
  n.x >= v.x && n.y >= v.y && n.x + n.w <= v.x + size.w / v.s && n.y + n.h <= v.y + size.h / v.s;

const overlaps = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * 新しいアイコンの置き場所。見えている範囲の左上から順に、重ならない場所を探す（なければ下へ続ける）。
 * どの枠に置くかは解く人が決めるので、見えている範囲に枠の外の空きがあれば、そこに置く
 */
export function freeSpot(nodes: Rect[], v: View, size: Size, frames: Rect[] = []): Rect {
  if (frames.length > 0) {
    const outside = freeSpot([...nodes, ...frames], v, size);
    if (isVisible(outside, v, size)) return outside;
    // 枠の中に置くときも、枠の名前は隠さない
    return freeSpot([...nodes, ...frames.map((f) => ({ ...f, h: FRAME_BAR }))], v, size);
  }
  const width = size.w / v.s;
  const margin = width < 480 ? 16 : 40;
  const cols = Math.max(1, 1 + Math.floor((width - margin - NEW.w) / NEW.stepX));
  const at = (col: number, row: number): Rect => ({
    x: v.x + margin + col * NEW.stepX,
    y: v.y + margin + row * NEW.stepY,
    w: NEW.w,
    h: NEW.h,
  });
  const gap = 8;
  const free = (r: Rect) => !nodes.some((n) => overlaps(r, n, gap));
  for (let row = 0; row < 200; row++) {
    for (let col = 0; col < cols; col++) {
      if (free(at(col, row))) return at(col, row);
    }
  }
  return at(0, 0);
}

/** 新しい枠の大きさ。サブネットは、アイコンを縦に3つ並べられる */
const FRAME_SIZE: Record<string, Size> = { region: { w: 720, h: 420 }, vpc: { w: 688, h: 360 } };
const SUBNET: Size = { w: 170, h: 300 };
/** VPCの左端に、インターネットゲートウェイなどを置く幅 */
const VPC_LEFT = 140;

/** 新しい枠の置き場所。サブネットはVPCの中に左から並べ、入らなければ、ほかの枠の下に置く */
export function frameSpot(serviceId: string, frames: DiagramNode[], v: View): Rect {
  const size = FRAME_SIZE[serviceId];
  if (!size) {
    const subnets = frames.filter((f) => !FRAME_SIZE[f.serviceId]);
    for (const vpc of frames.filter((f) => f.serviceId === 'vpc')) {
      const h = Math.min(SUBNET.h, vpc.h - FRAME_BAR - 24);
      if (h < FRAME_MIN.h) continue;
      for (const start of [VPC_LEFT, 12]) {
        for (let x = vpc.x + start; x + SUBNET.w + 8 <= vpc.x + vpc.w; x += 4) {
          const spot = { x, y: vpc.y + FRAME_BAR + 12, w: SUBNET.w, h };
          if (!subnets.some((s) => overlaps(spot, s, 8))) return spot;
        }
      }
    }
  }
  const bottom = Math.max(0, ...frames.map((f) => f.y + f.h + 24));
  // 左に、枠の外に置くもの（ユーザーなど）の場所を空ける
  return { x: v.x + 176, y: Math.max(v.y + 16, bottom), ...(size ?? SUBNET) };
}

/** これより小さくはできない */
export const FRAME_MIN: Size = { w: 120, h: 80 };

/** 動かすもの（枠なら中のものも）と、その今の場所 */
export const grab = (nodes: DiagramNode[], n: DiagramNode) =>
  new Map([n, ...(isFrame(n) ? contentsOf(nodes, n) : [])].map((i): [string, Point] => [i.id, { x: i.x, y: i.y }]));

/** grab したものを、つかんだ時の場所から動かす。端まで来たら全部を止める（中のものの並びが崩れないように） */
export function moveItems(nodes: DiagramNode[], items: Map<string, Point>, dx: number, dy: number): DiagramNode[] {
  const from = [...items.values()];
  const x = Math.max(dx, -Math.min(...from.map((i) => i.x)));
  const y = Math.max(dy, -Math.min(...from.map((i) => i.y)));
  return nodes.map((n) => {
    const at = items.get(n.id);
    return at ? { ...n, x: at.x + x, y: at.y + y } : n;
  });
}

/** 点と線分の距離 */
function distanceToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1);
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

const distanceToRect = (p: Point, r: Rect) =>
  Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));

/** p にあるアイコン。重なりは手前を優先し、なければ pad 以内で一番近いもの */
export function nodeAt(nodes: DiagramNode[], p: Point, pad = 0): DiagramNode | undefined {
  const exact = [...nodes].reverse().find((n) => hit(n, p));
  if (exact || pad <= 0) return exact;
  return nodes
    .map((n) => ({ n, d: distanceToRect(p, n) }))
    .filter(({ d }) => d <= pad)
    .sort((a, b) => a.d - b.d)[0]?.n;
}

/** 枠をつかめる所（名前の帯と、線）にある枠。中の空いている所は、図の移動に使うので含めない。小さい枠を優先する */
export function frameAt(nodes: DiagramNode[], p: Point, pad: number): DiagramNode | undefined {
  const frames = framesOf(nodes).reverse();
  const onBar = (f: Rect) => hit({ ...f, h: Math.min(f.h, FRAME_BAR) } as DiagramNode, p);
  const onLine = (f: Rect) => distanceToRect(p, f) <= pad && !(p.x > f.x + pad && p.x < f.x + f.w - pad && p.y > f.y + pad && p.y < f.y + f.h - pad);
  return frames.find(onBar) ?? frames.find(onLine);
}

export type Target =
  | { kind: 'connect' | 'resize' | 'node'; node: DiagramNode }
  | { kind: 'edge'; id: string }
  | { kind: 'empty' };

/**
 * 押した場所（図の座標）にあるものを返す。
 * 指はマウスより大ざっぱなので、つまみと矢印の当たり判定を広げる（画面上の大きさが倍率で変わらないよう s で割る）。
 */
export function pickTarget({ nodes: all, edges }: Diagram, selectedNodeId: string | undefined, p: Point, s: number, touch: boolean): Target {
  const nodes = all.filter((n) => !isFrame(n));

  // つまみ。広げた判定がアイコンを覆って動かせなくならないよう、アイコンの内側は一部だけにする
  const handles = [...all].reverse().flatMap((n) => {
    const selected = n.id === selectedNodeId;
    const near = (x: number, y: number, r: number) => {
      const inside = hit(n, p) && (n.x + n.w - p.x > n.w * 0.25 || y - p.y > n.h * 0.4);
      const d = Math.hypot(p.x - x, p.y - y);
      return !inside && d <= r ? d : Infinity;
    };
    const found = isFrame(n) ? [] : [{ kind: 'connect' as const, node: n, selected, d: near(n.x + n.w, n.y + n.h / 2, touch ? (selected ? 22 : 16) / s : 8) }];
    const resize = { kind: 'resize' as const, node: n, selected, d: near(n.x + n.w, n.y + n.h, touch ? 22 / s : 9) };
    return selected ? [...found, resize] : found;
  });
  const handle = handles.filter((h) => h.d < Infinity).sort((a, b) => Number(b.selected) - Number(a.selected) || a.d - b.d)[0];
  if (handle) return { kind: handle.kind, node: handle.node };

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edgeWithin = (r: number) =>
    edges
      .flatMap((e) => {
        const a = byId.get(e.from);
        const b = byId.get(e.to);
        return a && b ? [{ id: e.id, d: distanceToSegment(p, boundaryPoint(a, center(b)), boundaryPoint(b, center(a))) }] : [];
      })
      .filter(({ d }) => d <= r)
      .sort((a, b) => a.d - b.d)[0];

  // マウスでは線がアイコンより手前。指では、アイコンの端に触れたときに線を選ばないようアイコンを先に見る
  const edge = touch ? undefined : edgeWithin(7);
  if (edge) return { kind: 'edge', id: edge.id };
  const node = nodeAt(nodes, p);
  if (node) return { kind: 'node', node };
  const nearEdge = touch ? edgeWithin(18 / s) : undefined;
  if (nearEdge) return { kind: 'edge', id: nearEdge.id };
  const frame = frameAt(all, p, (touch ? 12 : 6) / s);
  return frame ? { kind: 'node', node: frame } : { kind: 'empty' };
}

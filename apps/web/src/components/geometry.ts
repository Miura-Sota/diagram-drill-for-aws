import type { DiagramNode } from '@dojo/shared';

export const center = (n: DiagramNode) => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });

/** 中心から target 方向へ伸ばした線が矩形の辺と交わる点 */
export function boundaryPoint(n: DiagramNode, target: { x: number; y: number }) {
  const c = center(n);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const sx = dx !== 0 ? n.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? n.h / 2 / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

export const hit = (n: DiagramNode, p: { x: number; y: number }) =>
  p.x >= n.x && p.x <= n.x + n.w && p.y >= n.y && p.y <= n.y + n.h;

/** 枠（VPCなど）の名前を書く帯の高さ */
export const FRAME_BAR = 28;

/** 枠の名前とアイコンの位置 */
export const frameLayout = (n: { x: number; y: number }) => ({ icon: { x: n.x + 5, y: n.y + 5, size: 18 }, label: { x: n.x + 29, y: n.y + 14 } });

/** ノード内の配置。上にアイコン、下に名前（とオプション）。アイコンは正方形のまま枠に収め、原寸64pxを超えない */
export function nodeLayout(n: { x: number; y: number; w: number; h: number }, hasOptions: boolean) {
  const textH = hasOptions ? 30 : 18;
  const size = Math.max(12, Math.min(64, n.w - 16, n.h - textH - 8));
  const top = n.y + (n.h - size - textH) / 2;
  return {
    icon: { x: n.x + (n.w - size) / 2, y: top, size },
    labelY: top + size + 10,
    optionsY: top + size + 23,
  };
}

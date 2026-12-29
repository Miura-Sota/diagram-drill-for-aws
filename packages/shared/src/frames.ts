import { isFrame } from './services';
import type { Diagram, DiagramNode } from './types';

// 枠（リージョン、VPC、サブネット）と、その中にあるものの計算。どの枠の中かは保存せず、位置から決める

type Rect = Pick<DiagramNode, 'x' | 'y' | 'w' | 'h'>;

const area = (r: Rect) => r.w * r.h;

/** 真ん中が枠の中にあるか。端が少しはみ出していても、中に置いたとみなす */
export function isInside(n: Rect, frame: Rect): boolean {
  const x = n.x + n.w / 2;
  const y = n.y + n.h / 2;
  return x >= frame.x && x <= frame.x + frame.w && y >= frame.y && y <= frame.y + frame.h;
}

/** 枠の中にあるもの。枠の中の枠は、自分より小さいものだけ（重なった2つの枠が、互いの中にあることにならないように） */
export const contentsOf = (nodes: DiagramNode[], frame: DiagramNode): DiagramNode[] =>
  nodes.filter((n) => n.id !== frame.id && isInside(n, frame) && (!isFrame(n) || area(n) < area(frame)));

/** そのアイコン（または枠）が入っている、いちばん内側の枠 */
export const frameAround = (d: Pick<Diagram, 'nodes'>, node: DiagramNode): DiagramNode | undefined =>
  d.nodes
    .filter((f) => isFrame(f) && contentsOf([node], f).length > 0)
    .sort((a, b) => area(a) - area(b))[0];

/** そのアイコンが入っているVPC */
export const vpcAround = (d: Pick<Diagram, 'nodes'>, node: DiagramNode): DiagramNode | undefined =>
  frameAround({ nodes: d.nodes.filter((n) => n.serviceId === 'vpc') }, node);

/** 描く順（大きい枠が下） */
export const framesOf = <T extends DiagramNode>(nodes: T[]): T[] => nodes.filter(isFrame).sort((a, b) => area(b) - area(a));

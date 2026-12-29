import { findService, frameAround, isFrame, type Diagram, type GivenNode } from '@dojo/shared';

/** 図の中のものを、読み上げで区別できる名前にする。name は短い呼び名、label は設定と置き場所まで入れたもの。矢印は label だけ使う */
export function itemNames({ nodes, edges }: Diagram, given: GivenNode[] = []) {
  const known = nodes.filter((n) => findService(n.serviceId));
  const names = new Map<string, string>(given.map((n) => [n.id, n.label ?? findService(n.serviceId)?.short ?? '']));
  for (const n of known) {
    const same = known.filter((m) => m.serviceId === n.serviceId);
    names.set(n.id, `${findService(n.serviceId)!.short}${same.length > 1 ? `（${same.indexOf(n) + 1}つ目）` : ''}`);
  }
  const around = (n: (typeof known)[number]) => {
    const frame = frameAround({ nodes: [...given, ...known] }, n);
    return frame && names.get(frame.id);
  };
  const labels = new Map<string, string>();
  for (const n of known) {
    const options = findService(n.serviceId)!.options.filter((o) => n.options[o.id]).map((o) => o.label);
    const inside = around(n);
    labels.set(n.id, [`${names.get(n.id)}${isFrame(n) ? 'の枠' : ''}`, ...options, ...(inside ? [`${inside}の中`] : [])].join('、'));
  }
  for (const e of edges) labels.set(e.id, `${names.get(e.from)}から${names.get(e.to)}への矢印`);
  return { names, labels };
}

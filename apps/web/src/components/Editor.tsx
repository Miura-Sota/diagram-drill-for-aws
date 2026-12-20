import { useEffect, useId, useRef, useState } from 'react';
import type { Diagram, DiagramNode, ServiceDef } from '@dojo/shared';
import { findService } from '@dojo/shared';
import { boundaryPoint, center, hit } from './geometry';

const CATEGORY_COLOR: Record<ServiceDef['category'], string> = {
  client: '#6b7280',
  network: '#8c4fff',
  compute: '#ed7100',
  database: '#c925d1',
  storage: '#7aa116',
  security: '#dd344c',
  integration: '#e7157b',
  management: '#0f8a8a',
};

type Selection = { kind: 'node' | 'edge'; id: string } | null;
type Drag =
  | { mode: 'move'; id: string; dx: number; dy: number }
  | { mode: 'resize'; id: string; sx: number; sy: number; w: number; h: number }
  | { mode: 'connect'; from: string; x: number; y: number }
  | null;

/** 10pxフォントでのおおよその幅（半角≒6px、全角≒10px） */
const textWidth = (t: string) => [...t].reduce((w, c) => w + (c.charCodeAt(0) < 0x80 ? 6 : 10), 0);

const MIN_W = 80;
const MIN_H = 48;
let seq = 0;
const newId = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

interface Props {
  diagram: Diagram;
  onChange?: (d: Diagram) => void;
  palette?: string[];
  readOnly?: boolean;
  height?: number;
}

export function Editor({ diagram, onChange, palette = [], readOnly = false, height = 560 }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  // 編集用と模範解答用のEditorが同時に表示されるので、マーカーIDをインスタンスごとに分ける
  const uid = useId().replace(/:/g, '');
  const arrowId = `arrow-${uid}`;
  const arrowSelId = `arrow-sel-${uid}`;
  const [sel, setSel] = useState<Selection>(null);
  const [drag, setDrag] = useState<Drag>(null);
  const update = (d: Diagram) => onChange?.(d);
  // 未知のサービスのノードは描かない（壊れたデータでも落ちないように）
  const nodes = diagram.nodes.filter((n) => findService(n.serviceId));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // 読み取り専用は図全体が収まるように viewBox で縮小表示する
  const viewBox = readOnly
    ? `0 0 ${Math.max(400, ...nodes.map((n) => n.x + n.w + 40))} ${Math.max(200, ...nodes.map((n) => n.y + n.h + 40))}`
    : undefined;

  const toLocal = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const addNode = (serviceId: string, x?: number, y?: number) => {
    const i = diagram.nodes.length;
    const node: DiagramNode = {
      id: newId('n'),
      serviceId,
      x: x ?? 40 + (i % 5) * 150,
      y: y ?? 40 + Math.floor(i / 5) * 110,
      w: 120,
      h: 64,
      options: {},
    };
    update({ ...diagram, nodes: [...diagram.nodes, node] });
    setSel({ kind: 'node', id: node.id });
  };

  const patchNode = (id: string, patch: Partial<DiagramNode>) =>
    update({ ...diagram, nodes: diagram.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });

  const deleteSelection = () => {
    if (!sel) return;
    if (sel.kind === 'node') {
      update({
        nodes: diagram.nodes.filter((n) => n.id !== sel.id),
        edges: diagram.edges.filter((e) => e.from !== sel.id && e.to !== sel.id),
      });
    } else {
      update({ ...diagram, edges: diagram.edges.filter((e) => e.id !== sel.id) });
    }
    setSel(null);
  };

  useEffect(() => {
    if (readOnly) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return;
      if (e.key === 'Delete' || e.key === 'Backspace') deleteSelection();
      if (e.key === 'Escape') setSel(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const p = toLocal(e);
    if (drag.mode === 'move') patchNode(drag.id, { x: Math.max(0, p.x - drag.dx), y: Math.max(0, p.y - drag.dy) });
    if (drag.mode === 'resize')
      patchNode(drag.id, { w: Math.max(MIN_W, drag.w + p.x - drag.sx), h: Math.max(MIN_H, drag.h + p.y - drag.sy) });
    if (drag.mode === 'connect') setDrag({ ...drag, x: p.x, y: p.y });
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (drag?.mode === 'connect') {
      const p = toLocal(e);
      const target = [...nodes].reverse().find((n) => n.id !== drag.from && hit(n, p));
      const dup = target && diagram.edges.some((x) => x.from === drag.from && x.to === target.id);
      if (target && !dup) {
        const edge = { id: newId('e'), from: drag.from, to: target.id };
        update({ ...diagram, edges: [...diagram.edges, edge] });
        setSel({ kind: 'edge', id: edge.id });
      }
    }
    setDrag(null);
  };

  const startDrag = (e: React.PointerEvent, d: NonNullable<Drag>) => {
    if (readOnly) return;
    e.stopPropagation();
    svgRef.current?.setPointerCapture(e.pointerId);
    setDrag(d);
  };

  const selectedNode = sel?.kind === 'node' ? byId.get(sel.id) : undefined;
  const selectedService = selectedNode ? findService(selectedNode.serviceId) : undefined;

  return (
    <div className="editor">
      {!readOnly && (
        <aside className="palette">
          <h3>サービス</h3>
          {palette.map((id) => {
            const s = findService(id);
            if (!s) return null;
            return (
              <button
                key={id}
                className="palette-item"
                style={{ borderLeftColor: CATEGORY_COLOR[s.category] }}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('text/x-service', id)}
                onClick={() => addNode(id)}
                title={s.name}
              >
                {s.short}
              </button>
            );
          })}
          <p className="tip">クリックかドラッグで配置。右端の●から別のアイコンへドラッグで矢印。</p>
        </aside>
      )}

      <div
        className="canvas-wrap"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const id = e.dataTransfer.getData('text/x-service');
          if (!id || readOnly) return;
          const p = toLocal(e);
          addNode(id, Math.max(0, p.x - 60), Math.max(0, p.y - 32));
        }}
      >
        <svg
          ref={svgRef}
          className="canvas"
          style={readOnly ? undefined : { height }}
          viewBox={viewBox}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerDown={() => setSel(null)}
        >
          <defs>
            <marker id={arrowId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="#374151" />
            </marker>
            <marker id={arrowSelId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="#2563eb" />
            </marker>
          </defs>

          {nodes.map((n) => {
            const s = findService(n.serviceId)!;
            const color = CATEGORY_COLOR[s.category];
            const active = sel?.kind === 'node' && sel.id === n.id;
            const opts = s.options.filter((o) => n.options[o.id]).map((o) => o.label);
            return (
              <g
                key={n.id}
                onPointerDown={(e) => {
                  if (readOnly) return;
                  setSel({ kind: 'node', id: n.id });
                  const p = toLocal(e);
                  startDrag(e, { mode: 'move', id: n.id, dx: p.x - n.x, dy: p.y - n.y });
                }}
                style={{ cursor: readOnly ? 'default' : 'move' }}
              >
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={8} fill="#fff" stroke={active ? '#2563eb' : color} strokeWidth={active ? 3 : 2} />
                <rect x={n.x} y={n.y} width={8} height={n.h} rx={4} fill={color} />
                <text x={n.x + n.w / 2 + 4} y={n.y + n.h / 2 - (opts.length ? 6 : 0)} textAnchor="middle" dominantBaseline="middle" className="node-label">
                  {s.short}
                </text>
                {opts.length > 0 && (
                  <text
                    x={n.x + n.w / 2 + 4}
                    y={n.y + n.h / 2 + 12}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    className="node-opts"
                    // 長いときだけ枠に収まるよう詰める
                    {...(textWidth(opts.join('・')) > n.w - 20 ? { textLength: n.w - 20, lengthAdjust: 'spacingAndGlyphs' } : {})}
                  >
                    {opts.join('・')}
                  </text>
                )}
              </g>
            );
          })}
          {diagram.edges.map((edge) => {
            const a = byId.get(edge.from);
            const b = byId.get(edge.to);
            if (!a || !b) return null;
            const p1 = boundaryPoint(a, center(b));
            const p2 = boundaryPoint(b, center(a));
            const active = sel?.kind === 'edge' && sel.id === edge.id;
            return (
              <g
                key={edge.id}
                onPointerDown={(e) => {
                  if (readOnly) return;
                  e.stopPropagation();
                  setSel({ kind: 'edge', id: edge.id });
                }}
              >
                <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="transparent" strokeWidth={14} />
                <line
                  x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y}
                  stroke={active ? '#2563eb' : '#374151'}
                  strokeWidth={active ? 2.5 : 1.6}
                  markerEnd={`url(#${active ? arrowSelId : arrowId})`}
                />
              </g>
            );
          })}

          {drag?.mode === 'connect' && byId.get(drag.from) && (
            <line
              x1={center(byId.get(drag.from)!).x}
              y1={center(byId.get(drag.from)!).y}
              x2={drag.x}
              y2={drag.y}
              stroke="#2563eb"
              strokeDasharray="4 4"
              markerEnd={`url(#${arrowSelId})`}
            />
          )}

          {!readOnly &&
            nodes.map((n) => {
              const active = sel?.kind === 'node' && sel.id === n.id;
              return (
                <g key={`h-${n.id}`}>
                {!readOnly && (
                  <circle
                    cx={n.x + n.w}
                    cy={n.y + n.h / 2}
                    r={6}
                    className="handle-connect"
                    onPointerDown={(e) => {
                      const p = toLocal(e);
                      startDrag(e, { mode: 'connect', from: n.id, x: p.x, y: p.y });
                    }}
                  />
                )}
                {active && !readOnly && (
                  <rect
                    x={n.x + n.w - 6}
                    y={n.y + n.h - 6}
                    width={10}
                    height={10}
                    className="handle-resize"
                    onPointerDown={(e) => {
                      const p = toLocal(e);
                      startDrag(e, { mode: 'resize', id: n.id, sx: p.x, sy: p.y, w: n.w, h: n.h });
                    }}
                  />
                )}
                </g>
              );
            })}
        </svg>
      </div>

      {!readOnly && (
        <aside className="inspector">
          {selectedNode && selectedService ? (
            <>
              <h3>{selectedService.name}</h3>
              {selectedService.options.length === 0 && <p className="muted">設定できるオプションはありません</p>}
              {selectedService.options.map((o) => (
                <label key={o.id} className="option">
                  <input
                    type="checkbox"
                    checked={Boolean(selectedNode.options[o.id])}
                    onChange={(e) => patchNode(selectedNode.id, { options: { ...selectedNode.options, [o.id]: e.target.checked } })}
                  />
                  {o.label}
                </label>
              ))}
              <button className="danger" onClick={deleteSelection}>削除</button>
            </>
          ) : sel?.kind === 'edge' ? (
            <>
              <h3>矢印</h3>
              <button
                onClick={() => {
                  const cur = diagram.edges.find((e) => e.id === sel.id);
                  if (!cur) return;
                  // 反転すると逆向きの矢印と重複する場合は、重複分を消すだけにする
                  const dup = diagram.edges.some((e) => e.from === cur.to && e.to === cur.from);
                  update({
                    ...diagram,
                    edges: dup
                      ? diagram.edges.filter((e) => e.id !== cur.id)
                      : diagram.edges.map((e) => (e.id === cur.id ? { ...e, from: e.to, to: e.from } : e)),
                  });
                  if (dup) setSel(null);
                }}
              >
                向きを反転
              </button>
              <button className="danger" onClick={deleteSelection}>削除</button>
            </>
          ) : (
            <p className="muted">アイコンか矢印を選ぶと、ここで設定できます</p>
          )}
        </aside>
      )}
    </div>
  );
}

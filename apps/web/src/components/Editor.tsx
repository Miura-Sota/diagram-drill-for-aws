import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { contentsOf, findService, framesOf, isFrame, type Diagram, type DiagramNode, type GivenNode } from '@dojo/shared';
import { serviceIcon } from '../serviceIcons';
import { boundaryPoint, center, FRAME_BAR, frameLayout, nodeLayout } from './geometry';
import { changedNodes, undoKey } from './undo';
import { clampScale, clampView, fitView, FRAME_MIN, frameSpot, freeSpot, IDENTITY, isVisible, nodeAt, pickTarget, toWorld, viewWith, type View } from './view';

type Selection = { kind: 'node' | 'edge'; id: string } | null;
type Drag =
  /** items は、つかんだもの（枠なら中のものも）の、つかんだ時の場所 */
  | { mode: 'move'; items: Map<string, { x: number; y: number }>; px: number; py: number }
  | { mode: 'resize'; id: string; sx: number; sy: number; w: number; h: number }
  | { mode: 'connect'; from: string; x: number; y: number }
  | { mode: 'pan'; x: number; y: number; view: View; edgeId?: string }
  | { mode: 'pinch'; distance: number; world: { x: number; y: number }; s: number }
  | null;

/** 10pxフォントでのおおよその幅（半角≒6px、全角≒10px） */
const textWidth = (t: string) => [...t].reduce((w, c) => w + (c.charCodeAt(0) < 0x80 ? 6 : 10), 0);

const MIN_W = 80;
const MIN_H = 48;
/** 図の下の端に重ねるボタンの高さと余白。全体を表示するとき、この帯にアイコンが隠れないようにする */
const CONTROLS_H = 60;
let seq = 0;
const newId = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

interface Props {
  diagram: Diagram;
  /** 図の下に敷く、前提の枠とアイコン。動かす・つなぐ・消すの相手にしない */
  given?: GivenNode[];
  /** group が同じ変更は、元に戻すときに1手にまとめる */
  onChange?: (d: Diagram, group?: string) => void;
  /** 元に戻す・やり直すと出る図（できなければ undefined）と、その操作 */
  history?: { undo?: Diagram; redo?: Diagram; go: (to: 'undo' | 'redo') => void };
  palette?: string[];
  readOnly?: boolean;
  /** 図の右の欄の、設定の下に出すもの（採点の結果） */
  side?: ReactNode;
}

const NO_NODES: GivenNode[] = [];

export function Editor({ diagram, given = NO_NODES, onChange, history, palette = [], readOnly = false, side }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  // 編集用と模範解答用のEditorが同時に表示されるので、マーカーIDをインスタンスごとに分ける
  const uid = useId().replace(/:/g, '');
  const arrowId = `arrow-${uid}`;
  const arrowSelId = `arrow-sel-${uid}`;
  const [sel, setSel] = useState<Selection>(null);
  const [drag, setDrag] = useState<Drag>(null);
  const [view, setView] = useState<View>(IDENTITY);
  // 触れている指（マウスも1本と数える）の、キャンバス内の位置
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  // 押し始めの位置。少し動くまではタップとみなす（押しただけのつもりで、指の震えで図が動くのを防ぐ）
  const press = useRef({ id: '', x: 0, y: 0, touch: false, moved: false });
  const update = (d: Diagram, group?: string) => onChange?.(d, group);
  // 未知のサービスのノードは描かない（壊れたデータでも落ちないように）
  const nodes = diagram.nodes.filter((n) => findService(n.serviceId));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const icons = nodes.filter((n) => !isFrame(n));
  const frames = framesOf(nodes);
  /** 見えるようにするもの全部 */
  const shown = [...given, ...nodes];
  // 読み取り専用は図全体が収まるように viewBox で縮小表示する
  const viewBox = readOnly
    ? `0 0 ${Math.max(400, ...shown.map((n) => n.x + n.w + 40))} ${Math.max(200, ...shown.map((n) => n.y + n.h + 40))}`
    : undefined;

  /** キャンバスの左上からの位置（px） */
  const toLocal = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const canvasSize = () => {
    const r = svgRef.current!.getBoundingClientRect();
    return { w: r.width, h: r.height };
  };
  /** 図の操作のボタンに隠れない範囲の大きさ */
  const openSize = () => {
    const { w, h } = canvasSize();
    return { w, h: h - CONTROLS_H };
  };

  // 開いたとき、描きかけの図が画面からはみ出していれば全体が見えるようにする
  useLayoutEffect(() => {
    if (!readOnly) setView(fitView(shown, openSize()));
  }, []);

  const zoom = (factor: number) => {
    const { w, h } = canvasSize();
    const middle = { x: w / 2, y: h / 2 };
    setView((v) => clampView(viewWith(toWorld(v, middle), middle, clampScale(v.s * factor)), shown));
  };

  const addNode = (serviceId: string, at?: { x: number; y: number }) => {
    const size = openSize();
    // 空の図に置くときは、前の図で動かした表示を元に戻す
    const v = shown.length === 0 && !at ? IDENTITY : view;
    const fixed = given.filter((n) => !isFrame(n));
    const auto = isFrame({ serviceId }) ? frameSpot(serviceId, frames, v) : freeSpot([...icons, ...fixed], v, size, [...framesOf(given), ...frames]);
    const node: DiagramNode = { id: newId('n'), serviceId, ...auto, ...at, options: {} };
    update({ ...diagram, nodes: [...diagram.nodes, node] });
    setSel({ kind: 'node', id: node.id });
    // 見えている範囲に空きがなければ、置いたものが見えるよう全体表示にする
    // 枠を置いたあとは、枠の外に置くもの（ユーザーなど）の場所が左に残るよう、図の左上から見せる
    const rest = isFrame(node) ? [{ x: 0, y: 0, w: 0, h: 0 }] : [];
    setView(at || isVisible(node, v, size) ? v : fitView([...rest, ...shown, node], size));
  };

  const patchNode = (id: string, patch: Partial<DiagramNode>, group?: string) =>
    update({ ...diagram, nodes: diagram.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }, group);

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

  const travel = (to: 'undo' | 'redo') => {
    const next = history?.[to];
    // ドラッグの途中で図を入れ替えると、動かしているものを見失う
    if (!next || drag) return;
    history.go(to);
    setSel((s) => (s && (s.kind === 'node' ? next.nodes : next.edges).some((x) => x.id === s.id) ? s : null));
    // 画面の外だけが変わると、何が起きたか分からない
    const size = openSize();
    if (changedNodes(diagram, next).some((n) => !isVisible({ ...center(n), w: 0, h: 0 }, view, size))) setView(fitView([...given, ...next.nodes], size));
  };

  useEffect(() => {
    if (readOnly) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const to = undoKey(e);
      // 文字を入れる欄では、文字を元に戻すキーのまま。オプションのチェックを押したあとは、図を戻す
      if (to && !t.closest('input:not([type=checkbox]), textarea, dialog')) {
        // 戻すものが無くても、ブラウザの同じキー（閉じたタブを開く、別の欄の文字を戻す）を動かさない
        e.preventDefault();
        return travel(to);
      }
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return;
      if (e.key === 'Delete' || e.key === 'Backspace') deleteSelection();
      if (e.key === 'Escape') setSel(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const onPointerDown = (e: React.PointerEvent) => {
    if (readOnly || e.button !== 0) return;
    const local = toLocal(e);
    // 最初の指なら、取りこぼした前回の指が残っていても消す
    if (e.isPrimary) pointers.current.clear();
    pointers.current.set(e.pointerId, local);
    svgRef.current?.setPointerCapture(e.pointerId);

    if (pointers.current.size > 1) {
      // 2本目の指が触れたら、1本目の操作をやめて拡大・縮小にする
      const [a, b] = [...pointers.current.values()];
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      press.current.moved = true;
      setDrag({ mode: 'pinch', distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), world: toWorld(view, mid), s: view.s });
      return;
    }

    const touch = e.pointerType === 'touch';
    press.current = { id: newId('p'), ...local, touch, moved: false };
    const p = toWorld(view, local);
    const target = pickTarget({ nodes, edges: diagram.edges }, sel?.kind === 'node' ? sel.id : undefined, p, view.s, touch);
    // 矢印の上でもドラッグすれば表示が動く（狭い画面では、矢印のない空白が少ないため）。動かさずに離せば選択
    if (target.kind === 'empty' || target.kind === 'edge')
      return setDrag({ mode: 'pan', ...local, view, edgeId: target.kind === 'edge' ? target.id : undefined });
    const n = target.node;
    if (target.kind === 'connect') return setDrag({ mode: 'connect', from: n.id, ...p });
    if (target.kind === 'resize') return setDrag({ mode: 'resize', id: n.id, sx: p.x, sy: p.y, w: n.w, h: n.h });
    setSel({ kind: 'node', id: n.id });
    const items = [n, ...(isFrame(n) ? contentsOf(nodes, n) : [])];
    setDrag({ mode: 'move', items: new Map(items.map((i) => [i.id, { x: i.x, y: i.y }])), px: p.x, py: p.y });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag || !pointers.current.has(e.pointerId)) return;
    const local = toLocal(e);
    pointers.current.set(e.pointerId, local);
    if (drag.mode === 'pinch') {
      const [a, b] = [...pointers.current.values()];
      if (!b) return;
      const s = clampScale((drag.s * Math.hypot(a.x - b.x, a.y - b.y)) / drag.distance);
      setView(clampView(viewWith(drag.world, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, s), shown));
      return;
    }
    const start = press.current;
    if (!start.moved && Math.hypot(local.x - start.x, local.y - start.y) < (start.touch ? 6 : 3)) return;
    start.moved = true;
    if (drag.mode === 'pan') {
      const { view: v } = drag;
      setView(clampView({ ...v, x: v.x - (local.x - drag.x) / v.s, y: v.y - (local.y - drag.y) / v.s }, shown));
      return;
    }
    const p = toWorld(view, local);
    if (drag.mode === 'move') {
      // 端まで来たら全部を止める（中のものの並びが崩れないように）
      const from = [...drag.items.values()];
      const dx = Math.max(p.x - drag.px, -Math.min(...from.map((i) => i.x)));
      const dy = Math.max(p.y - drag.py, -Math.min(...from.map((i) => i.y)));
      const move = (n: DiagramNode) => {
        const at = drag.items.get(n.id);
        return at ? { ...n, x: at.x + dx, y: at.y + dy } : n;
      };
      update({ ...diagram, nodes: diagram.nodes.map(move) }, start.id);
    }
    if (drag.mode === 'resize') {
      const target = byId.get(drag.id);
      const min = target && isFrame(target) ? FRAME_MIN : { w: MIN_W, h: MIN_H };
      patchNode(drag.id, { w: Math.max(min.w, drag.w + p.x - drag.sx), h: Math.max(min.h, drag.h + p.y - drag.sy) }, start.id);
    }
    if (drag.mode === 'connect') setDrag({ ...drag, ...p });
  };

  /** 矢印を p で離したときにつながるアイコン。指では少し外れていてもよい */
  const connectTarget = (from: string, p: { x: number; y: number }) =>
    nodeAt(icons.filter((n) => n.id !== from), p, press.current.touch ? 12 / view.s : 0);

  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (drag?.mode === 'pan' && !press.current.moved) setSel(drag.edgeId ? { kind: 'edge', id: drag.edgeId } : null);
    if (drag?.mode === 'connect') {
      if (press.current.moved) {
        const target = connectTarget(drag.from, toWorld(view, toLocal(e)));
        const dup = target && diagram.edges.some((x) => x.from === drag.from && x.to === target.id);
        if (target && !dup) {
          const edge = { id: newId('e'), from: drag.from, to: target.id };
          update({ ...diagram, edges: [...diagram.edges, edge] });
          setSel({ kind: 'edge', id: edge.id });
        }
      } else {
        setSel({ kind: 'node', id: drag.from });
      }
    }
    setDrag(null);
  };

  // 着信やOSの操作で中断されたら、途中の操作をやめる
  const onPointerCancel = (e: React.PointerEvent) => {
    if (pointers.current.delete(e.pointerId)) setDrag(null);
  };

  const connecting = drag?.mode === 'connect' ? { from: byId.get(drag.from), to: connectTarget(drag.from, drag) } : undefined;
  const selectedNode = sel?.kind === 'node' ? byId.get(sel.id) : undefined;
  const selectedService = selectedNode ? findService(selectedNode.serviceId) : undefined;

  return (
    <div className="editor">
      {!readOnly && (
        <aside className="palette">
          <h2>サービス</h2>
          <div className="palette-items">
            {palette.map((id) => {
              const s = findService(id);
              if (!s) return null;
              return (
                <button
                  key={id}
                  className="palette-item"
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('text/x-service', id)}
                  onClick={() => addNode(id)}
                  title={s.name}
                >
                  <img src={serviceIcon(id)} alt="" width={28} height={28} />
                  {s.short}
                </button>
              );
            })}
          </div>
        </aside>
      )}

      <div
        className="canvas-wrap"
        style={readOnly ? undefined : { backgroundSize: `${20 * view.s}px ${20 * view.s}px`, backgroundPosition: `${-view.x * view.s}px ${-view.y * view.s}px` }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const id = e.dataTransfer.getData('text/x-service');
          if (!id || readOnly) return;
          const p = toWorld(view, toLocal(e));
          addNode(id, { x: Math.max(0, p.x - 60), y: Math.max(0, p.y - 32) });
        }}
      >
        <svg
          ref={svgRef}
          className={readOnly ? 'canvas' : 'canvas editable'}
          viewBox={viewBox}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onPointerDown={onPointerDown}
        >
          <defs>
            <marker id={arrowId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" className="arrow" />
            </marker>
            <marker id={arrowSelId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" className="arrow active" />
            </marker>
          </defs>

          <g transform={readOnly ? undefined : `scale(${view.s}) translate(${-view.x} ${-view.y})`}>
          {/* 前提の枠とアイコン。いちばん下に描き、押しても何も起きない */}
          <g className="given">
            {framesOf(given).map((n) => <Frame key={n.id} node={n} label={n.label} />)}
            {given.filter((n) => !isFrame(n)).map((n) => {
              const { icon, labelY } = nodeLayout(n, false);
              return (
                <g key={n.id}>
                  <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={4} className="given-box" />
                  <image href={serviceIcon(n.serviceId)} x={icon.x} y={icon.y} width={icon.size} height={icon.size} className="node-icon" />
                  <text x={n.x + n.w / 2} y={labelY} textAnchor="middle" dominantBaseline="middle" className="node-label">
                    {n.label ?? findService(n.serviceId)?.short}
                  </text>
                </g>
              );
            })}
          </g>
          {frames.map((n) => <Frame key={n.id} node={n} active={sel?.kind === 'node' && sel.id === n.id} movable={!readOnly} />)}
          {icons.map((n) => {
            const s = findService(n.serviceId)!;
            const active = (sel?.kind === 'node' && sel.id === n.id) || connecting?.to?.id === n.id;
            const opts = s.options.filter((o) => n.options[o.id]).map((o) => o.label);
            const { icon, labelY, optionsY } = nodeLayout(n, opts.length > 0);
            return (
              <g
                key={n.id}
                style={{ cursor: readOnly ? 'default' : 'move' }}
              >
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={4} className={active ? 'node-box active' : 'node-box'} />
                <image href={serviceIcon(s.id)} x={icon.x} y={icon.y} width={icon.size} height={icon.size} className="node-icon" />
                <text x={n.x + n.w / 2} y={labelY} textAnchor="middle" dominantBaseline="middle" className="node-label">
                  {s.short}
                </text>
                {opts.length > 0 && (
                  <text
                    x={n.x + n.w / 2}
                    y={optionsY}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    className="node-opts"
                    // 長いときだけ枠に収まるよう詰める
                    {...(textWidth(opts.join('・')) > n.w - 12 ? { textLength: n.w - 12, lengthAdjust: 'spacingAndGlyphs' } : {})}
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
              <line
                key={edge.id}
                x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y}
                className={active ? 'edge active' : 'edge'}
                markerEnd={`url(#${active ? arrowSelId : arrowId})`}
              />
            );
          })}

          {drag?.mode === 'connect' && connecting?.from && (
            <line
              x1={center(connecting.from).x}
              y1={center(connecting.from).y}
              x2={drag.x}
              y2={drag.y}
              className="edge drawing"
              markerEnd={`url(#${arrowSelId})`}
            />
          )}

          {/* つまみは見た目だけ。押した場所の判定は pickTarget でまとめて行う */}
          {!readOnly &&
            nodes.map((n) => (
              <g key={`h-${n.id}`}>
                {!isFrame(n) && <circle cx={n.x + n.w} cy={n.y + n.h / 2} r={6} className="handle-connect" />}
                {sel?.kind === 'node' && sel.id === n.id && (
                  <rect x={n.x + n.w - 6} y={n.y + n.h - 6} width={10} height={10} className="handle-resize" />
                )}
              </g>
            ))}
          </g>
        </svg>
        {/* 図の上に重ねるので、最初のアイコンを置いて消えても、図の位置は動かない */}
        {!readOnly && nodes.length === 0 && (
          <p className={given.length > 0 ? 'tip below' : 'tip'}>サービスを押してアイコンを置き、右端の●から別のアイコンへドラッグすると矢印を引けます{palette.some((id) => isFrame({ serviceId: id })) && '。VPCとサブネットは、中にアイコンを入れる枠です'}</p>
        )}
        {history && (
          <div className="undo-controls" role="group" aria-label="操作の取り消し">
            {/* disabled にすると、押した直後にキーの操作を受け取れなくなるブラウザがある */}
            <button onClick={() => travel('undo')} aria-disabled={!history.undo} aria-label="元に戻す" title="元に戻す（Ctrl+Z・⌘Z）">
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H10" /></svg>
            </button>
            <button onClick={() => travel('redo')} aria-disabled={!history.redo} aria-label="やり直す" title="やり直す（Ctrl+Shift+Z・⇧⌘Z）">
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H14" /></svg>
            </button>
          </div>
        )}
        {!readOnly && (
          <div className="view-controls" role="group" aria-label="表示の大きさ">
            <button onClick={() => zoom(1 / 1.25)} aria-label="縮小">−</button>
            <button onClick={() => setView(fitView(shown, openSize()))}>全体を表示</button>
            <button onClick={() => zoom(1.25)} aria-label="拡大">＋</button>
          </div>
        )}
      </div>

      {!readOnly && (
        <div className="side">
          {/* 何も選んでいなければ、結果に場所をゆずる */}
          {(sel || !side) && (
            <aside className="inspector" aria-label="選んだアイコン・矢印の設定">
              {selectedNode && selectedService ? (
                <>
                  <h2>{selectedService.name}</h2>
                  {selectedService.frame && <p className="muted small">上の帯か線をドラッグすると、中のものと一緒に動きます。大きさは右下の四角で変えられます。削除しても、中のものは残ります</p>}
                  {!selectedService.frame && selectedService.options.length === 0 && <p className="muted small">設定できるオプションはありません</p>}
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
                  <h2>矢印</h2>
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
                <p className="muted small">アイコンか矢印を選ぶと、ここで設定できます</p>
              )}
            </aside>
          )}
          {side}
        </div>
      )}
    </div>
  );
}

/** 枠（VPC、サブネットなど）。つかめるのは名前の帯と線だけなので、カーソルもそこだけ変える */
function Frame({ node: n, label, active = false, movable = false }: { node: DiagramNode; label?: string; active?: boolean; movable?: boolean }) {
  const { icon, label: at } = frameLayout(n);
  const name = label ?? findService(n.serviceId)!.short;
  const room = n.x + n.w - at.x - 6;
  return (
    <g className={`frame ${n.serviceId}${active ? ' active' : ''}`}>
      <rect x={n.x} y={n.y} width={n.w} height={n.h} className="frame-box" />
      {movable && <rect x={n.x} y={n.y} width={n.w} height={FRAME_BAR} className="frame-bar" />}
      <image href={serviceIcon(n.serviceId)} x={icon.x} y={icon.y} width={icon.size} height={icon.size} className="node-icon" />
      <text x={at.x} y={at.y} dominantBaseline="middle" className="frame-label" {...(textWidth(name) * 1.2 > room ? { textLength: room, lengthAdjust: 'spacingAndGlyphs' } : {})}>
        {name}
      </text>
    </g>
  );
}

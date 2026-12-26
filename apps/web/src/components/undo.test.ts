import { describe, expect, it } from 'vitest';
import type { Diagram } from '@dojo/shared';
import { changedNodes, edit, MAX_STEPS, redo, startSteps, undo, undoKey } from './undo';

const node = (id: string, x = 0) => ({ id, serviceId: 's3', x, y: 0, w: 120, h: 64, options: {} });
const d = (...nodes: ReturnType<typeof node>[]): Diagram => ({ nodes, edges: [] });
const blank = d();

describe('元に戻す・やり直す', () => {
  it('1手ずつ戻り、同じ順で進む', () => {
    const [one, two] = [d(node('a')), d(node('a'), node('b'))];
    let s = edit(edit(startSteps(blank), one), two);
    s = undo(s);
    expect(s.now).toBe(one);
    s = undo(s);
    expect(s.now).toBe(blank);
    expect(undo(s)).toBe(s);
    s = redo(redo(s));
    expect(s.now).toBe(two);
    expect(redo(s)).toBe(s);
  });

  it('戻してから図を変えると、やり直しは消える', () => {
    const s = edit(undo(edit(startSteps(blank), d(node('a')))), d(node('b')));
    expect(s.next).toEqual([]);
    expect(undo(s).now).toBe(blank);
  });

  it('1回のドラッグは1手。次のドラッグや、戻したあとの続きとは混ざらない', () => {
    const start = d(node('a'));
    let s = startSteps(start);
    for (const x of [1, 2, 3]) s = edit(s, d(node('a', x)), 'p1');
    const moved = s.now;
    for (const x of [4, 5]) s = edit(s, d(node('a', x)), 'p2');
    s = undo(s);
    expect(s.now).toBe(moved);
    expect(undo(s).now).toBe(start);
    expect(undo(edit(s, d(node('a', 9)), 'p2')).now).toBe(moved);
  });

  it('何も変わらない操作は、手に数えず、やり直しも消さない', () => {
    const s = undo(edit(startSteps(d(node('a'))), blank));
    expect(edit(s, d(node('a')), 'p1')).toBe(s);
  });

  it(`${MAX_STEPS}手より前は忘れる`, () => {
    let s = startSteps(d(node('a', 0)));
    for (let x = 1; x <= MAX_STEPS + 5; x++) s = edit(s, d(node('a', x)));
    while (s.past.length) s = undo(s);
    expect(s.now.nodes[0].x).toBe(5);
    expect(s.next).toHaveLength(MAX_STEPS);
  });
});

describe('changedNodes', () => {
  it('動いた・現れたアイコンと、現れた矢印の両端だけを返す', () => {
    const [a, b, c] = [node('a'), node('b'), node('c')];
    const edge = { id: 'e', from: 'a', to: 'b' };
    expect(changedNodes(d(a, b), d(a, { ...b, x: 9 }, c)).map((n) => n.id)).toEqual(['b', 'c']);
    expect(changedNodes({ nodes: [a, b, c], edges: [] }, { nodes: [a, b, c], edges: [edge] })).toEqual([a, b]);
    // 置いたものや矢印が消えるだけなら、表示は動かさない
    expect(changedNodes({ nodes: [a, b, c], edges: [edge] }, d(a, b))).toEqual([]);
  });
});

describe('undoKey', () => {
  const key = (k: string, over = {}) => undoKey({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over });
  it('Windows と Mac のキーを見分ける', () => {
    expect([key('z', { ctrlKey: true }), key('z', { metaKey: true })]).toEqual(['undo', 'undo']);
    expect([key('Z', { ctrlKey: true, shiftKey: true }), key('z', { metaKey: true, shiftKey: true }), key('y', { ctrlKey: true })]).toEqual(['redo', 'redo', 'redo']);
    // Caps Lock でも動く
    expect(key('Z', { ctrlKey: true })).toBe('undo');
  });
  it('ほかのキーは取らない（Command+Y はブラウザの履歴）', () => {
    expect([key('z'), key('y', { metaKey: true }), key('z', { ctrlKey: true, altKey: true }), key('x', { ctrlKey: true })]).toEqual([null, null, null, null]);
  });
});

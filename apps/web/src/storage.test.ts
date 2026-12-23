import type { Diagram } from '@dojo/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openDraft, saveDraft, saveGraded } from './storage';

const node = (id: string, serviceId: string, options: Record<string, boolean> = {}, x = 0) => ({ id, serviceId, x, y: 0, w: 120, h: 64, options });
const drawn: Diagram = { nodes: [node('u', 'user'), node('s', 's3', { versioning: true })], edges: [{ id: 'e', from: 'u', to: 's' }] };
const blank: Diagram = { nodes: [], edges: [] };

describe('openDraft', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    return () => vi.unstubAllGlobals();
  });

  it('採点前の途中の図は、続きから開く', () => {
    saveDraft('p', drawn);
    expect(openDraft('p')).toEqual({ diagram: drawn, previous: null });
    expect(openDraft('other')).toEqual({ diagram: blank, previous: null });
  });

  it('採点した図は白紙から始め、前回の図として残す', () => {
    saveDraft('p', drawn);
    saveGraded('p', drawn);
    expect(openDraft('p')).toEqual({ diagram: blank, previous: drawn });
    // 白紙で開いて保存されたあとも、前回の図は残る
    saveDraft('p', blank);
    expect(openDraft('p')).toEqual({ diagram: blank, previous: drawn });
  });

  it('採点後に位置を動かしただけなら白紙、設定や矢印を変えたら続きから開く', () => {
    saveGraded('p', drawn);
    saveDraft('p', { ...drawn, nodes: [node('u', 'user', {}, 300), drawn.nodes[1]] });
    expect(openDraft('p').diagram).toEqual(blank);
    // オフにした設定は false で残る
    const noOption = { ...drawn, nodes: [drawn.nodes[0], node('s', 's3', { versioning: false })] };
    saveDraft('p', noOption);
    expect(openDraft('p').diagram.nodes).toHaveLength(2);
    saveDraft('p', { ...drawn, edges: [] });
    expect(openDraft('p').diagram.nodes).toHaveLength(2);
  });

  it('白紙を採点しても前回の図を消さず、壊れたデータは無視する', () => {
    saveGraded('p', drawn);
    saveGraded('p', blank);
    expect(openDraft('p').previous).toEqual(drawn);
    store.set('dojo:draft:p', '{');
    store.set('dojo:graded:p', '{"nodes":1}');
    expect(openDraft('p')).toEqual({ diagram: blank, previous: null });
  });
});

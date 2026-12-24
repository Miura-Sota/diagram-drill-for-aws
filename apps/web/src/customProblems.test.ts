import type { CustomProblem } from '@dojo/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CUSTOM_MAX, deleteCustomProblem, loadCustomProblems, newCustomId, saveCustomProblem } from './customProblems';
import { openDraft, saveDraft, saveGraded } from './storage';

const mine = (id: string, title = '題'): CustomProblem => ({ id, title, scenario: '', requirements: ['速くしたい'], palette: ['user', 'route53'], checks: ['dns'] });
const drawn = { nodes: [{ id: 'u', serviceId: 'user', x: 0, y: 0, w: 120, h: 64, options: {} }], edges: [] };

const store = new Map<string, string>();
const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', storage);
  return () => vi.unstubAllGlobals();
});

describe('自分のお題の保存', () => {
  it('新しいものを先頭に足し、直したものは場所を変えない', () => {
    expect(saveCustomProblem(mine('my-1'))).toBe(true);
    saveCustomProblem(mine('my-2'));
    saveCustomProblem(mine('my-1', '直した'));
    expect(loadCustomProblems().map((p) => [p.id, p.title])).toEqual([['my-2', '題'], ['my-1', '直した']]);
  });

  it('消すと、描いた図も消える。ほかのお題の図は残る', () => {
    for (const id of ['my-1', 'my-2']) {
      saveCustomProblem(mine(id));
      saveDraft(id, drawn);
      saveGraded(id, drawn);
    }
    expect(deleteCustomProblem('my-1')).toBe(true);
    expect(loadCustomProblems().map((p) => p.id)).toEqual(['my-2']);
    expect(openDraft('my-1')).toEqual({ diagram: { nodes: [], edges: [] }, previous: null });
    expect(openDraft('my-2').previous).toEqual(drawn);
  });

  it('壊れたお題だけを捨て、残りは読む', () => {
    for (const bad of ['{', 'null', '{}', '"a"']) {
      store.set('dojo:custom-problems', bad);
      expect(loadCustomProblems()).toEqual([]);
    }
    store.set('dojo:custom-problems', JSON.stringify([null, { id: 'my-9' }, mine('my-1'), mine('my-1', '重複'), mine('static-site')]));
    expect(loadCustomProblems()).toEqual([mine('my-1')]);
  });

  it('上限か保存の失敗なら false を返し、前のお題は残る', () => {
    for (let i = 0; i < CUSTOM_MAX; i++) saveCustomProblem(mine(`my-${i}`));
    expect(saveCustomProblem(mine('my-over'))).toBe(false);
    expect(saveCustomProblem(mine('my-0', '直した'))).toBe(true);
    vi.stubGlobal('localStorage', { ...storage, setItem: () => { throw new Error('quota'); } });
    expect(saveCustomProblem(mine('my-0', 'x'))).toBe(false);
    expect(deleteCustomProblem('my-0')).toBe(false);
    expect(loadCustomProblems()).toHaveLength(CUSTOM_MAX);
  });

  it('作った id は、保存して読み直せる形', () => {
    saveCustomProblem(mine(newCustomId()));
    expect(loadCustomProblems()).toHaveLength(1);
  });
});

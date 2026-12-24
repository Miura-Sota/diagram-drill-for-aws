import { CUSTOM_MAX, parseCustomProblem, type CustomProblem } from '@dojo/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteCustomProblem, forgetLocal, loadCustomProblems, mergeProblems, moveToAccount, newCustomId, saveCustomProblem } from './customProblems';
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
    expect(saveCustomProblem(mine('my-1'))).toBe('ok');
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

  it('上限と保存の失敗を見分けて返し、前のお題は残る', () => {
    for (let i = 0; i < CUSTOM_MAX; i++) saveCustomProblem(mine(`my-${i}`));
    expect(saveCustomProblem(mine('my-over'))).toBe('limit');
    expect(saveCustomProblem(mine('my-0', '直した'))).toBe('ok');
    vi.stubGlobal('localStorage', { ...storage, setItem: () => { throw new Error('quota'); } });
    expect(saveCustomProblem(mine('my-0', 'x'))).toBe('failed');
    expect(deleteCustomProblem('my-0')).toBe(false);
    expect(loadCustomProblems()).toHaveLength(CUSTOM_MAX);
  });

  it('作った id は、保存して読み直せる形', () => {
    saveCustomProblem(mine(newCustomId()));
    expect(loadCustomProblems()).toHaveLength(1);
  });
});

describe('アカウントへの移動', () => {
  const ids = (all: CustomProblem[]) => all.map((p) => p.id);
  /** 保存先のアカウントの代わり */
  const fakeApi = (account: CustomProblem[] = []) => ({
    account,
    saveCustomProblem: vi.fn(async (p: CustomProblem) => {
      account.splice(0, account.length, p, ...account.filter((q) => q.id !== p.id));
    }),
  });

  it('保存できてからブラウザの分を消し、描いた図は残す', async () => {
    const api = fakeApi();
    saveCustomProblem(mine('my-1'));
    saveGraded('my-1', drawn);
    await moveToAccount(api, mine('my-1'), []);
    expect(api.account).toEqual([mine('my-1')]);
    expect(loadCustomProblems()).toEqual([]);
    expect(openDraft('my-1').previous).toEqual(drawn);
  });

  it('保存に失敗したら、ブラウザの分を消さない', async () => {
    saveCustomProblem(mine('my-1'));
    const api = { saveCustomProblem: async () => { throw new Error('offline'); } };
    await expect(moveToAccount(api, mine('my-1'), [])).rejects.toThrow('offline');
    expect(loadCustomProblems()).toEqual([mine('my-1')]);
  });

  it('前に送れていた同じお題は、二重に送らない', async () => {
    const api = fakeApi([mine('my-1')]);
    saveCustomProblem(mine('my-1'));
    await moveToAccount(api, mine('my-1'), api.account);
    expect(api.saveCustomProblem).not.toHaveBeenCalled();
    expect(loadCustomProblems()).toEqual([]);
  });

  it('同じ id で中身が違えば、どちらも残す。やり直しても増えない', async () => {
    const api = fakeApi([mine('my-1', '別の端末で直した')]);
    for (let i = 0; i < 2; i++) {
      saveCustomProblem(mine('my-1', 'ここで直した'));
      const moved = await moveToAccount(api, mine('my-1', 'ここで直した'), [...api.account]);
      expect(parseCustomProblem(moved)).toEqual(moved);
    }
    expect(api.account.map((p) => p.title).sort()).toEqual(['ここで直した', '別の端末で直した'].sort());
    expect(loadCustomProblems()).toEqual([]);
  });

  it('id を長くしすぎない', async () => {
    const long = `my-${'c'.repeat(40)}`;
    const api = fakeApi([mine(long, 'アカウント')]);
    const moved = await moveToAccount(api, mine(long, 'ブラウザ'), [...api.account]);
    expect(parseCustomProblem(moved)).toEqual(moved);
    expect(api.account).toHaveLength(2);
  });

  it('送っている間に別のタブで直されたお題は、消さずに残す', async () => {
    saveCustomProblem(mine('my-1'));
    const api = { saveCustomProblem: async () => void saveCustomProblem(mine('my-1', '直した')) };
    await moveToAccount(api, mine('my-1'), []);
    expect(loadCustomProblems()).toEqual([mine('my-1', '直した')]);
  });

  it('一覧は作った順に混ぜ、同じ id はアカウントのほうを出す', () => {
    const all = mergeProblems([mine('my-c'), mine('my-a', 'アカウント')], [mine('my-b'), mine('my-a', 'ブラウザ')]);
    expect(ids(all)).toEqual(['my-c', 'my-b', 'my-a']);
    expect(all[2].title).toBe('アカウント');
  });

  it('アカウントで直したら、残っていたブラウザの分だけを片付ける', () => {
    saveCustomProblem(mine('my-1'));
    saveCustomProblem(mine('my-2'));
    forgetLocal('my-1');
    expect(ids(loadCustomProblems())).toEqual(['my-2']);
  });
});

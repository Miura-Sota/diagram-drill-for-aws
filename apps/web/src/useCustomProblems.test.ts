import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { CustomProblem } from '@dojo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { loadCustomProblems, saveCustomProblem } from './customProblems';
import type { CustomProblems } from './useCustomProblems';

const mine = (id: string, title = '題'): CustomProblem => ({ id, title, scenario: '', requirements: ['速くしたい'], palette: ['user', 'route53'], checks: ['dns'] });

/** メールアドレスごとのアカウントの中身 */
let accounts: Record<string, CustomProblem[]>;
let signedIn: string | null;
let refuse: { load?: Error; save?: Error };
const api = {
  customProblems: vi.fn(async () => {
    if (refuse.load) throw refuse.load;
    return [...accounts[signedIn!]];
  }),
  saveCustomProblem: vi.fn(async (p: CustomProblem) => {
    if (refuse.save) throw refuse.save;
    accounts[signedIn!] = [p, ...accounts[signedIn!].filter((q) => q.id !== p.id)];
  }),
  deleteCustomProblem: vi.fn(async (id: string) => {
    accounts[signedIn!] = accounts[signedIn!].filter((q) => q.id !== id);
  }),
};
vi.mock('./session', () => ({ useSession: () => ({ status: 'ready', api, user: signedIn && { email: signedIn } }) }));
const { useCustomProblems } = await import('./useCustomProblems');

/** 何も描かない部品でフックだけを動かすのに要る、最小限の DOM */
function container() {
  const on = { addEventListener() {}, removeEventListener() {} };
  const doc = { nodeType: 9, ...on } as Record<string, unknown>;
  doc.documentElement = { nodeType: 1, ownerDocument: doc, ...on };
  return { nodeType: 1, tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: doc, textContent: '', ...on } as unknown as Element;
}

let now: CustomProblems;
let root: ReturnType<typeof createRoot>;
function Probe({ hash, onList }: { hash: string; onList: boolean }) {
  now = useCustomProblems(hash, onList);
  return null;
}
/** 画面を出し直し、続く処理（お題の移動の間隔を含む）が終わるまで待つ */
const show = async (hash = '#/', onList = true, wait = 5000) => {
  await act(async () => root.render(createElement(Probe, { hash, onList })));
  await act(async () => void (await vi.advanceTimersByTimeAsync(wait)));
};
const signIn = (email: string | null) => {
  signedIn = email;
  return show();
};
const titles = () => now.items.map((p) => p.title);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('HTMLIFrameElement', class {});
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  vi.clearAllMocks();
  accounts = { a: [], b: [] };
  signedIn = null;
  refuse = {};
  root = createRoot(container());
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useCustomProblems', () => {
  it('ログインしていなければブラウザの中だけで使い、API を呼ばない', async () => {
    await show();
    await act(async () => expect(await now.save(mine('my-1'))).toBe('ok'));
    expect(titles()).toEqual(['題']);
    await act(async () => expect(await now.remove('my-1')).toBe(true));
    expect(titles()).toEqual([]);
    expect(api.customProblems).not.toHaveBeenCalled();
    expect(api.saveCustomProblem).not.toHaveBeenCalled();
  });

  it('ログインすると、ブラウザのお題をアカウントへ移す。ログアウトすると、この端末には残らない', async () => {
    accounts.a = [mine('my-b', '別の端末で作った')];
    saveCustomProblem(mine('my-a', '1'));
    saveCustomProblem(mine('my-c', '2'));
    await show();
    await signIn('a');
    expect(titles()).toEqual(['2', '別の端末で作った', '1']);
    expect(now).toMatchObject({ place: 'account', moved: 2, left: null, loading: false, failed: false });
    expect(accounts.a).toHaveLength(3);
    expect(loadCustomProblems()).toEqual([]);

    // 一覧に戻って読み直しても、二重に送らない
    await show('#/my/my-a', false);
    await show();
    expect(api.saveCustomProblem).toHaveBeenCalledTimes(2);
    expect(now.moved).toBe(0);

    await signIn(null);
    expect(titles()).toEqual([]);
    await signIn('b');
    expect(titles()).toEqual([]);
    expect(accounts.b).toEqual([]);
  });

  it('保存・削除はアカウントに行う。失敗は伝え、画面の中身は変えない', async () => {
    await signIn('a');
    await act(async () => expect(await now.save(mine('my-1'))).toBe('ok'));
    expect(titles()).toEqual(['題']);
    expect(loadCustomProblems()).toEqual([]);
    refuse.save = new Error('offline');
    await act(async () => expect(await now.save(mine('my-1', '直した'))).toBe('failed'));
    refuse.save = new ApiError(409, '', 'custom_limit');
    await act(async () => expect(await now.save(mine('my-2'))).toBe('limit'));
    expect(titles()).toEqual(['題']);
    await act(async () => expect(await now.remove('my-1')).toBe(true));
    expect(titles()).toEqual([]);
    expect(accounts.a).toEqual([]);
  });

  it('移せなかったお題はブラウザに残して見せ、もう一度試せる', async () => {
    saveCustomProblem(mine('my-1', '1'));
    saveCustomProblem(mine('my-2', '2'));
    refuse.save = new ApiError(409, '', 'custom_limit');
    await signIn('a');
    expect(now.left).toEqual({ count: 2, reason: 'limit' });
    expect(titles()).toEqual(['2', '1']);
    expect(loadCustomProblems()).toHaveLength(2);
    refuse = {};
    act(() => now.retry());
    await show();
    expect(now).toMatchObject({ left: null, moved: 2 });
    expect(accounts.a).toHaveLength(2);
  });

  it.each([400, 413])('断られたお題（%i）があっても、ほかのお題は移す', async (status) => {
    for (const id of ['my-1', 'my-2', 'my-3']) saveCustomProblem(mine(id, id));
    const save = api.saveCustomProblem.getMockImplementation()!;
    api.saveCustomProblem.mockImplementation(async (p) => {
      if (p.id === 'my-2') throw new ApiError(status, '');
      await save(p);
    });
    await signIn('a');
    api.saveCustomProblem.mockImplementation(save);
    expect(accounts.a.map((p) => p.id).sort()).toEqual(['my-1', 'my-3']);
    expect(now).toMatchObject({ moved: 2, left: { count: 1, reason: 'failed' } });
    expect(titles()).toEqual(['my-3', 'my-2', 'my-1']);
  });

  it('アカウントを読めなければ、お題を送らずに失敗を伝える。読めていない間の保存は、読み直してから見せる', async () => {
    accounts.a = [mine('my-1', '前からある')];
    saveCustomProblem(mine('my-2', 'ブラウザ'));
    refuse.load = new Error('offline');
    await signIn('a');
    expect(now).toMatchObject({ failed: true, loading: false });
    expect(titles()).toEqual(['ブラウザ']);
    expect(api.saveCustomProblem).not.toHaveBeenCalled();
    refuse = {};
    await act(async () => expect(await now.save(mine('my-3', '新しい'))).toBe('ok'));
    await show();
    expect(now.failed).toBe(false);
    expect(titles()).toEqual(['新しい', 'ブラウザ', '前からある']);
  });

  it('お題のURLを直接開いたときも読み込む。続けて別のお題へ移っても読み直さない', async () => {
    signedIn = 'a';
    accounts.a = [mine('my-1')];
    await show('#/my/my-1', false);
    expect(titles()).toEqual(['題']);
    await show('#/my/my-1/edit', false);
    expect(api.customProblems).toHaveBeenCalledTimes(1);
  });

  it('移している途中で人が変わったら、残りを次の人のアカウントに送らない', async () => {
    for (const id of ['my-1', 'my-2', 'my-3']) saveCustomProblem(mine(id));
    signedIn = 'a';
    await show('#/', true, 10);
    expect(accounts.a).toHaveLength(1);
    await signIn(null);
    expect(accounts.a).toHaveLength(1);
    expect(titles()).toHaveLength(2);
  });
});

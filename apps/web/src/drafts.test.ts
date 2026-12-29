import { ACCOUNT_LEAVING, DRAFT_CONFLICT, NO_PROBLEM, type Diagram, type DraftVersion } from '@dojo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { compare, contentMark, countUnsaved, DraftFile, forgetSaved, SEND_EVERY_MS, sendAll, sendLeft, type Base } from './drafts';
import { openDraft, readDraft, rememberUser, saveDraft, saveGraded } from './storage';

const P = 'static-site';
const pic = (...ids: string[]): Diagram => ({ nodes: ids.map((id, i) => ({ id, serviceId: 's3', x: i * 200, y: 0, w: 120, h: 64, options: {} })), edges: [] });
const blank = pic();
const ids = (d: Diagram | null | undefined) => d?.nodes.map((n) => n.id).join('') ?? null;

/** 人ごとのアカウントの中身。サーバーと同じく、もとの版が違えば断る */
let accounts: Record<string, Record<string, DraftVersion>>;
/** 次の保存で起こすこと。lost: 保存はできたが返事が届かない */
let next: ('lost' | Error)[];
let offline: boolean;
let sends: number;
/** アカウントの図を読むのにかかる時間 */
let slow: number;
/** 図の保存にかかる時間 */
let slowSave: number;
const api = {
  draft: async (id: string, owner: string) => {
    // 返事に入るのは、頼んだ時点の図
    const then = accounts[owner]?.[id] ?? null;
    if (slow) await new Promise((r) => setTimeout(r, slow));
    if (offline) throw new Error('offline');
    return then;
  },
  saveDraft: async (id: string, d: DraftVersion, base: string | null, owner: string) => {
    sends++;
    if (slowSave) await new Promise((r) => setTimeout(r, slowSave));
    if (offline) throw new Error('offline');
    const what = next.shift();
    if (what instanceof Error) throw what;
    const mine = (accounts[owner] ??= {});
    if ((mine[id]?.rev ?? null) !== base) throw new ApiError(409, '', DRAFT_CONFLICT);
    mine[id] = structuredClone(d);
    if (what === 'lost') throw new Error('no response');
  },
};
const saved = (owner = 'me', id = P) => accounts[owner]?.[id];

/** 端末ごとのブラウザの中身 */
const device = () => new Map<string, string>();
let store: Map<string, string>;
const use = (d: Map<string, string>) => (store = d);
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** お題を開く。canvas は、画面に出ている図 */
async function open(owner = 'me', wait = true) {
  const s = { canvas: openDraft(P, owner).diagram, file: new DraftFile(P, owner), draw: (d: Diagram) => (s.canvas = d, s.file.set(d)), leave: async () => (s.file.close(), settle(1000)) };
  s.file.onTake = (d) => (s.canvas = d.graded ? blank : d.diagram);
  s.file.connect(api, owner);
  if (wait) await settle();
  return s;
}

beforeEach(() => {
  vi.useFakeTimers();
  accounts = {};
  next = [];
  offline = false;
  sends = 0;
  slow = 0;
  slowSave = 0;
  use(device());
  vi.stubGlobal('localStorage', {
    get length() { return store.size; },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  rememberUser('me');
});
afterEach(async () => {
  await settle(SEND_EVERY_MS * 2);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ほかの端末で続きを描く', () => {
  it('PCで描いて離れると、スマホで続きから開く。その続きも、PCで開ける', async () => {
    const pc = store;
    const a = await open();
    a.draw(pic('a'));
    await a.leave();
    const phone = use(device());
    const b = await open();
    expect(ids(b.canvas)).toBe('a');
    b.draw(pic('a', 'b'));
    await b.leave();
    use(pc);
    const c = await open();
    expect(ids(c.canvas)).toBe('ab');
    expect(c.file.other).toBeNull();
    await c.leave();
    expect(sends).toBe(2);
    use(phone);
  });

  it('閉じるときの返事が届かなくても、ほかの端末が何度描き足しても、選ばせずに続きを出す', async () => {
    const pc = store;
    const a = await open();
    a.draw(pic('a'));
    next = ['lost'];
    await a.leave();
    use(device());
    const b = await open();
    for (const more of ['b', 'c', 'd']) {
      b.draw(pic('a', more));
      await settle(SEND_EVERY_MS);
    }
    await b.leave();
    use(pc);
    const c = await open();
    expect(c.file.other).toBeNull();
    expect(ids(c.canvas)).toBe('ad');
    await c.leave();
  });

  it('返事が届かなかった版のあとに描き足しても、自分の図とぶつからない', async () => {
    const a = await open();
    a.draw(pic('a'));
    next = ['lost'];
    await a.file.send();
    a.draw(pic('a', 'b'));
    await a.file.send();
    expect(a.file.other).toBeNull();
    expect(ids(saved().diagram)).toBe('ab');
    await a.leave();
  });

  it('描いている間は1分に1回まで。離れるときは続けて呼ばれても1回だけ、同じ図は送らない', async () => {
    const a = await open();
    for (let i = 0; i < 60; i++) {
      a.draw(pic('a', `${i}`));
      await settle(1000);
    }
    expect(sends).toBe(1);
    a.draw(pic('z'));
    void a.file.send();
    void a.file.send();
    await a.leave();
    await (await open()).leave();
    expect(sends).toBe(2);
  });

  it('採点が済んだ図は、ほかの端末では白紙から始めて「前回の図」にする。開いただけでは上書きしない', async () => {
    const a = await open();
    a.draw(pic('a'));
    a.file.grade(pic('a'));
    await a.leave();
    expect(saved().graded).toBe(true);
    // 描いた端末で開き直しても、白紙で上書きしない
    await (await open()).leave();
    use(device());
    const b = await open();
    expect(ids(b.canvas)).toBe('');
    expect(ids(openDraft(P, 'me').previous)).toBe('a');
    await b.leave();
    expect(sends).toBe(1);
  });

  it('図を消すと、アカウントも白紙になり、ほかの端末の古い図が戻らない', async () => {
    const pc = store;
    const a = await open();
    a.draw(pic('a'));
    await a.leave();
    use(device());
    const b = await open();
    b.draw(blank);
    await b.leave();
    expect(ids(saved().diagram)).toBe('');
    use(pc);
    const c = await open();
    expect(ids(c.canvas)).toBe('');
    await c.leave();
    expect(ids(saved().diagram)).toBe('');
  });

  it('開いたままの画面に戻ると、しばらくたっていれば確かめ直す', async () => {
    const a = await open();
    a.draw(pic('a'));
    await a.file.send();
    accounts.me[P] = { ...saved(), rev: 'x-1', past: [saved().rev], diagram: pic('b') };
    a.file.recheck();
    await settle();
    expect(ids(a.canvas)).toBe('a');
    await settle(SEND_EVERY_MS + 1);
    a.file.recheck();
    await settle();
    expect(ids(a.canvas)).toBe('b');
    await a.leave();
  });

  it.each([
    ['確かめている間に保存が終わった', 1000, 0],
    ['確かめ終わっても、まだ保存の途中', 1000, 3000],
  ])('%sとき、古い返事で図を戻さない', async (_, read, write) => {
    const a = await open();
    a.draw(pic('a'));
    await a.file.send();
    await settle(SEND_EVERY_MS + 1);
    slow = read;
    slowSave = write;
    a.file.recheck();
    a.draw(pic('a', 'b'));
    void a.file.send();
    await settle(2000);
    a.draw(pic('a', 'b', 'c'));
    await settle(SEND_EVERY_MS * 2);
    expect(ids(a.canvas)).toBe('abc');
    expect(ids(readDraft(P, 'me'))).toBe('abc');
    expect(ids(saved()?.diagram)).toBe('abc');
    expect(a.file.other).toBeNull();
    await a.leave();
  });

  it('続けて確かめたとき、先に頼んで遅れて届いた古い図に戻さない', async () => {
    const a = await open();
    a.draw(pic('a'));
    await a.file.send();
    await settle(SEND_EVERY_MS + 1);
    slow = 1000;
    a.file.recheck();
    accounts.me[P] = { ...saved()!, diagram: pic('a', 'b'), rev: 'other-1', past: [saved()!.rev] };
    slow = 100;
    a.file.recheck();
    await settle(2000);
    expect(ids(a.canvas)).toBe('ab');
    await a.leave();
  });
});

describe('両方の端末で描いていたとき', () => {
  /** PCとスマホが、同じ版から別々に描き足した */
  const both = async () => {
    const pc = store;
    const a = await open();
    a.draw(pic('a'));
    await a.leave();
    offline = true;
    const a2 = await open();
    a2.draw(pic('a', 'p'));
    await a2.leave();
    offline = false;
    use(device());
    const b = await open();
    b.draw(pic('a', 's'));
    await b.leave();
    use(pc);
    return open();
  };

  it.each([['mine', 'ap'], ['other', 'as']] as const)('%s を選ぶまでどちらも消さず、選んだほうをアカウントに残す', async (which, want) => {
    const c = await both();
    expect(ids(c.canvas)).toBe('ap');
    expect(ids(c.file.other?.diagram)).toBe('as');
    // 選ばずに離れても、送らず、次に開いたときにまた聞く
    c.draw(pic('a', 'p'));
    await c.leave();
    await sendLeft(api, 'me');
    expect(ids(saved().diagram)).toBe('as');
    const d = await open();
    d.file.choose(which);
    await settle();
    expect(d.file.other).toBeNull();
    expect(ids(saved().diagram)).toBe(want);
    expect(ids(readDraft(P, 'me'))).toBe(want);
    await d.leave();
  });

  it('アカウントを確かめる前に描き始めていたら、黙って替えない', async () => {
    accounts.me = { [P]: { rev: 'x-1', past: [], graded: false, diagram: pic('b') } };
    slow = 1000;
    const a = await open('me', false);
    a.draw(pic('a'));
    await settle(slow);
    expect(ids(a.canvas)).toBe('a');
    expect(ids(a.file.other?.diagram)).toBe('b');
    await a.leave();
  });

  it.each([false, true])('離れた画面の確かめが遅れて終わっても、開き直して描いた図を上書きしない（離れる前に描いた: %s）', async (drew) => {
    const first = await open();
    first.draw(pic('a'));
    await first.leave();
    slow = 1000;
    const old = await open('me', false);
    if (drew) {
      old.draw(pic('a', 'b'));
      next = [new ApiError(409, '', DRAFT_CONFLICT)];
    }
    old.file.close();
    await settle(500);
    const now = await open('me', false);
    offline = true;
    now.draw(pic('a', 'b', 'c'));
    await settle(400);
    expect(ids(readDraft(P, 'me'))).toBe('abc');
    offline = false;
    // 離れた画面の確かめだけが終わったところ
    await settle(300);
    expect(ids(readDraft(P, 'me'))).toBe('abc');
    await settle(2000);
    expect(ids(readDraft(P, 'me'))).toBe('abc');
    slow = 0;
    await now.leave();
    expect(ids(saved().diagram)).toBe('abc');
  });

  it('描いている間にほかの端末が保存したら、上書きせずに聞く', async () => {
    const a = await open();
    a.draw(pic('a'));
    await a.file.send();
    accounts.me[P] = { ...saved(), rev: 'x-1', past: [saved().rev], diagram: pic('b') };
    a.draw(pic('a', 'c'));
    await a.file.send();
    expect(ids(a.file.other?.diagram)).toBe('b');
    expect(ids(saved().diagram)).toBe('b');
    await a.leave();
  });

  it('古いタブが、別のタブで取り込んだ図を黙って上書きしない', async () => {
    const old = await open();
    old.draw(pic('a'));
    await old.file.send();
    accounts.me[P] = { ...saved(), rev: 'x-1', past: [saved().rev], diagram: pic('b') };
    const tab = await open();
    expect(ids(tab.canvas)).toBe('b');
    old.draw(pic('a', 'c'));
    await settle(300);
    // 古いタブが送る前に閉じられても、次に開いたときに気づく
    const again = await open();
    expect(ids(again.file.other?.diagram)).toBe('b');
    expect(ids(saved().diagram)).toBe('b');
    for (const s of [old, tab, again]) await s.leave();
  });
});

describe('ログインとログアウト', () => {
  it('ログインする前に描いた図は、開いたときにアカウントへ移し、ログインしていない人の図としては残さない', async () => {
    saveDraft(P, pic('a'));
    const a = await open();
    expect(ids(a.canvas)).toBe('a');
    expect(ids(saved().diagram)).toBe('a');
    expect(readDraft(P)).toBeNull();
    await a.leave();
  });

  it('描いている途中でログインしたら、画面はそのままでアカウントへ保存する', async () => {
    const file = new DraftFile(P, null);
    file.onTake = vi.fn();
    file.set(pic('a'));
    file.connect(api, 'me');
    await settle();
    expect(ids(saved().diagram)).toBe('a');
    expect(file.onTake).not.toHaveBeenCalled();
    file.close();
    await settle();
  });

  it('ログインする前の図と、アカウントの図や残っていた図が違えば、選んでもらう', async () => {
    accounts.me = { [P]: { rev: 'x-1', past: [], graded: false, diagram: pic('b') } };
    saveDraft(P, pic('a'));
    const a = await open();
    expect(a.file.other).toMatchObject({ from: 'account' });
    await a.leave();
    saveDraft(P, pic('c'));
    const b = await open();
    expect(b.file.other).toMatchObject({ from: 'browser' });
    expect(ids(b.canvas)).toBe('a');
    b.file.choose('other');
    await settle();
    expect(readDraft(P)).toBeNull();
    // 次に、アカウントの図との間で選ぶ
    expect(b.file.other).toMatchObject({ from: 'account' });
    b.file.choose('mine');
    await settle();
    expect(ids(saved().diagram)).toBe('c');
    await b.leave();
  });

  it('ログアウトすると保存済みの図だけを消す。まだの図は本人にだけ出し、次の人のアカウントに混ぜない', async () => {
    const a = await open();
    a.draw(pic('a'));
    // 描いてすぐログアウトしても、先に送る
    const out = sendAll(api, 'me');
    await settle(1000);
    await out;
    expect(countUnsaved('me')).toBe(0);
    forgetSaved('me');
    rememberUser(null);
    await a.leave();
    expect([...store.keys()]).toEqual([]);

    rememberUser('me');
    const b = await open();
    expect(ids(b.canvas)).toBe('a');
    offline = true;
    b.draw(pic('a', 'b'));
    const out2 = sendAll(api, 'me');
    await settle(1000);
    await out2;
    expect(countUnsaved('me')).toBe(1);
    forgetSaved('me');
    rememberUser(null);
    await b.leave();
    expect(ids(openDraft(P).diagram)).toBe('');

    offline = false;
    rememberUser('you');
    const c = await open('you');
    expect(ids(c.canvas)).toBe('');
    await c.leave();
    expect(saved('you')).toBeUndefined();

    rememberUser('me');
    const d = await open();
    expect(ids(d.canvas)).toBe('ab');
    expect(ids(saved().diagram)).toBe('ab');
    await d.leave();
  });

  it('アカウントに無い「前回の図」は、ログアウトしても消さない', async () => {
    const a = await open();
    a.file.grade(pic('g'));
    a.draw(pic('a'));
    await a.leave();
    forgetSaved('me');
    expect([...store.keys()].filter((k) => k.startsWith('dojo:@'))).toEqual([`dojo:@me:graded:${P}`]);
  });

  it('保存の返事がログアウトのあとに届いたら、その時点で消す', async () => {
    const a = await open();
    a.draw(pic('a'));
    a.file.flush();
    const sent = a.file.send();
    rememberUser(null);
    await sent;
    expect(store.size).toBe(0);
    await a.leave();
  });
});

describe('保存できないとき', () => {
  it('つながらなければ端末に残して知らせ、次の機会に送る', async () => {
    offline = true;
    const a = await open();
    a.draw(pic('a'));
    await a.leave();
    expect(a.file.status).toBe('failed');
    offline = false;
    const left = sendLeft(api, 'me');
    await settle(1000);
    await left;
    expect(ids(saved().diagram)).toBe('a');
    expect(countUnsaved('me')).toBe(0);
  });

  it('大きすぎる図は送らずに知らせ、小さくすれば送る', async () => {
    const a = await open();
    a.draw(pic(...Array.from({ length: 100 }, (_, i) => `${i}`.padStart(64, 'x'))));
    a.file.set({ ...a.canvas, edges: a.canvas.nodes.slice(1).map((n, i) => ({ id: `e${i}`, from: a.canvas.nodes[0].id, to: n.id })) });
    await a.file.send();
    expect(a.file.status).toBe('large');
    expect(sends).toBe(0);
    a.draw(pic('a'));
    await a.file.send();
    expect(a.file.status).toBe('ok');
    await a.leave();
  });

  it('退会の途中だと伝える。ほかの端末で消したお題の図は、残さない', async () => {
    const a = await open();
    a.draw(pic('a'));
    next = [new ApiError(409, '', ACCOUNT_LEAVING)];
    await a.file.send();
    expect(a.file.status).toBe('leaving');
    next = [new ApiError(404, '', NO_PROBLEM)];
    await a.leave();
    expect(countUnsaved('me')).toBe(0);
  });

  it('ブラウザに残した図が壊れていても開ける。もとの版が読めなければ、上書きせずに聞く', async () => {
    accounts.me = { [P]: { rev: 'x-1', past: [], graded: false, diagram: pic('b') } };
    for (const bad of ['{', '1', '{"diagram":1}', 'null']) {
      store.set(`dojo:@me:draft:${P}`, bad);
      const a = await open();
      expect(ids(a.canvas)).toBe('b');
      await a.leave();
    }
    store.set(`dojo:@me:draft:${P}`, JSON.stringify({ diagram: pic('a'), base: { rev: 1, sent: [1], past: 'x' } }));
    const a = await open();
    expect(ids(a.file.other?.diagram)).toBe('b');
    await a.leave();
  });
});

describe('compare', () => {
  const d = (diagram: Diagram, graded = false) => ({ diagram, graded });
  const base = (rev: string, diagram: Diagram): Base => ({ rev, saved: contentMark(d(diagram)), past: [], sent: [] });
  const remote = (rev: string, diagram: Diagram, past: string[] = []): DraftVersion => ({ rev, past, ...d(diagram) });
  it.each([
    ['どちらも無い', null, base('a-1', blank), null, 'nothing'],
    ['アカウントに無い', d(pic('a')), base('a-1', blank), null, 'send'],
    ['中身が同じ', d(pic('a')), base('a-1', blank), remote('b-1', pic('a')), 'nothing'],
    ['採点の印だけ違う', d(pic('a'), true), base('a-1', pic('a')), remote('a-1', pic('a')), 'send'],
    ['こちらは白紙で、ほかの端末が描いた', d(blank), base('a-1', pic('a')), remote('b-1', pic('b')), 'take'],
    ['こちらが描き足し、ほかの端末は消した', d(pic('a')), base('a-1', pic('b')), remote('b-1', blank), 'send'],
  ] as const)('%s', (_, local, b, r, want) => {
    expect(compare(local, b, r).todo).toBe(want);
  });
});

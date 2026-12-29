import { beforeEach, describe, expect, it, vi } from 'vitest';
import { countOnce } from './counts';

const store = new Map<string, string>();
const send = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
const count = (id: string, ...kinds: Parameters<typeof countOnce>[2]) => countOnce('https://api.example.com', id, kinds, send as unknown as typeof fetch);
const sent = () => send.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
const settle = () => new Promise((r) => setTimeout(r));

beforeEach(() => {
  store.clear();
  send.mockClear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  vi.stubGlobal('navigator', { webdriver: false, userAgent: 'Mozilla/5.0 Chrome/140.0 Safari/537.36' });
  return () => vi.unstubAllGlobals();
});

describe('お題ごとの人数', () => {
  it('同じブラウザは、お題と種類ごとに1回だけ送る。送るのはお題の id と種類だけ', () => {
    count('a', 'opened');
    count('a', 'opened');
    count('a', 'graded');
    count('a', 'graded', 'perfect');
    count('b', 'opened');
    expect(sent()).toEqual([
      { problemId: 'a', kinds: ['opened'] },
      { problemId: 'a', kinds: ['graded'] },
      { problemId: 'a', kinds: ['perfect'] },
      { problemId: 'b', kinds: ['opened'] },
    ]);
    const [url, init] = send.mock.calls[0];
    expect(url).toBe('https://api.example.com/counts');
    // 先に確かめの通信（preflight）が要る指定を付けない
    expect(init.headers).toBeUndefined();
    expect(init.credentials).toBe('omit');
  });

  it('自動テストや検索サイトの閲覧は送らない', () => {
    for (const nav of [{ webdriver: true, userAgent: 'Mozilla/5.0' }, { webdriver: false, userAgent: 'HeadlessChrome/140' }, { webdriver: false, userAgent: 'Googlebot/2.1' }]) {
      vi.stubGlobal('navigator', nav);
      count('a', 'opened');
    }
    expect(send).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('印を残せないブラウザでは送らない', () => {
    vi.stubGlobal('localStorage', undefined);
    count('a', 'opened');
    expect(send).not.toHaveBeenCalled();
  });

  it('断られたとき（429）だけ、その種類の印を戻す。ほかの失敗では戻さず、例外も出さない', async () => {
    count('a', 'opened');
    send.mockResolvedValueOnce(new Response(null, { status: 429 }));
    count('a', 'graded');
    await settle();
    expect(store.get('dojo:counted:a')).toBe('["opened"]');
    send.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    count('b', 'opened');
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    count('c', 'opened');
    await settle();
    expect(store.get('dojo:counted:b')).toBe('["opened"]');
    expect(store.get('dojo:counted:c')).toBe('["opened"]');
  });
});

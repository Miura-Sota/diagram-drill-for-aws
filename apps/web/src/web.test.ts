import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SERVICES } from '@dojo/shared';
import { ApiError, createApi } from './api';
import { authErrorMessage } from './authErrors';
import { ReviewBody, reviewErrorMessage } from './components/AiReview';
import { nodeLayout } from './components/geometry';
import { parseConfig } from './config';
import { serviceIcon } from './serviceIcons';

const valid = { apiUrl: 'https://abc.execute-api.ap-northeast-1.amazonaws.com/', userPoolId: 'ap-northeast-1_AbC123', userPoolClientId: 'abc123def' };

describe('parseConfig', () => {
  it('正しい設定を受け付け、末尾のスラッシュを落とす', () => {
    expect(parseConfig(valid)).toEqual({ ...valid, apiUrl: 'https://abc.execute-api.ap-northeast-1.amazonaws.com', aiReview: false });
  });

  it('AIレビューは true のときだけ有効', () => {
    expect(parseConfig({ ...valid, aiReview: true })?.aiReview).toBe(true);
    expect(parseConfig({ ...valid, aiReview: 'true' })?.aiReview).toBe(false);
  });

  it('開発用に http://localhost は許す', () => {
    expect(parseConfig({ ...valid, apiUrl: 'http://localhost:3000' })).not.toBeNull();
  });

  it.each([
    ['null', null],
    ['項目が足りない', { apiUrl: valid.apiUrl }],
    ['http（localhost以外）', { ...valid, apiUrl: 'http://example.com' }],
    ['javascript: URL', { ...valid, apiUrl: 'javascript:alert(1)' }],
    ['URLでない', { ...valid, apiUrl: 'not a url' }],
    ['プールIDの形が違う', { ...valid, userPoolId: 'pool' }],
    ['クライアントIDの形が違う', { ...valid, userPoolClientId: 'ABC-123' }],
    ['空文字（環境変数未設定）', { apiUrl: '', userPoolId: '', userPoolClientId: '' }],
  ])('%s は null', (_, input) => {
    expect(parseConfig(input)).toBeNull();
  });
});

describe('createApi', () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  it('IDトークンを付けて提出する', async () => {
    const f = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => ok({ score: 80, passed: 4, total: 5, results: [] }));
    const api = createApi('https://api.example.com', async () => 'TOKEN', f as typeof fetch);
    const r = await api.submit('static-site', { nodes: [], edges: [] });
    expect(r.score).toBe(80);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://api.example.com/submissions');
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer TOKEN');
    expect(init!.method).toBe('POST');
  });

  it('未ログインなら呼ばずに 401', async () => {
    const f = vi.fn();
    const api = createApi('https://api.example.com', async () => null, f as unknown as typeof fetch);
    await expect(api.submit('x', { nodes: [], edges: [] })).rejects.toMatchObject({ status: 401 });
    expect(f).not.toHaveBeenCalled();
  });

  it('エラー応答は ApiError', async () => {
    const api = createApi('https://api.example.com', async () => 't', (async () => new Response('{}', { status: 400 })) as typeof fetch);
    await expect(api.submit('x', { nodes: [], edges: [] })).rejects.toBeInstanceOf(ApiError);
  });

  it('履歴はクエリを組み立て、形の合わない項目を捨てる', async () => {
    const f = vi.fn(async (_url: string | URL | Request) =>
      ok({
        items: [
          { problemId: 'a', score: 90, createdAt: '2026-12-22T00:00:00Z' },
          { bad: true },
          { problemId: 'b', score: 50, createdAt: 'not-a-date' },
          { problemId: 'c', score: null, createdAt: '2026-12-22T00:00:00Z' },
        ],
        nextToken: 'n1',
      }),
    );
    const api = createApi('https://api.example.com', async () => 't', f as typeof fetch);
    const r = await api.history({ problemId: 'static-site', nextToken: 'abc' });
    expect(f.mock.calls[0][0]).toBe('https://api.example.com/submissions?problemId=static-site&nextToken=abc');
    expect(r.items).toHaveLength(1);
    expect(r.nextToken).toBe('n1');
  });

  it('最高点は形の合わない項目を捨て、itemsが無くても落ちない', async () => {
    const good = { problemId: 'a', score: 90, createdAt: '2026-12-22T00:00:00Z' };
    const f = vi.fn(async (_url: string | URL | Request) => ok({ items: [good, { problemId: 'b', score: '100' }, null] }));
    const api = createApi('https://api.example.com', async () => 't', f as typeof fetch);
    expect(await api.bestScores()).toEqual([good]);
    expect(f.mock.calls[0][0]).toBe('https://api.example.com/best-scores');
    f.mockResolvedValueOnce(ok({}));
    expect(await api.bestScores()).toEqual([]);
  });
});

describe('AIレビューのAPI', () => {
  const usage = { used: 1, limit: 5, resetAt: '2026-12-22T15:00:00.000Z' };
  const review = { summary: '全体', good: ['良い'], improve: [{ point: '直す', reason: '理由' }] };
  const respond = (status: number, body: string) => (async () => new Response(body, { status })) as typeof fetch;
  const api = (f: typeof fetch) => createApi('https://api.example.com', async () => 't', f);
  const empty = { nodes: [], edges: [] };

  it('講評と回数を返す', async () => {
    expect(await api(respond(200, JSON.stringify({ review, usage }))).review('static-site', empty)).toEqual({ review, usage });
    expect(await api(respond(200, JSON.stringify({ usage }))).reviewUsage()).toEqual(usage);
  });

  it.each([{ review }, { usage }, { review: { summary: '' }, usage }, null])('壊れた応答はエラー: %j', async (body) => {
    await expect(api(respond(200, JSON.stringify(body))).review('static-site', empty)).rejects.toMatchObject({ status: 502 });
  });

  it('断られた理由を文言に出し分ける', async () => {
    const message = async (status: number, body: string) =>
      reviewErrorMessage(await api(respond(status, body)).review('static-site', empty).catch((e) => e));
    expect(await message(429, '{"code":"daily_limit"}')).toContain('無料分を使い切りました');
    expect(await message(429, '{"code":"total_limit"}')).toContain('受付を終えました');
    expect(await message(502, '{"code":"review_failed"}')).toContain('回数は減っていない');
    expect(await message(504, '{"code":"review_timeout"}')).toContain('時間がかかりすぎた');
    // API Gateway の流量制限や打ち切りは理由が付かない。使い切ったとも、減っていないとも言わない
    for (const [status, body] of [[429, '{"message":"Too Many Requests"}'], [504, 'timeout']] as const) {
      expect(await message(status, body)).toContain('少し待ってから');
    }
  });
});

describe('ReviewBody', () => {
  const html = (stale: boolean) =>
    renderToStaticMarkup(
      createElement(ReviewBody, { stale, review: { summary: '<img src=x onerror=alert(1)>', good: [], improve: [{ point: 'p', reason: '' }] } }),
    );
  it('AIの文章をHTMLとして扱わない', () => {
    expect(html(false)).not.toContain('<img');
    expect(html(false)).toContain('&lt;img');
  });
  it('空の見出しは出さず、図が変わったら知らせる', () => {
    expect(html(false)).not.toContain('良い点');
    expect(html(false)).not.toContain('図が変わっています');
    expect(html(true)).toContain('図が変わっています');
  });
});

describe('authErrorMessage', () => {
  it('既知のエラーは日本語にする', () => {
    expect(authErrorMessage({ name: 'NotAuthorizedException' })).toBe('メールアドレスかパスワードが違います');
  });
  it('未知のエラーやプロトタイプ名は汎用の文言', () => {
    expect(authErrorMessage({ name: 'constructor' })).toBe('うまくいきませんでした。もう一度試してください');
    expect(authErrorMessage(null)).toBe('うまくいきませんでした。もう一度試してください');
  });
});

describe('serviceIcon', () => {
  it('すべてのサービスにアイコンがある', () => {
    expect(SERVICES.filter((s) => !serviceIcon(s.id)).map((s) => s.id)).toEqual([]);
  });
  it('未知のIDやプロトタイプ名では undefined', () => {
    expect(serviceIcon('constructor')).toBeUndefined();
  });
});

describe('nodeLayout', () => {
  const sizes = [[120, 64], [80, 48], [400, 48], [80, 400], [400, 400]];
  it.each(sizes)('%i x %i の枠にアイコンと文字が収まる', (w, h) => {
    for (const hasOptions of [false, true]) {
      const { icon, labelY, optionsY } = nodeLayout({ x: 10, y: 20, w, h }, hasOptions);
      expect(icon.x).toBeGreaterThanOrEqual(10);
      expect(icon.x + icon.size).toBeLessThanOrEqual(10 + w);
      expect(icon.y).toBeGreaterThanOrEqual(20);
      expect(icon.size).toBeLessThanOrEqual(64);
      expect(labelY).toBeGreaterThan(icon.y + icon.size);
      expect(hasOptions ? optionsY + 5 : labelY + 6).toBeLessThanOrEqual(20 + h);
    }
  });
});

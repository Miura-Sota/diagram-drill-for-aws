import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { findProblem, findService, frameAround, PROBLEMS, scoreProblem, SERVICES, type Diagram, type ReasonReview } from '@dojo/shared';
import { ApiError, createApi, requestLeave, requestSignUp, type Api } from './api';
import type { Auth } from './auth';
import { authErrorMessage, leaveErrorMessage } from './authErrors';
import { bestOf, CustomStatus } from './App';
import { Editor } from './components/Editor';
import { About } from './components/About';
import { AccountPage } from './components/AccountPage';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AiReview, ReviewBody } from './components/AiReview';
import { nodeLayout } from './components/geometry';
import { ReasonReviewBody, Reasons } from './components/Reasons';
import { Practice } from './components/Practice';
import { Result } from './components/Result';
import { remainingText, reviewErrorMessage, type ReviewQuota } from './hooks';
import { itemNames } from './components/names';
import { clampView, fitView, frameSpot, freeSpot, grab, IDENTITY, isVisible, moveItems, pickTarget, toWorld, viewWith } from './components/view';
import { parseConfig } from './config';
import { AuthDialog } from './components/AuthDialog';
import { Terms } from './components/Terms';
import { serviceIcon } from './serviceIcons';
import { clearJustLeft, markJustLeft, saveReason } from './storage';
import css from './styles.css?raw';
import indexHtml from '../index.html?raw';
import readme from '../../../README.md?raw';

const valid = { apiUrl: 'https://abc.execute-api.ap-northeast-1.amazonaws.com/', userPoolId: 'ap-northeast-1_AbC123', userPoolClientId: 'abc123def' };

describe('画面が真っ白にならないための備え', () => {
  it('iPhone の Chrome に、文字の部品を差し替えさせない', () => {
    expect(indexHtml).toContain('<meta name="chrome" content="nointentdetection" />');
  });

  it('アプリ全体でエラーが起きたら、読み込み直すボタンを出す', () => {
    const boundary = new ErrorBoundary({ whole: true, children: null });
    boundary.state = ErrorBoundary.getDerivedStateFromError(new Error('x'));
    expect(renderToStaticMarkup(boundary.render())).toContain('読み込み直す</button>');
  });
});

describe('退会したあとの画面', () => {
  it('退会して読み込み直した直後だけ、「退会しました」を出す', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    const html = () => renderToStaticMarkup(createElement(AccountPage));
    expect(html()).not.toContain('退会しました');
    markJustLeft();
    expect(html()).toContain('<h1>退会しました</h1>');
    clearJustLeft();
    expect(html()).not.toContain('退会しました');
    vi.unstubAllGlobals();
  });
});

describe('parseConfig', () => {
  it('正しい設定を受け付け、末尾のスラッシュを落とす', () => {
    expect(parseConfig(valid)).toEqual({ ...valid, apiUrl: 'https://abc.execute-api.ap-northeast-1.amazonaws.com', aiReview: false, signUp: true });
  });

  it('新規登録は、false のときだけ入口を閉じる', () => {
    expect(parseConfig({ ...valid, signUp: false })?.signUp).toBe(false);
    expect(parseConfig({ ...valid, signUp: true })?.signUp).toBe(true);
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

describe('自分のお題のAPI', () => {
  const p = { id: 'my-1', title: '題', scenario: '', requirements: ['あ'], palette: ['user', 'route53'], checks: ['dns'] };
  const setup = (body: unknown) => {
    const f = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status: 200 }));
    return { f, api: createApi('https://api.example.com', async () => 't', f as typeof fetch) };
  };

  it('壊れたお題だけを捨てる。応答の形が違えば、0問とみなさず失敗にする', async () => {
    expect(await setup({ items: [p, { id: 'my-2' }, null] }).api.customProblems()).toEqual([p]);
    await expect(setup({}).api.customProblems()).rejects.toMatchObject({ status: 502 });
  });

  it('お題ごとの窓口に、保存と削除を送る', async () => {
    const { f, api } = setup({});
    await api.saveCustomProblem(p);
    await api.deleteCustomProblem('my-1');
    expect(f.mock.calls.map(([url, init]) => [init!.method, url])).toEqual([
      ['PUT', 'https://api.example.com/custom-problems/my-1'],
      ['DELETE', 'https://api.example.com/custom-problems/my-1'],
    ]);
    expect(JSON.parse(f.mock.calls[0][1]!.body as string)).toEqual(p);
  });
});

describe('描きかけの図のAPI', () => {
  const setup = (body: unknown, status = 200) => {
    const f = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
    const token = vi.fn(async (owner?: string) => (owner === 'me' ? 't' : null));
    return { f, api: createApi('https://api.example.com', token, f as typeof fetch) };
  };
  const draft = { rev: 'a-1', past: [], graded: false, diagram: findProblem('static-site')!.modelAnswer };

  it('無いときだけ null。壊れた図は「まだ無い」とみなさず、失敗にする', async () => {
    expect(await setup({ draft: null }).api.draft('static-site', 'me')).toBeNull();
    expect(await setup({ draft }).api.draft('static-site', 'me')).toMatchObject({ rev: 'a-1', graded: false });
    for (const bad of [{}, { draft: { ...draft, rev: 1 } }, { draft: { ...draft, diagram: {} } }]) await expect(setup(bad).api.draft('static-site', 'me')).rejects.toMatchObject({ status: 502 });
  });

  it('別のタブでほかの人に入れ替わっていたら、送らない', async () => {
    const { f, api } = setup({});
    await api.saveDraft('static-site', draft, null, 'me');
    expect(f.mock.calls[0][1]).toMatchObject({ method: 'PUT', keepalive: true });
    expect(JSON.parse(f.mock.calls[0][1]!.body as string)).toEqual({ ...draft, base: null });
    await expect(api.saveDraft('static-site', draft, null, 'other')).rejects.toMatchObject({ status: 401 });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('CustomStatus', () => {
  const html = (over: object) => renderToStaticMarkup(createElement(CustomStatus, { custom: { loading: false, failed: false, moved: 0, left: null, retry: () => {}, ...over } }));
  it('移した数と、残っている理由を伝える。何もなければ出さない', () => {
    expect(html({})).toBe('');
    expect(html({ moved: 3 })).toContain('お題3問を、アカウントに保存しました');
    expect(html({ left: { count: 2, reason: 'limit' } })).toContain('50問まで');
    expect(html({ left: { count: 2, reason: 'failed' } })).toContain('2問は、まだこのブラウザの中だけ');
    expect(html({ failed: true })).toContain('もう一度試す');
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

  it('理由の講評は、質問と答えだけを同じ窓口に送る', async () => {
    const reason = { summary: '全体', good: ['良い'], missing: ['足りない'], tip: '直し方', example: '例' };
    const f = vi.fn(async (..._args: unknown[]) => new Response(JSON.stringify({ review: reason, usage })));
    expect(await api(f as unknown as typeof fetch).reviewReason('static-site', 'delivery', '答え')).toEqual({ review: reason, usage });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/reviews');
    expect(JSON.parse(init.body as string)).toEqual({ problemId: 'static-site', questionId: 'delivery', answer: '答え' });
    await expect(api(respond(200, JSON.stringify({ review: {}, usage }))).reviewReason('static-site', 'delivery', '答え')).rejects.toMatchObject({ status: 502 });
  });

  it('残り回数は、2つの講評で合わせた数だと分かるように出す', () => {
    expect(remainingText(usage, '図の講評')).toBe('今日はあと4回使えます（図の講評と合わせて1日5回まで無料）。');
    expect(remainingText({ ...usage, used: 9 }, '図の講評')).toContain('あと0回');
    expect(remainingText(null, '図の講評')).toBe('');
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
  it('確認メールの1日の上限は、本人の試行回数の超過と分けて伝える', () => {
    const limit = (message: string) => authErrorMessage(Object.assign(new Error(message), { name: 'LimitExceededException' }));
    expect(limit('Exceeded daily email limit for the operation or the account.')).toContain('確認メールの上限');
    expect(limit('Attempt limit exceeded, please try after some time.')).toContain('試行回数');
  });
  it('新規登録を断られた理由を伝える。流量の上限は理由が付かないので、状態の番号で見分ける', () => {
    const refused = (status: number, code?: string) => authErrorMessage(new ApiError(status, '', code));
    expect(refused(429, 'signup_daily_limit')).toContain('新規登録の受付は上限');
    expect(refused(429, 'signup_ip_limit')).toContain('接続元');
    expect(refused(429, 'signup_email_limit')).toContain('このメールアドレス');
    expect(refused(403, 'signup_closed')).toContain('新規登録の受付は停止しています');
    expect(refused(429)).toContain('混み合っています');
    expect(refused(500, 'constructor')).toBe('うまくいきませんでした。もう一度試してください');
  });
  it('未知のエラーやプロトタイプ名は汎用の文言', () => {
    expect(authErrorMessage({ name: 'constructor' })).toBe('うまくいきませんでした。もう一度試してください');
    expect(authErrorMessage(null)).toBe('うまくいきませんでした。もう一度試してください');
  });
});

describe('About', () => {
  const html = (contact: { label: string; url: string } | null) => renderToStaticMarkup(createElement(About, { contact }));
  it('保存する情報を書き、連絡先があるときだけ出す', () => {
    expect(html(null)).toContain('メールアドレス');
    expect(html(null)).not.toContain('お問い合わせ');
    expect(html({ label: 'フォーム', url: 'https://example.com/form' })).toContain('href="https://example.com/form"');
    // 既定では、公開用に決めた連絡先が出る
    expect(renderToStaticMarkup(createElement(About))).toContain('href="https://x.com/sota_inf"');
  });
  it('自分で退会できることと、退会しても残る記録を書く', () => {
    expect(html(null)).toContain('href="/account"');
    expect(html(null)).toContain('35日');
  });
});

describe('利用規約', () => {
  const html = renderToStaticMarkup(createElement(Terms));
  it('「このアプリについて」と行き来でき、いつ決めたものかを書く', () => {
    expect(renderToStaticMarkup(createElement(About))).toContain('href="/terms"');
    expect(html).toContain('href="/about"');
    expect(html).toMatch(/\d{4}年\d{1,2}月\d{1,2}日 制定/);
  });
  it('責任を限るのは軽い過失のときだけだと分かるように書く（書かないと、法律で無効になることがある）', () => {
    expect(html).toContain('前項の制限は、運営者に故意または重大な過失がある場合には適用されません');
  });
});

describe('Reasons', () => {
  const html = (hidden: boolean, quota: ReviewQuota | null = null, owner: string | null = null) =>
    renderToStaticMarkup(createElement(Reasons, { problem: findProblem('serverless-image-api')!, owner, hidden, quota }));
  const quota = (email: string | null): ReviewQuota => ({ email, api: {} as Api, usage: { used: 2, limit: 5, resetAt: '2026-12-22T15:00:00.000Z' }, setUsage: () => {} });

  it('AIレビューが無ければ、図でも理由でも講評のことを出さない', () => {
    expect(html(false)).not.toContain('AI');
    expect(renderToStaticMarkup(createElement(AiReview, { quota: null, problemId: 'x', diagram: { nodes: [], edges: [] } }))).toBe('');
  });
  it('未ログインならボタンを出さず、ログインすると使えると伝える', () => {
    expect(html(false, quota(null))).toContain('ログインすると、答えの講評を');
    expect(html(false, quota(null))).not.toContain('AIに講評してもらう');
  });
  it('ログイン中は、書いてはいけないことと残り回数を出す。答えが空の間は押せない', () => {
    const on = html(false, quota('a@example.com'));
    expect(on).toContain('個人情報や会社の秘密を書かないでください');
    expect(on).toContain('あと3回使えます（図の講評と合わせて');
    expect(on.match(/<button disabled="">AIに講評してもらう/g)).toHaveLength(3);
  });
  it('採点するまでは隠し、回答例は開くまで出さない', () => {
    expect(html(true)).toMatch(/^<section class="reasons" hidden=""/);
    expect(html(false)).toMatch(/^<section class="reasons"><h2>構成の理由を答える（3問）/);
    expect(html(false)).toContain('書かずに回答例を見る');
    expect(html(false)).not.toContain('回答例（1つの例）');
  });
  it('質問に出てくる用語だけ、書く前から説明する', () => {
    expect(html(false)).toContain('<dt>テナント</dt>');
    expect(html(false)).not.toContain('<dt>署名付きURL</dt>');
  });
  it('ログイン中の人の答えは、本人の画面にだけ出す', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    const { id, reasons } = findProblem('serverless-image-api')!;
    saveReason(id, reasons[0].id, { text: '前の人の答え', compared: '' }, 'a');
    expect(html(false, null, 'a')).toContain('前の人の答え');
    for (const next of [null, 'b']) expect(html(false, null, next)).not.toContain('前の人の答え');
    vi.unstubAllGlobals();
  });
  it('display を付けても hidden で隠れる', () => {
    expect(css).toMatch(/\.reasons\[hidden\] \{ display: none; \}/);
  });
});

describe('ReasonReviewBody', () => {
  const html = (over: Partial<ReasonReview> = {}, stale = false) =>
    renderToStaticMarkup(createElement(ReasonReviewBody, { stale, review: { summary: '<img src=x>', good: [], missing: ['m'], tip: 't', example: 'e', ...over } }));
  it('AIの文章をHTMLとして扱わず、空の見出しは出さない', () => {
    expect(html()).toContain('&lt;img');
    expect(html()).not.toContain('良い点');
    expect(html()).toContain('足りない点');
    expect(html({ tip: '', example: '' })).not.toContain('面接で話すなら');
  });
  it('答えが変わったら知らせる', () => {
    expect(html()).not.toContain('答えが変わっています');
    expect(html({}, true)).toContain('答えが変わっています');
  });
});

describe('新規登録の入口', () => {
  const html = (signUpOpen: boolean) => renderToStaticMarkup(createElement(AuthDialog, { auth: {} as Auth, signUpOpen, onClose: () => {}, onSignedIn: () => {} }));
  it('閉じている間は入口の代わりに案内を出し、ログインと再設定は残す', () => {
    expect(html(true)).toContain('はじめての方は新規登録');
    expect(html(true)).not.toContain('受付は停止しています');
    expect(html(false)).not.toContain('はじめての方は新規登録');
    expect(html(false)).toContain('新規登録の受付は停止しています');
    expect(html(false)).toContain('パスワードを忘れた方');
  });
});

describe('requestSignUp', () => {
  it('ログインなしで、メールアドレスだけを送る', async () => {
    const f = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response('{}', { status: 202 }));
    await requestSignUp('https://api.example.com', 'a@example.com', f as typeof fetch);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://api.example.com/signup');
    expect(init).toMatchObject({ method: 'POST', body: '{"email":"a@example.com"}' });
    expect(init!.headers).not.toHaveProperty('Authorization');
  });
  it('断られた理由と、つながらなかったことを伝える', async () => {
    const reply = (async () => new Response('{"code":"signup_ip_limit"}', { status: 429 })) as typeof fetch;
    await expect(requestSignUp('https://api.example.com', 'a@example.com', reply)).rejects.toMatchObject({ status: 429, code: 'signup_ip_limit' });
    const offline = (async () => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
    const e = await requestSignUp('https://api.example.com', 'a@example.com', offline).catch((x: unknown) => x);
    expect(authErrorMessage(e)).toContain('通信できませんでした');
  });
});

describe('requestLeave', () => {
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const run = async (replies: (Response | Error)[]) => {
    const f = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
      const r = replies.shift()!;
      if (r instanceof Error) throw r;
      return r;
    });
    const wait = vi.fn(async () => {});
    const error = await requestLeave('https://api.example.com', 'token-a', f as typeof fetch, wait).catch((e: unknown) => e);
    return { f, wait, error };
  };

  it('終わるまで、最初に受け取ったトークンで繰り返す', async () => {
    const { f, wait, error } = await run([reply(202, { done: false }), reply(202, { done: false }), reply(200, { done: true })]);
    expect(error).toBeUndefined();
    expect(f).toHaveBeenCalledTimes(3);
    expect(wait).not.toHaveBeenCalled();
    for (const [url, init] of f.mock.calls) {
      expect(url).toBe('https://api.example.com/account');
      expect(init).toEqual({ method: 'DELETE', headers: { Authorization: 'Bearer token-a' } });
    }
  });

  it('混雑や通信の失敗は3回までやり直し、続けば失敗にする。返事の形が違うときも、終わったとはみなさない', async () => {
    expect((await run([reply(429, {}), new TypeError('offline'), reply(503, {}), reply(200, { done: true })])).error).toBeUndefined();
    const over = await run(Array.from({ length: 9 }, () => reply(200, {})));
    expect(over.error).toMatchObject({ status: 502 });
    expect(over.f).toHaveBeenCalledTimes(4);
  });

  it('ログインの期限切れは、やり直さずに伝える', async () => {
    const { f, error } = await run([reply(401, { code: 'sign_in_again' })]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(leaveErrorMessage(error)).toContain('ログインし直して');
    expect(leaveErrorMessage(new TypeError('offline'))).toContain('続きから');
    expect(leaveErrorMessage(Object.assign(new Error(), { name: 'UserChanged' }))).toContain('別のタブ');
  });
});

describe('iPhone の自動拡大', () => {
  it('入力欄は16px以上（小さいと、触れたときに画面が拡大して戻らない）', () => {
    for (const field of [/\.auth-dialog input \{[^}]*font-size: (\d+)px/, /\.reason textarea \{[^}]*font-size: (\d+)px/, /\.filters select \{[^}]*font-size: (\d+)px/]) {
      expect(Number(field.exec(css)?.[1])).toBeGreaterThanOrEqual(16);
    }
    const html = renderToStaticMarkup(createElement(AuthDialog, { auth: {} as Auth, signUpOpen: true, onClose: () => {}, onSignedIn: () => {} }));
    expect(html).toMatch(/<dialog class="auth-dialog"[\s\S]*<input/);
  });
  it('拡大操作は禁止しない', () => {
    expect(indexHtml).not.toMatch(/user-scalable|maximum-scale/);
  });
});

describe('採点の結果', () => {
  it('図を直しても足りない項目と理由を残し、前の結果だと伝える', () => {
    const problem = findProblem('static-site')!;
    const result = scoreProblem({ nodes: problem.modelAnswer.nodes, edges: [] }, problem);
    const html = (stale: boolean) => renderToStaticMarkup(createElement(Result, { result, stale, beside: true }));
    const missing = result.results.filter((r) => !r.passed);
    expect(missing.length).toBeGreaterThan(0);
    for (const stale of [false, true]) for (const r of missing) expect(html(stale)).toContain(r.hint);
    expect(html(false)).not.toContain('前の採点結果');
    expect(html(true)).toContain('前の採点結果');
    expect(html(true)).toContain('もう一度採点すると変わります');
  });
});

describe('お題の一覧', () => {
  it('ログインしていなければ、このブラウザの最高点を出す', () => {
    expect(bestOf('p', false, null, new Map([['p', 60]]))).toEqual({ score: 60, unsaved: false });
    expect(bestOf('q', false, null, new Map([['p', 60]]))).toBeNull();
  });
  it('ログイン中はアカウントの点数を出し、ブラウザの点のほうが高いときだけ「未保存」として出す', () => {
    const account = new Map([['p', 80], ['q', 40]]);
    const local = new Map([['p', 80], ['q', 100], ['r', 0]]);
    expect(bestOf('p', true, account, local)).toEqual({ score: 80, unsaved: false });
    expect(bestOf('q', true, account, local)).toEqual({ score: 100, unsaved: true });
    expect(bestOf('r', true, account, local)).toEqual({ score: 0, unsaved: true });
    // アカウントの点数が分からない間は、何も出さない
    expect(bestOf('q', true, null, local)).toBeNull();
  });
  it('「練習になること」は README の表と同じ文にする', () => {
    const table = [...readme.matchAll(/^\| ([123]) \| ([^|]+) \| ([^|]+) \|$/gm)].map(([, level, title, focus]) => `${level} ${title} ${focus}`);
    expect(PROBLEMS.map((p) => `${p.difficulty} ${p.title} ${p.focus}`).sort()).toEqual(table.sort());
  });
});

describe('見た目の決まり', () => {
  it('文字の大きさは、決めた6つと、図の中の10pxだけ', () => {
    const sizes = new Set([...css.matchAll(/font-size: ([^;]+);/g)].map(([, s]) => s));
    expect([...sizes].filter((s) => !['10px', '12px', '14px', '16px', '20px', '24px', '56px', 'inherit'].includes(s))).toEqual([]);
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

describe('図の表示範囲', () => {
  const phone = { w: 350, h: 370 };
  const pc = { w: 828, h: 560 };
  const box = (x: number, y: number, w = 120, h = 64) => ({ x, y, w, h });

  it('等倍で収まる図はそのまま、はみ出す図は全体が見えるまで縮める', () => {
    expect(fitView([], phone)).toEqual(IDENTITY);
    expect(fitView([box(40, 40)], phone)).toEqual(IDENTITY);
    const wide = [box(40, 40), box(640, 300)];
    const v = fitView(wide, phone);
    expect(v.s).toBeLessThan(1);
    expect(wide.every((n) => isVisible(n, v, phone))).toBe(true);
  });

  it('拡大しても、指の下にある図の場所はずれない', () => {
    const at = { x: 100, y: 80 };
    const world = toWorld({ x: 30, y: 20, s: 0.5 }, at);
    expect(toWorld(viewWith(world, at, 1.7), at)).toEqual({ x: expect.closeTo(world.x), y: expect.closeTo(world.y) });
  });

  it('動かしすぎても図の端は見える', () => {
    const v = clampView({ x: 9999, y: -50, s: 1 }, [box(40, 40)]);
    expect(v).toEqual({ x: 80, y: 0, s: 1 });
    expect(clampView({ x: 50, y: 50, s: 1 }, [])).toEqual(IDENTITY);
  });

  it('新しいアイコンは見えている範囲に、重ならずに並ぶ', () => {
    for (const [size, visible] of [[phone, 6], [pc, 25]] as const) {
      const nodes: ReturnType<typeof box>[] = [];
      for (let i = 0; i < visible; i++) nodes.push(freeSpot(nodes, IDENTITY, size));
      expect(nodes.every((n) => isVisible(n, IDENTITY, size))).toBe(true);
      expect(new Set(nodes.map((n) => `${n.x},${n.y}`)).size).toBe(visible);
    }
    // PCでの並び方は以前と同じ
    expect(freeSpot([], IDENTITY, pc)).toEqual(box(40, 40));
    expect(freeSpot([box(40, 40)], IDENTITY, pc)).toEqual(box(190, 40));
  });

  it('枠があるときは、見えている範囲の枠の外に置く。空きがなければ、枠の名前を隠さない所に置く', () => {
    const vpc = box(176, 16, 600, 360);
    expect(freeSpot([box(40, 40)], IDENTITY, pc, [vpc])).toEqual(box(40, 150));
    const all = box(0, 0, 828, 560);
    expect(freeSpot([], IDENTITY, pc, [all]).y).toBeGreaterThanOrEqual(28);
  });

  it('サブネットは、VPCの中に重ならずに並ぶ。入らなければ、ほかの枠の下に置く', () => {
    const frame = (serviceId: string, frames: Diagram['nodes']) => ({ id: `${frames.length}`, serviceId, options: {}, ...frameSpot(serviceId, frames, IDENTITY) });
    const vpc = frame('vpc', []);
    const placed = [vpc];
    for (const id of ['public-subnet', 'private-subnet', 'private-subnet']) placed.push(frame(id, placed));
    expect(placed.slice(1).map((f) => frameAround({ nodes: placed }, f)?.id)).toEqual([vpc.id, vpc.id, vpc.id]);
    for (const [i, a] of placed.slice(1).entries()) for (const b of placed.slice(i + 2)) expect(b.x).toBeGreaterThan(a.x + a.w);
    expect(frame('private-subnet', placed).y).toBeGreaterThan(vpc.y + vpc.h);
  });
});

describe('pickTarget', () => {
  const node = (id: string, x: number, y: number) => ({ id, serviceId: 's3', x, y, w: 120, h: 64, options: {} });
  const diagram = { nodes: [node('a', 0, 0), node('b', 300, 0)], edges: [{ id: 'e', from: 'a', to: 'b' }] };
  const pick = (x: number, y: number, touch: boolean, selected?: string, s = 1) => {
    const t = pickTarget(diagram, selected, { x, y }, s, touch);
    return t.kind === 'edge' ? 'edge' : t.kind === 'empty' ? 'empty' : `${t.kind}:${t.node.id}`;
  };

  it('指ではつまみと矢印に少し外れても届く', () => {
    expect(pick(134, 32, true)).toBe('connect:a');
    expect(pick(134, 32, false)).toBe('edge');
    expect(pick(200, 46, true)).toBe('edge');
    expect(pick(200, 46, false)).toBe('empty');
    expect(pick(135, 75, true, 'a')).toBe('resize:a');
    expect(pick(135, 75, true)).toBe('empty');
  });

  it('縮小していても、画面上で同じ大きさの範囲に届く', () => {
    expect(pick(150, 32, true, undefined, 0.5)).toBe('connect:a');
    expect(pick(200, 60, true, undefined, 0.5)).toBe('edge');
  });

  it('縮小して選んでいても、アイコンの中央を押せば動かせる', () => {
    expect(pick(60, 32, true, 'a', 0.3)).toBe('node:a');
    expect(pick(300, 32, true)).toBe('node:b');
  });

  it('枠は、名前の帯と線だけでつかめる。中の空いている所は図の移動に使う。アイコンが先', () => {
    const vpc = { ...node('v', -50, -50), serviceId: 'vpc', w: 600, h: 400 };
    const at = (x: number, y: number, touch = false, selected?: string) => {
      const t = pickTarget({ nodes: [vpc, ...diagram.nodes], edges: diagram.edges }, selected, { x, y }, 1, touch);
      return t.kind === 'node' || t.kind === 'connect' || t.kind === 'resize' ? `${t.kind}:${t.node.id}` : t.kind;
    };
    expect(at(200, -40)).toBe('node:v');
    expect(at(-48, 200)).toBe('node:v');
    expect(at(-42, 200)).toBe('empty');
    expect(at(-42, 200, true)).toBe('node:v');
    expect(at(200, 200)).toBe('empty');
    expect(at(60, 32)).toBe('node:a');
    // 枠からは矢印を引けない。大きさは変えられる
    expect(at(550, 150)).toBe('node:v');
    expect(at(550, 350, false, 'v')).toBe('resize:v');
  });
});

describe('ドラッグしない操作', () => {
  const at = (id: string, serviceId: string, x: number, y: number, w = 120, h = 64, options = {}) => ({ id, serviceId, x, y, w, h, options });
  const nodes = [at('v', 'vpc', 100, 100, 600, 400), at('a', 'ec2', 200, 200), at('b', 'ec2', 0, 0), at('d', 'rds', 400, 200, 120, 64, { [findService('rds')!.options[0]!.id]: true })];
  const diagram = { nodes, edges: [{ id: 'e', from: 'a', to: 'd' }] };

  it('枠は中のものと一緒に動き、端まで来たら全部が止まる', () => {
    const moved = moveItems(nodes, grab(nodes, nodes[0]!), -300, 20);
    expect(moved.map((n) => [n.x, n.y])).toEqual([[0, 120], [100, 220], [0, 0], [300, 220]]);
    expect(moveItems(nodes, grab(nodes, nodes[1]!), 10, -500).map((n) => [n.x, n.y])).toEqual([[100, 100], [210, 0], [0, 0], [400, 200]]);
  });

  it('同じサービスが2つあっても、読み上げの名前で区別できる', () => {
    const { labels } = itemNames(diagram);
    const [ec2, rds, vpc] = ['ec2', 'rds', 'vpc'].map((id) => findService(id)!.short);
    expect(labels.get('v')).toBe(`${vpc}の枠`);
    expect(labels.get('a')).toBe(`${ec2}（1つ目）、${vpc}の中`);
    expect(labels.get('b')).toBe(`${ec2}（2つ目）`);
    expect(labels.get('d')).toBe(`${rds}、${findService('rds')!.options[0]!.label}、${vpc}の中`);
    expect(labels.get('e')).toBe(`${ec2}（1つ目）から${rds}への矢印`);
  });

  it('編集中の図だけ、中のものをキーボードで選べる', () => {
    const html = (readOnly: boolean) => renderToStaticMarkup(createElement(Editor, { diagram, readOnly }));
    expect(html(false).match(/data-item=/g)).toHaveLength(5);
    expect(html(true)).not.toMatch(/data-item=|tabindex/i);
  });
});

describe('前提のネットワーク', () => {
  const p = findProblem('ec-three-tier')!;
  const empty = renderToStaticMarkup(createElement(Editor, { diagram: { nodes: [], edges: [] }, given: p.network!.nodes, palette: p.palette }));

  it.each(PROBLEMS.filter((problem) => problem.network))('$id: 前提を要件に表示し、固定の案内を図の前に出す', (problem) => {
    const html = renderToStaticMarkup(createElement(Practice, { problem }));
    const requirements = html.match(/<h2>要件<\/h2><ul>(.*?)<\/ul>/)?.[1];
    const premise = problem.requirements.find((r) => r.startsWith('前提：'));
    expect(premise).toBeDefined();
    expect(requirements).toContain(`<li>${premise}</li>`);
    expect(html).not.toContain('<h2>前提のネットワーク</h2>');
    expect(html).toContain('最初からある枠やアイコンは固定されています。どの枠の中に置いたかは採点しません。');
  });

  it('何も描いていなくても枠が出て、つかむ所は付かない', () => {
    for (const name of ['VPC', 'パブリックサブネット', 'プライベートサブネット']) expect(empty).toContain(name);
    expect(empty).not.toMatch(/IGW|NAT/);
    expect(empty).not.toMatch(/handle-connect|handle-resize|frame-bar/);
    expect(css).toContain('.given { pointer-events: none; }');
  });

  it('解く人が描いた枠には、つかむ所が付く', () => {
    const own = { nodes: p.network!.nodes.filter((n) => n.serviceId === 'vpc'), edges: [] };
    expect(renderToStaticMarkup(createElement(Editor, { diagram: own, palette: [] }))).toContain('frame-bar');
  });
});

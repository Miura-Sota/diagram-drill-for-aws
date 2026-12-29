import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { DeleteCommand, PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { findProblem, type CustomProblem } from '@dojo/shared';
import type { Send } from './db';
import { createHandler, WORK_MS } from './leave';
import { createHandler as createSubmissions } from './submissions';

const model = findProblem('static-site')!.modelAnswer;
const mine: CustomProblem = { id: 'my-a', title: '題', scenario: '', requirements: ['速くしたい'], palette: ['user', 'route53'], checks: ['dns'] };
const failure = (name: string) => Object.assign(new Error('secret-detail'), { name });

/** 退会・提出・お題が同じテーブルを使う様子を、使う分だけまねる。1つ消すと capacity の書き込みを使う */
function setup({ capacity = 1 } = {}) {
  const rows = new Map<string, Record<string, unknown>>();
  const users = new Set(['user-1', 'user-2']);
  const s = { at: Date.parse('2026-12-24T03:00:00Z'), waited: 0, steps: [] as string[], cognitoError: {} as Record<string, string>, onQuery: () => {}, dbError: '' };
  const at = (k: Record<string, unknown>) => `${k.pk}|${k.sk}`;
  const send = async (cmd: unknown) => {
    if (s.dbError) throw failure(s.dbError);
    if (cmd instanceof PutCommand) {
      if (cmd.input.ConditionExpression === 'attribute_exists(pk)' && !rows.has(at(cmd.input.Item!))) throw failure('ConditionalCheckFailedException');
      rows.set(at(cmd.input.Item!), cmd.input.Item!);
      return {};
    }
    if (cmd instanceof DeleteCommand) {
      s.steps.push(`delete ${at(cmd.input.Key!)}`);
      rows.delete(at(cmd.input.Key!));
      return { ConsumedCapacity: { CapacityUnits: capacity } };
    }
    if (cmd instanceof QueryCommand) {
      s.onQuery();
      expect(cmd.input.ConsistentRead).toBe(true);
      const found = [...rows.values()].filter((r) => r.pk === cmd.input.ExpressionAttributeValues![':pk']);
      return { Items: found.slice(0, cmd.input.Limit).map(({ sk }) => ({ sk })) };
    }
    const items = (cmd as TransactWriteCommand).input.TransactItems!;
    const ok = items.map(({ ConditionCheck: c }) => !c || !rows.has(at(c.Key!)));
    if (ok.includes(false)) throw Object.assign(failure('TransactionCanceledException'), { CancellationReasons: ok.map((o) => ({ Code: o ? 'None' : 'ConditionalCheckFailed' })) });
    for (const { Put, Update } of items) {
      if (Put) rows.set(at(Put.Item!), Put.Item!);
      if (Update) rows.set(at(Update.Key!), { ...Update.Key, count: 1 });
    }
    return {};
  };
  /** トークンは「token:<sub>」。本物の Cognito と同じく、持ち主だけが相手になる */
  const cognito = (step: string, run: (sub: string) => void) => async (token: string) => {
    s.steps.push(step);
    if (s.cognitoError[step]) throw failure(s.cognitoError[step]);
    const sub = token.replace('token:', '');
    if (!users.has(sub)) throw failure('UserNotFoundException');
    run(sub);
  };
  const leaveHandler = createHandler({
    send: send as never,
    cognito: { getUser: cognito('get', () => {}), deleteUser: cognito('delete user', (sub) => users.delete(sub)) },
    table: 'T',
    now: () => s.at,
    wait: async (ms) => {
      s.at += ms;
      s.waited += ms;
    },
  });
  const submissions = createSubmissions(send as unknown as Send, 'T', () => new Date(s.at++));
  const event = (routeKey: string, sub: string | null, over: Record<string, unknown> = {}) =>
    ({
      routeKey,
      headers: { authorization: `Bearer token:${sub}` },
      isBase64Encoded: false,
      requestContext: { authorizer: { jwt: { claims: { ...(sub && { sub }), token_use: 'access' } } } },
      ...over,
    }) as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
  const reply = async (r: unknown) => {
    const { statusCode, body } = (await r) as { statusCode: number; body: string };
    return { status: statusCode, body: JSON.parse(body) };
  };
  return {
    s,
    rows,
    users,
    leave: (sub: string | null = 'user-1', over?: Record<string, unknown>) => reply(leaveHandler(event('DELETE /account', sub, over))),
    submit: (sub = 'user-1') => reply(submissions(event('POST /submissions', sub, { body: JSON.stringify({ problemId: 'static-site', diagram: model }) }))),
    saveProblem: (sub = 'user-1') => reply(submissions(event('PUT /custom-problems/{id}', sub, { pathParameters: { id: mine.id }, body: JSON.stringify(mine) }))),
    saveDraft: (sub = 'user-1') =>
      reply(submissions(event('PUT /drafts/{id}', sub, { pathParameters: { id: 'static-site' }, body: JSON.stringify({ base: null, rev: 'a-1', past: [], graded: false, diagram: model }) }))),
    left: (sub: string) => [...rows.values()].filter((r) => r.pk === `USER#${sub}`).map((r) => r.sk),
  };
}

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  vi.spyOn(console, 'error').mockImplementation((...a) => void logged.push(a.join(' ')));
});
afterEach(() => vi.restoreAllMocks());

describe('退会', () => {
  it('本人のデータをすべて消してから、最後にアカウントを消す。ほかの人と全体の記録には触れない', async () => {
    const t = setup();
    for (const sub of ['user-1', 'user-2']) {
      await t.submit(sub);
      await t.saveProblem(sub);
      await t.saveDraft(sub);
      t.rows.set(`USER#${sub}|REVIEW#2026-12-24`, { pk: `USER#${sub}`, sk: 'REVIEW#2026-12-24' });
    }
    // 登録とAIレビューの回数。退会と登録を繰り返しても、上限は戻らない
    const counters = ['SIGNUP_TOTAL', 'SIGNUP_IP#x', 'SIGNUP_EMAIL#x', 'REVIEW_TOTAL', 'REVIEW_EMAIL#x'].map((pk) => `${pk}|day`);
    for (const key of counters) t.rows.set(key, { pk: key.split('|')[0], sk: 'day' });
    const others = t.left('user-2');
    expect(t.left('user-1')).toHaveLength(6);

    expect(await t.leave()).toEqual({ status: 200, body: { done: true } });
    expect(t.left('user-1')).toEqual([]);
    expect([...t.users]).toEqual(['user-2']);
    expect(t.left('user-2')).toEqual(others);
    for (const key of counters) expect(t.rows.has(key)).toBe(true);
    expect(t.s.steps[0]).toBe('get');
    expect(t.s.steps.at(-1)).toBe('delete user');
  });

  it('退会したあとも残っているログインで、提出もお題も描きかけの図も保存できない。目印は1時間より長く残り、自動で消える', async () => {
    const t = setup();
    await t.leave();
    expect(await t.submit()).toMatchObject({ status: 409, body: { code: 'account_leaving' } });
    expect(await t.saveProblem()).toMatchObject({ status: 409, body: { code: 'account_leaving' } });
    expect(await t.saveDraft()).toMatchObject({ status: 409, body: { code: 'account_leaving' } });
    expect(t.left('user-1')).toEqual([]);
    const { expiresAt } = t.rows.get('LEFT#user-1|LEFT')!;
    expect(Number(expiresAt) * 1000 - t.s.at).toBeGreaterThan(60 * 60 * 1000);
    expect((await t.submit('user-2')).status).toBe(201);
  });

  it('消している途中に届いた保存も残らない', async () => {
    const t = setup();
    await t.submit();
    const during: Promise<unknown>[] = [];
    t.s.onQuery = () => void during.push(t.submit(), t.saveDraft());
    await t.leave();
    await Promise.all(during);
    expect(during.length).toBeGreaterThan(0);
    expect(t.left('user-1')).toEqual([]);
  });

  it('データが多ければ、時間で区切って続きから消す。終わるまでアカウントは消さない', async () => {
    const t = setup({ capacity: 5 });
    for (let i = 0; i < 30; i++) t.rows.set(`USER#user-1|SUB#${i}`, { pk: 'USER#user-1', sk: `SUB#${i}` });
    const start = t.s.at;
    let calls = 0;
    for (let r = await t.leave(); r.status === 202; r = await t.leave()) {
      expect(r.body).toEqual({ done: false });
      expect(t.users.has('user-1')).toBe(true);
      expect(++calls).toBeLessThan(10);
    }
    expect(calls).toBeGreaterThan(1);
    expect(t.left('user-1')).toEqual([]);
    expect(t.users.has('user-1')).toBe(false);
    // 30個 × 5 を1秒10までに抑えると、15秒ほどかかる（区切りごとに最初の1個分は待たない）
    expect(t.s.at - start).toBeGreaterThan(10_000);
    expect(t.s.waited / (calls + 1)).toBeLessThanOrEqual(WORK_MS + 500);
  });

  it('大きなデータ1つで時間を使い切っても、1回に1つは必ず進む', async () => {
    const t = setup({ capacity: 100 });
    for (let i = 0; i < 3; i++) t.rows.set(`USER#user-1|SUB#${i}`, { pk: 'USER#user-1', sk: `SUB#${i}` });
    t.s.onQuery = () => void (t.s.at += WORK_MS * 2);
    for (const n of [2, 1]) {
      expect((await t.leave()).status).toBe(202);
      expect(t.left('user-1')).toHaveLength(n);
    }
    expect((await t.leave()).body).toEqual({ done: true });
  });

  it('アカウントを消せなかったら失敗を伝え、もう一度呼ぶと終わる。返事が届かずに呼び直しても成功する', async () => {
    const t = setup();
    await t.submit();
    t.s.cognitoError = { 'delete user': 'TooManyRequestsException' };
    expect(await t.leave()).toEqual({ status: 503, body: { code: 'leave_unavailable' } });
    expect(t.users.has('user-1')).toBe(true);
    t.s.cognitoError = {};
    expect((await t.leave()).body).toEqual({ done: true });
    expect((await t.leave()).body).toEqual({ done: true });
  });

  it('ログインが無効なとき・Cognito に聞けないときは、何も消さない', async () => {
    const t = setup();
    await t.submit();
    const before = [...t.rows.keys()];
    t.s.cognitoError = { get: 'NotAuthorizedException' };
    expect(await t.leave()).toEqual({ status: 401, body: { code: 'sign_in_again' } });
    t.s.cognitoError = { get: 'InternalErrorException' };
    expect(await t.leave()).toEqual({ status: 503, body: { code: 'leave_unavailable' } });
    expect([...t.rows.keys()]).toEqual(before);
  });

  it('データを消せなければ、アカウントも消さない', async () => {
    const t = setup();
    t.s.dbError = 'ThrottlingException';
    expect((await t.leave()).status).toBe(503);
    expect(t.users.has('user-1')).toBe(true);
  });

  it('アクセストークン以外では 401 で、Cognito も DynamoDB も呼ばない', async () => {
    const t = setup();
    const claims = (c: Record<string, unknown>) => ({ requestContext: { authorizer: { jwt: { claims: c } } } });
    for (const over of [claims({ sub: 'user-1', token_use: 'id' }), claims({ token_use: 'access' }), { headers: {} }]) {
      expect((await t.leave('user-1', over)).status).toBe(401);
    }
    expect(t.s.steps).toEqual([]);
    expect(t.rows.size).toBe(0);
  });

  it('本文や URL に書いた人は使わない', async () => {
    const t = setup();
    await t.submit('user-2');
    const kept = t.left('user-2');
    await t.leave('user-1', { body: JSON.stringify({ sub: 'user-2' }), queryStringParameters: { sub: 'user-2' } });
    expect(t.left('user-2')).toEqual(kept);
    expect([...t.users]).toEqual(['user-2']);
  });

  it('ログに、利用者の番号・トークン・エラーの本文を残さない', async () => {
    const t = setup();
    t.s.cognitoError = { 'delete user': 'InternalErrorException' };
    await t.leave();
    expect(logged).toEqual(['{"event":"leave_failed","step":"delete","error":"InternalErrorException"}']);
  });
});

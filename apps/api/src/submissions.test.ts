import { describe, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { findProblem } from '@dojo/shared';
import { MAX_BODY_BYTES } from './http';
import { createHandler } from './submissions';

const event = (method: string, body?: unknown, qs?: Record<string, string>, sub: string | null = 'user-1', path = '/submissions') =>
  ({
    routeKey: `${method} ${path}`,
    body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    queryStringParameters: qs,
    requestContext: { http: { method }, authorizer: { jwt: { claims: sub ? { sub } : {} } } },
  }) as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;

const setup = () => {
  const send = vi.fn(async (_cmd: unknown) => ({ Items: [], LastEvaluatedKey: undefined }) as never);
  const handler = createHandler(send, 'T', () => new Date('2026-12-20T00:00:00Z'));
  return { send, handler };
};
const call = async (h: ReturnType<typeof setup>['handler'], e: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  const r = (await h(e)) as { statusCode: number; body: string };
  return { status: r.statusCode, body: JSON.parse(r.body) };
};

const model = findProblem('static-site')!.modelAnswer;

/** 提出と最高点をまとめた書き込みの中身 */
const transactPuts = (cmd: unknown) => {
  expect(cmd).toBeInstanceOf(TransactWriteCommand);
  const items = (cmd as TransactWriteCommand).input.TransactItems!;
  // 退会を始めた人の保存を断る条件が、どの保存にも付いている
  expect(items.at(-1)).toEqual({ ConditionCheck: { TableName: 'T', Key: { pk: 'LEFT#user-1', sk: 'LEFT' }, ConditionExpression: 'attribute_not_exists(pk)' } });
  return items.slice(0, -1).map((i) => i.Put!);
};
const canceled = (...codes: string[]) =>
  Object.assign(new Error('canceled'), { name: 'TransactionCanceledException', CancellationReasons: codes.map((Code) => ({ Code })) });

describe('POST /submissions', () => {
  it('正しい提出は採点して保存する', async () => {
    const { send, handler } = setup();
    const r = await call(handler, event('POST', { problemId: 'static-site', diagram: model }));
    expect(r.status).toBe(201);
    expect(r.body.score).toBe(100);
    expect(send).toHaveBeenCalledTimes(1);
    const [submission, best] = transactPuts(send.mock.calls[0][0]);
    expect(submission.Item?.pk).toBe('USER#user-1');
    expect(submission.Item?.sk).toBe('SUB#static-site#2026-12-20T00:00:00.000Z');
    expect(best.Item).toEqual({
      pk: 'USER#user-1',
      sk: 'BEST#static-site',
      problemId: 'static-site',
      score: 100,
      createdAt: '2026-12-20T00:00:00.000Z',
    });
    expect(best.ConditionExpression).toBe('attribute_not_exists(pk) OR #score < :score');
    expect(best.ExpressionAttributeValues).toEqual({ ':score': 100 });
  });

  it('最高点を超えなければ提出だけ保存する', async () => {
    const { send, handler } = setup();
    send.mockRejectedValueOnce(canceled('None', 'ConditionalCheckFailed'));
    const r = await call(handler, event('POST', { problemId: 'static-site', diagram: model }));
    expect(r.status).toBe(201);
    expect(send).toHaveBeenCalledTimes(2);
    expect(transactPuts(send.mock.calls[1][0])).toEqual([transactPuts(send.mock.calls[0][0])[0]]);
  });

  it('退会を始めた人の提出は、最高点を超えていてもいなくても断る', async () => {
    for (const errors of [[canceled('None', 'None', 'ConditionalCheckFailed')], [canceled('None', 'ConditionalCheckFailed', 'ConditionalCheckFailed')], [canceled('None', 'ConditionalCheckFailed', 'None'), canceled('None', 'ConditionalCheckFailed')]]) {
      const { send, handler } = setup();
      for (const e of errors) send.mockRejectedValueOnce(e);
      expect(await call(handler, event('POST', { problemId: 'static-site', diagram: model }))).toMatchObject({ status: 409, body: { code: 'account_leaving' } });
      expect(send).toHaveBeenCalledTimes(errors.length);
    }
  });

  it('同時提出で競合したらやり直す', async () => {
    const { send, handler } = setup();
    send.mockRejectedValueOnce(canceled('None', 'TransactionConflict'));
    const r = await call(handler, event('POST', { problemId: 'static-site', diagram: model }));
    expect(r.status).toBe(201);
    expect(send).toHaveBeenCalledTimes(2);
    expect(transactPuts(send.mock.calls[1][0])).toEqual(transactPuts(send.mock.calls[0][0]));
  });

  it('競合が続いたら、保存できたことにせず失敗を返す', async () => {
    const { send, handler } = setup();
    const error = canceled('None', 'TransactionConflict');
    send.mockRejectedValue(error);
    await expect(handler(event('POST', { problemId: 'static-site', diagram: model }))).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['提出側の失敗', canceled('ThrottlingError', 'ConditionalCheckFailed')],
    ['その他のエラー', new Error('boom')],
  ])('%s は握りつぶさない', async (_, error) => {
    const { send, handler } = setup();
    send.mockRejectedValueOnce(error);
    await expect(handler(event('POST', { problemId: 'static-site', diagram: model }))).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['不正なJSON', '{oops'],
    ['未知のproblemId', { problemId: 'nope', diagram: model }],
    ['プロトタイプのキー constructor', { problemId: 'constructor', diagram: model }],
    ['プロトタイプのキー __proto__', { problemId: '__proto__', diagram: model }],
    ['diagram無し', { problemId: 'static-site' }],
    ['存在しないノードへの矢印', { problemId: 'static-site', diagram: { nodes: model.nodes, edges: [{ id: 'x', from: 'u', to: 'zzz' }] } }],
    ['未知のserviceId', { problemId: 'static-site', diagram: { nodes: [{ ...model.nodes[0], serviceId: 'constructor' }], edges: [] } }],
    ['座標が文字列', { problemId: 'static-site', diagram: { nodes: [{ ...model.nodes[0], x: '1' }], edges: [] } }],
    ['ノードが配列でない', { problemId: 'static-site', diagram: { nodes: {}, edges: [] } }],
  ])('%s は 400 で保存しない', async (_, body) => {
    const { send, handler } = setup();
    const r = await call(handler, event('POST', body));
    expect(r.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it('optionsが無いノードでも落ちない', async () => {
    const { handler } = setup();
    const nodes = model.nodes.map(({ options: _o, ...n }) => n);
    const r = await call(handler, event('POST', { problemId: 'static-site', diagram: { nodes, edges: model.edges } }));
    expect(r.status).toBe(201);
  });

  it('大きすぎる本文は 413', async () => {
    const { send, handler } = setup();
    const r = await call(handler, event('POST', 'x'.repeat(MAX_BODY_BYTES + 1)));
    expect(r.status).toBe(413);
    expect(send).not.toHaveBeenCalled();
  });

  it('未定義のオプションは保存しない', async () => {
    const { send, handler } = setup();
    const nodes = model.nodes.map((n) => ({ ...n, options: { ...n.options, evil: true, versioning: 'yes' } }));
    await call(handler, event('POST', { problemId: 'static-site', diagram: { nodes, edges: model.edges } }));
    const saved = transactPuts(send.mock.calls[0][0])[0].Item!.diagram;
    for (const n of saved.nodes) expect(Object.keys(n.options)).not.toContain('evil');
  });

  it('subが無ければ 401', async () => {
    const { handler } = setup();
    expect((await call(handler, event('POST', { problemId: 'static-site', diagram: model }, undefined, null))).status).toBe(401);
  });
});

describe('GET /submissions', () => {
  it('自分のパーティションだけを問い合わせ、図を除いて、nextTokenと返す', async () => {
    const { send, handler } = setup();
    const sub = { problemId: 'static-site', score: 80, createdAt: '2026-12-20T00:00:00.000Z' };
    send.mockResolvedValueOnce({ Items: [{ pk: 'USER#user-1', sk: 's', ...sub, diagram: model }], LastEvaluatedKey: { pk: 'USER#user-1', sk: 's' } } as never);
    const r = await call(handler, event('GET', undefined, { problemId: 'static-site' }));
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([sub]);
    const q = send.mock.calls[0][0] as QueryCommand;
    expect(q.input.ExpressionAttributeValues?.[':pk']).toBe('USER#user-1');

    await call(handler, event('GET', undefined, { nextToken: r.body.nextToken }));
    expect((send.mock.calls[1][0] as QueryCommand).input.ExclusiveStartKey).toEqual({ pk: 'USER#user-1', sk: 's' });
  });

  it('他人のパーティションを指すnextTokenは 400', async () => {
    const { send, handler } = setup();
    const token = Buffer.from(JSON.stringify({ pk: 'USER#other', sk: 's' })).toString('base64url');
    expect((await call(handler, event('GET', undefined, { nextToken: token }))).status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('GET /best-scores', () => {
  const get = (sub?: string | null) => event('GET', undefined, undefined, sub, '/best-scores');

  it('自分の最高点だけを問い合わせ、必要な項目だけ返す', async () => {
    const { send, handler } = setup();
    const best = { problemId: 'static-site', score: 80, createdAt: '2026-12-20T00:00:00.000Z' };
    send.mockResolvedValueOnce({ Items: [{ pk: 'USER#user-1', sk: 'BEST#static-site', ...best }] } as never);
    const r = await call(handler, get());
    expect(r).toEqual({ status: 200, body: { items: [best] } });
    const q = send.mock.calls[0][0] as QueryCommand;
    expect(q.input.ExpressionAttributeValues).toEqual({ ':pk': 'USER#user-1', ':sk': 'BEST#' });
  });

  it('subが無ければ 401', async () => {
    const { send, handler } = setup();
    expect((await call(handler, get(null))).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it('POST は提出として扱わず 405', async () => {
    const { send, handler } = setup();
    const e = event('POST', { problemId: 'static-site', diagram: model }, undefined, 'user-1', '/best-scores');
    expect((await call(handler, e)).status).toBe(405);
    expect(send).not.toHaveBeenCalled();
  });
});

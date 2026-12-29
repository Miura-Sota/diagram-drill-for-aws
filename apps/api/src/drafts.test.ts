import { beforeEach, describe, expect, it } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { DRAFT_MAX_BYTES, draftBytes, findProblem, PROBLEMS, type CustomProblem, type Diagram } from '@dojo/shared';
import type { Send } from './db';
import { createHandler } from './submissions';

const model = findProblem('static-site')!.modelAnswer;
const mine: CustomProblem = { id: 'my-a', title: '題', scenario: '', requirements: ['速くしたい'], palette: ['user', 'route53'], checks: ['dns'] };

type Row = Record<string, unknown>;
let rows: Map<string, Row>;
const at = (k: Row) => `${k.pk}|${k.sk}`;
/** 条件付きの書き込みを、このAPIが使う分だけまねた DynamoDB */
const send = (async (cmd: unknown) => {
  if (cmd instanceof PutCommand) {
    const { Item, ConditionExpression, ExpressionAttributeValues } = cmd.input;
    const now = rows.get(at(Item!));
    const ok = ConditionExpression === '#rev = :base' ? now?.rev === ExpressionAttributeValues![':base'] : Boolean(now);
    if (!ok) throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
    rows.set(at(Item!), Item!);
    return {};
  }
  if (cmd instanceof TransactWriteCommand) {
    const items = cmd.input.TransactItems!;
    const ok = items.map(({ Put, Delete, ConditionCheck }) => {
      const [key, cond] = Put ? [Put.Item!, Put.ConditionExpression] : Delete ? [Delete.Key!, Delete.ConditionExpression] : ConditionCheck ? [ConditionCheck.Key!, ConditionCheck.ConditionExpression] : [{}, undefined];
      return !cond || rows.has(at(key)) === cond.startsWith('attribute_exists');
    });
    if (ok.includes(false)) throw Object.assign(new Error(), { name: 'TransactionCanceledException', CancellationReasons: ok.map((o) => ({ Code: o ? 'None' : 'ConditionalCheckFailed' })) });
    for (const { Put, Delete } of items) {
      if (Put) rows.set(at(Put.Item!), Put.Item!);
      if (Delete) rows.delete(at(Delete.Key!));
    }
    return {};
  }
  const { input } = cmd as QueryCommand;
  expect(input.ConsistentRead).toBe(true);
  expect(input.KeyConditionExpression).toBe('pk = :pk AND sk = :sk');
  const found = rows.get(`${input.ExpressionAttributeValues![':pk']}|${input.ExpressionAttributeValues![':sk']}`);
  return { Items: found ? [found] : [] };
}) as Send;

const handler = createHandler(send, 'T', () => new Date('2026-12-29T00:00:00Z'));
const call = async (route: string, id: string, body?: unknown, sub: string | null = 'user-1') => {
  const r = (await handler({
    routeKey: route,
    pathParameters: { id },
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { authorizer: { jwt: { claims: sub ? { sub } : {} } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer)) as { statusCode: number; body: string };
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
const draft = (rev: string, base: string | null = null, diagram: Diagram = model) => ({ rev, base, past: base ? [base] : [], graded: false, diagram });
const put = (body: unknown, id = 'static-site', sub?: string | null) => call('PUT /drafts/{id}', id, body, sub);
const get = async (id = 'static-site', sub?: string) => (await call('GET /drafts/{id}', id, undefined, sub)).body.draft;

beforeEach(() => {
  rows = new Map();
});

describe('描きかけの図の保存', () => {
  it('お題1つに1件だけを上書きし、保存の返事に図を入れない', async () => {
    expect(await get()).toBeNull();
    expect(await put(draft('a-1'))).toEqual({ status: 201, body: {} });
    expect(await put(draft('a-2', 'a-1', { nodes: [], edges: [] }))).toEqual({ status: 200, body: {} });
    expect(rows.size).toBe(1);
    expect(await get()).toEqual({ rev: 'a-2', past: ['a-1'], graded: false, diagram: { nodes: [], edges: [] }, savedAt: '2026-12-29T00:00:00.000Z' });
  });

  it('もとにした版が今の版と違えば断り、先に保存された図を残す', async () => {
    await put(draft('a-1'));
    await put(draft('b-1', 'a-1'));
    for (const late of [draft('a-2', 'a-1'), draft('a-3')]) expect(await put(late)).toEqual({ status: 409, body: { message: expect.any(String), code: 'draft_conflict' } });
    expect((await get()).rev).toBe('b-1');
  });

  it('ほかの人の図は読めず、変えられない。未ログインは 401', async () => {
    await put(draft('a-1'));
    expect(await get('static-site', 'user-2')).toBeNull();
    await put({ ...draft('z-1'), pk: 'USER#user-1', sub: 'user-1' }, 'static-site', 'user-2');
    expect((await get()).rev).toBe('a-1');
    expect((await put(draft('z-2'), 'static-site', null)).status).toBe(401);
    expect((await call('GET /drafts/{id}', 'static-site', undefined, null)).status).toBe(401);
  });

  it.each([
    ['図が壊れている', { ...draft('a-1'), diagram: { nodes: [{}], edges: [] } }],
    ['図が無い', { ...draft('a-1'), diagram: undefined }],
    ['版の形が違う', draft('A#1')],
    ['もとの版の形が違う', { ...draft('a-1'), base: 'x' }],
    ['もとの版が無い', { ...draft('a-1'), base: undefined }],
    ['履歴が多すぎる', { ...draft('a-1'), past: Array(11).fill('a-1') }],
    ['採点の印が無い', { ...draft('a-1'), graded: 'yes' }],
  ])('%s なら 400 で保存しない', async (_, body) => {
    expect((await put(body)).status).toBe(400);
    expect(rows.size).toBe(0);
  });

  it('大きすぎる図は断る。どのお題の模範解答も、上限の3分の1に収まる', async () => {
    const nodes = Array.from({ length: 100 }, (_, i) => ({ ...model.nodes[0], id: `${i}`.padStart(64, 'x') }));
    const edges = nodes.slice(1).map((n, i) => ({ id: `e${i}`, from: nodes[0].id, to: n.id }));
    expect((await put(draft('a-1', null, { nodes, edges }))).status).toBe(413);
    expect(rows.size).toBe(0);
    for (const p of PROBLEMS) expect(draftBytes(p.modelAnswer)).toBeLessThan(DRAFT_MAX_BYTES / 3);
  });

  it('無いお題の図は作れない（件数がお題の数で止まる）。自分のお題を消すと、図も消える', async () => {
    for (const id of ['nope', '__proto__', 'my-a#b']) expect((await put(draft('a-1'), id)).status).toBe(400);
    expect(await put(draft('a-1'), 'my-a')).toMatchObject({ status: 404, body: { code: 'no_problem' } });
    rows.set('USER#user-1|CUSTOM#my-a', { pk: 'USER#user-1', sk: 'CUSTOM#my-a', problem: mine });
    expect((await put(draft('a-1'), 'my-a')).status).toBe(201);
    await call('DELETE /custom-problems/{id}', 'my-a');
    expect(rows.size).toBe(0);
    expect((await put(draft('a-2', 'a-1'), 'my-a')).status).toBe(409);
  });

  it('退会を始めた人には、新しい図を作らせない', async () => {
    rows.set('LEFT#user-1|LEFT', { pk: 'LEFT#user-1', sk: 'LEFT' });
    expect(await put(draft('a-1'))).toMatchObject({ status: 409, body: { code: 'account_leaving' } });
    // 退会で消えた図を、ほかの端末が上書きの形で戻すこともできない
    expect((await put(draft('a-2', 'a-1'))).status).toBe(409);
    expect(rows.size).toBe(1);
  });
});

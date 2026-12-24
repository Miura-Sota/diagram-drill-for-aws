import { beforeEach, describe, expect, it } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { CUSTOM_CHECKS, CUSTOM_LIMITS, CUSTOM_MAX, SERVICES, type CustomProblem } from '@dojo/shared';
import type { Send } from './db';
import { createHandler } from './submissions';

const mine = (id: string, title = '題'): CustomProblem => ({ id, title, scenario: '', requirements: ['速くしたい'], palette: ['user', 'route53'], checks: ['dns'] });

type Row = Record<string, unknown> & { pk: string; sk: string };
let rows: Map<string, Row>;
let fail: unknown[];
/** 条件付きの書き込みを、このAPIが使う分だけまねた DynamoDB */
const send = (async (cmd: unknown) => {
  if (fail.length > 0) throw fail.shift();
  const at = (k: { pk?: string; sk?: string }) => `${k.pk}|${k.sk}`;
  const exists = (key: string, cond?: string) => cond === undefined || rows.has(key) === cond.startsWith('attribute_exists');
  if (cmd instanceof PutCommand) {
    const { Item, ConditionExpression } = cmd.input;
    if (!exists(at(Item!), ConditionExpression)) throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
    rows.set(at(Item!), Item as Row);
    return {};
  }
  if (cmd instanceof TransactWriteCommand) {
    const items = cmd.input.TransactItems!;
    const count = (u: NonNullable<(typeof items)[number]['Update']>) => Number(rows.get(at(u.Key!))?.count ?? 0);
    const ok = items.map(({ Put, Delete, Update, ConditionCheck }) => {
      if (ConditionCheck) return exists(at(ConditionCheck.Key!), ConditionCheck.ConditionExpression);
      if (Put) return exists(at(Put.Item!), Put.ConditionExpression);
      if (Delete) return exists(at(Delete.Key!), Delete.ConditionExpression);
      const { ':by': by, ':limit': limit } = Update!.ExpressionAttributeValues!;
      return by > 0 ? count(Update!) < limit : count(Update!) > limit;
    });
    if (ok.includes(false)) {
      throw Object.assign(new Error(), { name: 'TransactionCanceledException', CancellationReasons: ok.map((o) => ({ Code: o ? 'None' : 'ConditionalCheckFailed' })) });
    }
    for (const { Put, Delete, Update } of items) {
      if (Put) rows.set(at(Put.Item!), Put.Item as Row);
      if (Delete) rows.delete(at(Delete.Key!));
      if (Update) rows.set(at(Update.Key!), { ...(Update.Key as Row), count: count(Update) + Update.ExpressionAttributeValues![':by'] });
    }
    return {};
  }
  const { ':pk': pk, ':sk': sk } = (cmd as QueryCommand).input.ExpressionAttributeValues!;
  const found = [...rows.values()].filter((r) => r.pk === pk && r.sk.startsWith(sk)).sort((a, b) => (a.sk < b.sk ? 1 : -1));
  return { Items: found };
}) as Send;

const handler = createHandler(send, 'T');
const call = async (method: string, id?: string, body?: unknown, sub: string | null = 'user-1') => {
  const r = (await handler({
    routeKey: `${method} /custom-problems${id === undefined ? '' : '/{id}'}`,
    pathParameters: id === undefined ? undefined : { id },
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { http: { method }, authorizer: { jwt: { claims: sub ? { sub } : {} } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer)) as { statusCode: number; body: string };
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
const save = (p: CustomProblem, sub?: string) => call('PUT', p.id, p, sub);
const titles = async (sub?: string) => (await call('GET', undefined, undefined, sub)).body.items.map((p: CustomProblem) => p.title);

beforeEach(() => {
  rows = new Map();
  fail = [];
});

describe('自分のお題の保存', () => {
  it('保存したものを新しい順に返し、同じ id は置き換える', async () => {
    expect((await save(mine('my-a', '古い'))).status).toBe(201);
    expect((await save(mine('my-b', '新しい'))).status).toBe(201);
    expect((await save(mine('my-a', '直した'))).status).toBe(200);
    expect(await call('GET')).toEqual({ status: 200, body: { items: [mine('my-b', '新しい'), mine('my-a', '直した')] } });
  });

  it('消すと一覧から消える。もう一度消しても失敗にしない', async () => {
    await save(mine('my-a'));
    expect((await call('DELETE', 'my-a')).status).toBe(200);
    expect((await call('DELETE', 'my-a')).status).toBe(200);
    expect(await titles()).toEqual([]);
  });

  it('ほかの人のお題は、id が分かっても読めず、変えられず、消せない', async () => {
    await save(mine('my-a', '1の人'));
    expect(await titles('user-2')).toEqual([]);
    // 本文に持ち主を書いても、ログイン情報の人の分になる
    await call('PUT', 'my-a', { ...mine('my-a', '2の人'), pk: 'USER#user-1', sub: 'user-1' }, 'user-2');
    expect(await titles('user-1')).toEqual(['1の人']);
    await call('DELETE', 'my-a', undefined, 'user-2');
    expect(await titles('user-1')).toEqual(['1の人']);
    expect(await titles('user-2')).toEqual([]);
  });

  it('未ログインなら何もせず 401', async () => {
    for (const [method, id, body] of [['GET'], ['PUT', 'my-a', mine('my-a')], ['DELETE', 'my-a']] as const) {
      expect((await call(method, id, body, null)).status).toBe(401);
    }
    expect(rows.size).toBe(0);
  });

  it('上限まで作れて、超えると断る。直すことはでき、消すとまた作れる。数は人ごとに数える', async () => {
    for (let i = 0; i < CUSTOM_MAX; i++) expect((await save(mine(`my-${i}`))).status).toBe(201);
    expect(await save(mine('my-over'))).toMatchObject({ status: 409, body: { code: 'custom_limit' } });
    expect((await save(mine('my-0', '直した'))).status).toBe(200);
    expect((await save(mine('my-0'), 'user-2')).status).toBe(201);
    await call('DELETE', 'my-1');
    await call('DELETE', 'my-1');
    expect((await save(mine('my-over'))).status).toBe(201);
    expect((await save(mine('my-over2'))).status).toBe(409);
  });

  it.each([
    ['id が URL と違う', 'my-a', mine('my-b')],
    ['用意されたお題の id', 'static-site', mine('static-site')],
    ['区切りの文字を含む id', 'my-a#b', mine('my-a#b')],
    ['題名が無い', 'my-a', mine('my-a', ' ')],
    ['採点の項目が無い', 'my-a', { ...mine('my-a'), checks: ['nope'] }],
    ['中身が無い', 'my-a', undefined],
  ])('%s なら 400 で保存しない', async (_, id, body) => {
    expect((await call('PUT', id, body)).status).toBe(400);
    expect(rows.size).toBe(0);
  });

  it('消すときも、id の形が違えば 400', async () => {
    expect((await call('DELETE', 'x'.repeat(2000))).status).toBe(400);
  });

  it('知らない項目は保存しない', async () => {
    await call('PUT', 'my-a', { ...mine('my-a'), extra: 'x'.repeat(1000) });
    expect((await call('GET')).body.items).toEqual([mine('my-a')]);
  });

  it('画面の上限まで日本語で書いても保存でき、それを超える大きさは断る', async () => {
    const all = { palette: SERVICES.map((s) => s.id), checks: CUSTOM_CHECKS.flatMap((g) => g.checks.map((c) => c.id)) };
    const full = { ...mine(`my-${'a'.repeat(40)}`, 'あ'.repeat(CUSTOM_LIMITS.title)), ...all, scenario: 'あ'.repeat(CUSTOM_LIMITS.scenario) };
    const line = (n: number, i: number) => `${i}${'あ'.repeat(n - 1)}`;
    const requirements = (n: number) => Array.from({ length: CUSTOM_LIMITS.requirements }, (_, i) => line(n, i));
    expect((await save({ ...full, requirements: requirements(CUSTOM_LIMITS.requirementsText / CUSTOM_LIMITS.requirements) })).status).toBe(201);
    expect((await save({ ...full, requirements: requirements(CUSTOM_LIMITS.requirementsText) })).status).toBe(413);
  });

  it('同時の保存でぶつかったらやり直し、続けば失敗を返す', async () => {
    const missing = Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
    const conflict = Object.assign(new Error('conflict'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'None' }, { Code: 'TransactionConflict' }] });
    fail = [missing, conflict];
    expect((await save(mine('my-a'))).status).toBe(201);
    fail = [missing, conflict, conflict, conflict, conflict];
    await expect(save(mine('my-b'))).rejects.toBe(conflict);
    expect(await titles()).toEqual(['題']);
  });

  it('退会を始めた人には、新しいお題を作らせない', async () => {
    rows.set('LEFT#user-1|LEFT', { pk: 'LEFT#user-1', sk: 'LEFT' });
    expect(await save(mine('my-a'))).toMatchObject({ status: 409, body: { code: 'account_leaving' } });
    expect(await titles()).toEqual([]);
    expect((await save(mine('my-a'), 'user-2')).status).toBe(201);
  });

  it('提出の履歴や最高点と混ざらない', async () => {
    await save(mine('my-a'));
    for (const sk of ['SUB#static-site#x', 'BEST#static-site', 'REVIEW#2026-12-24']) rows.set(sk, { pk: 'USER#user-1', sk });
    expect(await titles()).toEqual(['題']);
    expect([...rows.values()].map((r) => r.sk).filter((sk) => /^(SUB|BEST|REVIEW)#/.test(sk))).toHaveLength(3);
  });
});

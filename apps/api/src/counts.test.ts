import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { PROBLEMS } from '@dojo/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandler, DAILY_LIMIT } from './counts';
import { createReport } from './countsReport';

afterEach(() => vi.restoreAllMocks());

const origin = 'https://example.cloudfront.net';
const [first, second] = PROBLEMS;
const event = (body: unknown, from: string | undefined = origin) => ({ headers: { origin: from }, body: JSON.stringify(body), isBase64Encoded: false }) as unknown as APIGatewayProxyEventV2;

describe('お題ごとの人数の受付', () => {
  const setup = (send = vi.fn(async (_cmd: UpdateCommand): Promise<unknown> => ({}))) => ({
    send,
    // 日本時間では次の日
    handler: createHandler({ send, table: 'T', origin, now: () => new Date('2026-12-29T15:30:00Z') }),
  });

  it('日本時間の日付とお題ごとの行に、種類ごとに1を足すだけで、ほかには何も残さない', async () => {
    const { send, handler } = setup();
    expect(await handler(event({ problemId: first.id, kinds: ['graded', 'perfect', 'graded'], email: 'a@example.com' }))).toEqual({ statusCode: 204 });
    expect(send.mock.calls.map(([c]) => c.input)).toEqual([{
      TableName: 'T',
      Key: { pk: 'COUNTS', sk: `2026-12-30#${first.id}` },
      UpdateExpression: 'ADD #graded :one, #perfect :one',
      ConditionExpression: '(attribute_not_exists(#graded) OR #graded < :limit) AND (attribute_not_exists(#perfect) OR #perfect < :limit)',
      ExpressionAttributeNames: { '#graded': 'graded', '#perfect': 'perfect' },
      ExpressionAttributeValues: { ':one': 1, ':limit': DAILY_LIMIT },
    }]);
  });

  it('公開サイト以外からの分と、知らないお題・種類は、数えずに断る', async () => {
    const { send, handler } = setup();
    const ok = { problemId: first.id, kinds: ['opened'] };
    for (const from of ['http://localhost:5173', '']) expect(await handler(event(ok, from))).toMatchObject({ statusCode: 403 });
    for (const bad of [{ ...ok, problemId: 'my-1' }, { ...ok, kinds: [] }, { ...ok, kinds: ['opened', 'pk'] }, { ...ok, kinds: 'opened' }, null]) {
      expect(await handler(event(bad))).toMatchObject({ statusCode: 400 });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('1日の上限に達したら 429、DynamoDB の失敗は 503', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fail = (name: string) => setup(vi.fn(async () => Promise.reject(Object.assign(new Error('x'), { name })))).handler(event({ problemId: first.id, kinds: ['opened'] }));
    expect(await fail('ConditionalCheckFailedException')).toMatchObject({ statusCode: 429 });
    expect(log).not.toHaveBeenCalled();
    expect(await fail('ThrottlingException')).toMatchObject({ statusCode: 503 });
    expect(log).toHaveBeenCalledWith('{"event":"count_failed","error":"ThrottlingException"}');
  });
});

describe('お題ごとの人数のメール', () => {
  it('きのうまでの7日と28日を足し、開いた人の多い順に並べる。上限に達した日があれば知らせる', async () => {
    const pages = [
      { Items: [{ sk: `2026-12-01#${first.id}`, opened: 5, graded: 2 }, { sk: '2026-12-20#gone', opened: 9 }], LastEvaluatedKey: { pk: 'COUNTS' } },
      { Items: [{ sk: `2026-12-20#${first.id}`, opened: 100 }, { sk: `2026-12-21#${first.id}`, opened: 3, perfect: 1 }, { sk: `2026-12-27#${second.id}`, opened: DAILY_LIMIT }] },
    ];
    const send = vi.fn(async (_cmd: unknown) => pages.shift()!);
    const publish = vi.fn(async (_subject: string, _message: string) => {});
    await createReport({ send, publish, table: 'T', now: () => new Date('2026-12-28T00:00:00Z') })();
    const inputs = send.mock.calls.map(([c]) => (c as { input: Record<string, unknown> }).input);
    expect(inputs[0].ExpressionAttributeValues).toEqual({ ':pk': 'COUNTS', ':from': '2026-11-30', ':to': '2026-12-28' });
    expect(inputs[1].ExclusiveStartKey).toEqual({ pk: 'COUNTS' });
    const [subject, message] = publish.mock.calls[0];
    // SNS の件名は、100文字より短い半角だけ
    expect(subject).toMatch(/^[\x20-\x7e]{1,99}$/);
    const lines = message.split('\n');
    expect(lines[0]).toContain('2026-12-21 から 2026-12-27');
    expect(lines[3]).toBe(`${second.title}: 開いた 300（300）、採点 0（0）、満点 0（0） ※1日の上限に達した日があります`);
    expect(lines[4]).toBe(`${first.title}: 開いた 3（108）、採点 0（2）、満点 1（1）`);
    expect(lines.filter((l) => l.includes('開いた '))).toHaveLength(PROBLEMS.length);
  });
});

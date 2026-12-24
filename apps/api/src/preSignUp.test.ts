import type { PreSignUpTriggerEvent } from 'aws-lambda';
import type { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it } from 'vitest';
import { createHandler } from './preSignUp';

const event = (triggerSource = 'PreSignUp_SignUp') => ({ triggerSource, userName: 'x', request: { userAttributes: { email: 'someone@example.com' } }, response: {} }) as unknown as PreSignUpTriggerEvent;

/** 条件付きの加算だけをまねる */
function setup(limit: number) {
  const items = new Map<string, number>();
  const sent: UpdateCommand[] = [];
  let at = new Date('2026-12-24T03:00:00Z');
  const handler = createHandler(
    async (cmd) => {
      sent.push(cmd);
      const key = `${cmd.input.Key!.pk}/${cmd.input.Key!.sk}`;
      const n = items.get(key) ?? 0;
      if (n >= cmd.input.ExpressionAttributeValues![':limit']) throw Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
      items.set(key, n + 1);
    },
    'T',
    limit,
    () => at,
  );
  return { handler, items, sent, setNow: (iso: string) => (at = new Date(iso)) };
}

describe('新規登録の1日の上限', () => {
  it('上限までは event をそのまま返し、超えたら断る', async () => {
    const t = setup(2);
    const e = event();
    expect(await t.handler(e)).toBe(e);
    await t.handler(event());
    await expect(t.handler(event())).rejects.toThrow('signup_daily_limit');
    expect(t.items.get('SIGNUP_TOTAL/SIGNUP#2026-12-24')).toBe(2);
  });

  it('上限に達したあとの連打では DynamoDB を呼ばず、日本時間の翌日にまた受け付ける', async () => {
    const t = setup(1);
    await t.handler(event());
    for (let i = 0; i < 5; i++) await expect(t.handler(event())).rejects.toThrow('signup_daily_limit');
    expect(t.sent).toHaveLength(2);
    t.setNow('2026-12-24T15:00:00Z');
    await t.handler(event());
    expect(t.items.get('SIGNUP_TOTAL/SIGNUP#2026-12-25')).toBe(1);
  });

  it('メールアドレスを保存せず、記録は TTL で消える', async () => {
    const t = setup(1);
    await t.handler(event());
    expect(JSON.stringify(t.sent[0].input)).not.toContain('someone@example.com');
    expect(t.sent[0].input.ExpressionAttributeValues![':ttl']).toBe(Date.parse('2026-12-26T03:00:00Z') / 1000);
  });

  it('持ち主が AWS の画面から作るときは数えない', async () => {
    const t = setup(1);
    await t.handler(event('PreSignUp_AdminCreateUser'));
    expect(t.sent).toHaveLength(0);
  });

  it('数えられないときは断り、エラーの詳しい中身を外に出さない。次は数え直す', async () => {
    let fail = true;
    const handler = createHandler(
      async () => {
        if (fail) throw Object.assign(new Error('arn:aws:dynamodb:secret-detail'), { name: 'ThrottlingException' });
      },
      'T',
      1,
    );
    await expect(handler(event())).rejects.toThrow(/^signup_unavailable ThrottlingException$/);
    fail = false;
    await expect(handler(event())).resolves.toBeDefined();
  });
});

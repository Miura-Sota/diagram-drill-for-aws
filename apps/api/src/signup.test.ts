import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { AdminCreateUserInput } from '@aws-sdk/client-cognito-identity-provider';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandler, mailDay, newCode, normalizeEmail } from './signup';

const event = (email: unknown, sourceIp = '203.0.113.1') =>
  ({ body: JSON.stringify({ email }), isBase64Encoded: false, requestContext: { http: { sourceIp } } }) as unknown as APIGatewayProxyEventV2;
const fail = (name: string) => Object.assign(new Error('secret-detail'), { name });

/** 条件付きの加算と、Cognito の利用者の状態だけをまねる */
function setup({ total = 40, open = true } = {}) {
  const items = new Map<string, number>();
  const users = new Map<string, 'invited' | 'confirmed'>();
  const created: AdminCreateUserInput[] = [];
  const waits: number[] = [];
  const s = { at: new Date('2026-12-24T03:00:00Z'), writes: 0, countError: '', createError: '' };
  const handler = createHandler({
    count: async (cmd) => {
      s.writes++;
      if (s.countError) throw fail(s.countError);
      const key = `${cmd.input.Key!.pk}/${cmd.input.Key!.sk}`;
      const n = items.get(key) ?? 0;
      if (n >= cmd.input.ExpressionAttributeValues![':limit']) throw fail('ConditionalCheckFailedException');
      items.set(key, n + 1);
    },
    createUser: async (input) => {
      created.push(input);
      if (input.MessageAction === 'RESEND') {
        if (users.get(input.Username) === 'confirmed') throw fail('UnsupportedUserStateException');
        return;
      }
      if (users.has(input.Username)) throw fail('UsernameExistsException');
      if (s.createError) throw fail(s.createError);
      users.set(input.Username, 'invited');
    },
    table: 'T',
    userPoolId: 'P',
    open,
    total,
    now: () => s.at,
    wait: async (ms) => waits.push(ms),
  });
  return { s, items, users, created, waits, post: async (email: unknown, ip?: string) => (await handler(event(email, ip))) as { statusCode: number; body: string } };
}

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  vi.spyOn(console, 'error').mockImplementation((...a) => void logged.push(a.join(' ')));
});
afterEach(() => vi.restoreAllMocks());

describe('新規登録の受付', () => {
  it('通った人だけを作り、登録コードをメールで送らせる', async () => {
    const t = setup();
    expect(await t.post(' Someone@Example.com ')).toMatchObject({ statusCode: 202, body: '{}' });
    expect(t.created).toHaveLength(1);
    expect(t.created[0]).toMatchObject({ UserPoolId: 'P', Username: 'someone@example.com', DesiredDeliveryMediums: ['EMAIL'] });
    expect(t.created[0].UserAttributes).toContainEqual({ Name: 'email_verified', Value: 'true' });
  });

  it('新しい人・コードを受け取った人・使っている人・メールを送れない人で、返事と待ち時間が同じ', async () => {
    const t = setup();
    t.users.set('invited@example.com', 'invited');
    t.users.set('confirmed@example.com', 'confirmed');
    const replies = [await t.post('new@example.com'), await t.post('invited@example.com'), await t.post('confirmed@example.com')];
    for (const name of ['CodeDeliveryFailureException', 'LimitExceededException']) {
      t.s.createError = name;
      replies.push(await t.post(`${name}@example.com`));
    }
    for (const r of replies) expect(r).toEqual(replies[0]);
    expect(t.waits).toEqual([3000, 3000, 3000, 3000, 3000]);
  });

  it('コードを受け取った人には、前と違うコードを送り直す', async () => {
    const t = setup();
    await t.post('a@example.com');
    await t.post('a@example.com');
    const [first, , resent] = t.created;
    expect(resent.MessageAction).toBe('RESEND');
    expect(resent.TemporaryPassword).not.toBe(first.TemporaryPassword);
  });

  it('同じ接続元は1日5回、同じメールアドレスは1日3回まで。断った分は Cognito を呼ばず、全体の枠も使わない', async () => {
    const t = setup();
    for (let i = 0; i < 5; i++) await t.post(`u${i}@example.com`);
    const calls = t.created.length;
    expect(JSON.parse((await t.post('u9@example.com')).body)).toEqual({ code: 'signup_ip_limit' });
    expect(t.created).toHaveLength(calls);
    expect(t.items.get('SIGNUP_TOTAL/SIGNUP_MAIL#2026-12-23')).toBe(5);

    const m = setup();
    for (let i = 0; i < 3; i++) await m.post('a@example.com', `203.0.113.${i}`);
    const before = m.created.length;
    expect(JSON.parse((await m.post('A@example.com', '203.0.113.9')).body)).toEqual({ code: 'signup_email_limit' });
    expect(m.created).toHaveLength(before);
    expect(m.items.get('SIGNUP_TOTAL/SIGNUP_MAIL#2026-12-23')).toBe(3);
  });

  it('全体の上限に達したら、DynamoDB も Cognito も呼ばずに断り、メールの上限が戻る18時にまた受け付ける', async () => {
    const t = setup({ total: 1 });
    await t.post('a@example.com', '1.1.1.1');
    expect(await t.post('b@example.com', '1.1.1.2')).toMatchObject({ statusCode: 429, body: '{"code":"signup_daily_limit"}' });
    const { writes } = t.s;
    for (let i = 0; i < 5; i++) await t.post(`c${i}@example.com`, `1.1.2.${i}`);
    expect(t.s.writes).toBe(writes);
    expect(t.created).toHaveLength(1);
    // 持ち主に知らせるメールの目印。infra の指標がこの言葉を探す。連打されても1回だけ残す
    expect(logged).toEqual(['{"event":"signup_daily_limit"}']);
    t.s.at = new Date('2026-12-24T09:00:00Z');
    expect(await t.post('b@example.com', '1.1.1.2')).toMatchObject({ statusCode: 202 });
  });

  it('閉じているとき・形のおかしいメールアドレス・数えられないときは、Cognito を呼ばない', async () => {
    const closed = setup({ open: false });
    expect(await closed.post('a@example.com')).toMatchObject({ statusCode: 403, body: '{"code":"signup_closed"}' });
    expect(closed.s.writes).toBe(0);
    const t = setup();
    expect(await t.post('not-an-email')).toMatchObject({ statusCode: 400, body: '{"code":"invalid_email"}' });
    expect(t.s.writes).toBe(0);
    t.s.countError = 'ThrottlingException';
    expect(await t.post('a@example.com')).toMatchObject({ statusCode: 503, body: '{"code":"signup_unavailable"}' });
    expect([...closed.created, ...t.created]).toEqual([]);
  });

  it('Cognito の思わぬ失敗は 503。ログには種類だけを残す', async () => {
    const t = setup();
    t.s.createError = 'AccessDeniedException';
    expect(await t.post('a@example.com')).toMatchObject({ statusCode: 503 });
    expect(logged).toEqual(['{"event":"signup_failed","error":"AccessDeniedException"}']);
  });

  it('メールアドレス・接続元・コードを、DynamoDB にもログにも返事にも残さない', async () => {
    const t = setup();
    t.s.createError = 'CodeDeliveryFailureException';
    const r = await t.post('someone@example.com', '203.0.113.7');
    const kept = JSON.stringify([...t.items.keys(), ...logged, r]);
    for (const secret of ['someone', '203.0.113.7', t.created[0].TemporaryPassword, 'secret-detail']) expect(kept).not.toContain(secret);
  });
});

describe('メールアドレスと登録コード', () => {
  it('形を確かめて小文字にそろえる', () => {
    expect(normalizeEmail(' A.b+c@Example.co.jp ')).toBe('a.b+c@example.co.jp');
    for (const bad of [undefined, 1, '', 'a', 'a@b', 'a b@example.com', 'a@example.com\nb@example.com', 'a@example.com,b@example.com', `${'a'.repeat(250)}@example.com`]) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });
  it('コードはパスワードの決まり（8文字以上・4種類）を満たし、毎回違う', () => {
    const codes = Array.from({ length: 200 }, newCode);
    for (const c of codes) expect(c).toMatch(/^([A-HJKMNP-Z][a-km-z]{2}[2-9])(-[A-HJKMNP-Z][a-km-z]{2}[2-9]){2}$/);
    expect(new Set(codes).size).toBe(codes.length);
  });
  it('1日の区切りは日本時間の18時', () => {
    expect(mailDay(new Date('2026-12-24T08:59:59Z'))).toBe('2026-12-23');
    expect(mailDay(new Date('2026-12-24T09:00:00Z'))).toBe('2026-12-24');
  });
});

import { randomInt } from 'node:crypto';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import type { AdminCreateUserInput } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { SignUpErrorCode } from '@dojo/shared';
import { dailyHash } from './db';
import { json, readBody } from './http';

/**
 * 新規登録の受付（POST /signup、ログイン不要）。
 *
 * Cognito の自己登録は、だれでも何度でも呼べて、作られた人数で料金が決まる。そこで自己登録は閉じたままにし、
 * ここで回数を数えて、通った分だけを管理者の操作（AdminCreateUser）で作る。断った分は Cognito を呼ばない。
 *
 * - 本人の確認: Cognito が仮のパスワードをメールで送る（画面では「登録コード」と呼ぶ）。届いた人だけがログインを始められる
 * - 本当のパスワード: 画面から Cognito へ直接送る。ここは通らない
 * - 登録済みかどうか: 返事の中身も、返すまでの時間も同じにして、分からないようにする
 */

/**
 * 1日の回数。学校や会社では同じ接続元を大勢で使うので、少なくしすぎない。
 * API の入口は IPv4 だけ（CDK の既定）。IPv6 も受けるようにしたら、1人で多くのアドレスを使えるので、/64 の単位で数える
 */
const PER_IP = 5;
/** 送り直しの分も含む。ほかの人のメールアドレスに、何通も送りつけられないようにする */
const PER_EMAIL = 3;
/** Cognito を呼んだあと、返事をするまでの時間。新しい人だけメールの送信などで長くかかるので、それより長くする */
const REPLY_AFTER_MS = 3000;

const HOUR = 60 * 60 * 1000;
const KEEP_MS = 2 * 24 * HOUR;

/** Cognito のメールの上限（1日50通）は 9:00 UTC（日本時間18:00）に戻る。数える1日も、これに合わせる */
export const mailDay = (now: Date) => new Date(now.getTime() - 9 * HOUR).toISOString().slice(0, 10);

/** 前後の空白を除き、小文字にそろえる（Cognito は大文字と小文字を区別しない設定）。形がおかしければ null */
export function normalizeEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const email = input.trim().toLowerCase();
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@([a-z0-9-]+\.)+[a-z]{2,}$/.test(email) ? email : null;
}

/** 登録コード。読み間違えやすい文字（0とO、1とlなど）を除く。ユーザープールのパスワードの決まり（4種類の文字）も満たす */
export function newCode(): string {
  const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[randomInt(chars.length)]).join('');
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digit = '23456789';
  const part = () => pick(upper, 1) + pick(lower, 2) + pick(digit, 1);
  return [part(), part(), part()].join('-');
}

const nameOf = (e: unknown) => String((e as { name?: unknown } | null)?.name);

export interface SignUpDeps {
  /** DynamoDB への加算 */
  count: (cmd: UpdateCommand) => Promise<unknown>;
  createUser: (input: AdminCreateUserInput) => Promise<unknown>;
  table: string;
  userPoolId: string;
  open: boolean;
  /** アプリ全体の1日の上限 */
  total: number;
  now?: () => Date;
  wait?: (ms: number) => Promise<unknown>;
}

export function createHandler({ count, createUser, table, userPoolId, open, total, now = () => new Date(), wait = (ms) => new Promise((r) => setTimeout(r, ms)) }: SignUpDeps) {
  // 全体の上限に達した日は覚えておき、連打されても DynamoDB を呼ばない（ほかの人の保存の分を使わない）
  let fullDay = '';

  const refuse = (status: number, code: SignUpErrorCode) => json(status, { code });

  /** 1回分を数える。上限に達していたら false。同時に来ても超えないよう、確認と加算を1回で済ませる */
  const take = async (pk: string, day: string, limit: number, at: Date): Promise<boolean> => {
    try {
      await count(
        new UpdateCommand({
          TableName: table,
          Key: { pk, sk: `SIGNUP_MAIL#${day}` },
          UpdateExpression: 'SET #ttl = :ttl ADD #n :one',
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit',
          ExpressionAttributeNames: { '#n': 'count', '#ttl': 'expiresAt' },
          ExpressionAttributeValues: { ':one': 1, ':limit': limit, ':ttl': Math.floor((at.getTime() + KEEP_MS) / 1000) },
        }),
      );
      return true;
    } catch (e) {
      if (nameOf(e) === 'ConditionalCheckFailedException') return false;
      throw e;
    }
  };

  /** 利用者を作って登録コードを送る。作ってあってまだログインしていない人には、新しいコードを送り直す */
  const invite = async (email: string): Promise<boolean> => {
    const input = (): AdminCreateUserInput => ({ UserPoolId: userPoolId, Username: email, TemporaryPassword: newCode(), DesiredDeliveryMediums: ['EMAIL'] });
    try {
      try {
        // コードが届かなければログインできないので、ログインできた時点でメールアドレスは本人のものと分かる
        await createUser({ ...input(), UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }] });
      } catch (e) {
        if (nameOf(e) !== 'UsernameExistsException') throw e;
        await createUser({ ...input(), MessageAction: 'RESEND' });
      }
      return true;
    } catch (e) {
      const name = nameOf(e);
      // すでに使っている人。何も送らず、外からは同じに見せる
      if (name === 'UnsupportedUserStateException') return true;
      console.error(JSON.stringify({ event: 'signup_failed', error: name }));
      // メールを送れないのは新しい人のときだけなので、返事を変えると登録済みかどうかが分かってしまう
      return name === 'CodeDeliveryFailureException' || name === 'LimitExceededException';
    }
  };

  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
    if (!open) return refuse(403, 'signup_closed');
    const at = now();
    const day = mailDay(at);
    if (day === fullDay) return refuse(429, 'signup_daily_limit');
    const req = readBody(event);
    if ('error' in req) return req.error;
    const email = normalizeEmail(req.body.email);
    if (!email) return refuse(400, 'invalid_email');

    // 接続元とメールアドレスは、数えるためだけに使う。そのままは残さず、日付と混ぜて変換した値にする（別の日の値とは結び付かない）
    const key = (kind: string, value: string) => `SIGNUP_${kind}#${dailyHash(day, value)}`;
    try {
      // 全体の分は最後に数える。先に数えると、断る連打だけで全体の枠がなくなる
      if (!(await take(key('IP', event.requestContext.http.sourceIp), day, PER_IP, at))) return refuse(429, 'signup_ip_limit');
      if (!(await take(key('EMAIL', email), day, PER_EMAIL, at))) return refuse(429, 'signup_email_limit');
      if (!(await take('SIGNUP_TOTAL', day, total, at))) {
        fullDay = day;
        // 持ち主に知らせるメールの目印（infra/lib/dojo-stack.ts の SignUpStopped）。上の fullDay があるので、連打されても何度も残らない
        console.error(JSON.stringify({ event: 'signup_daily_limit' }));
        return refuse(429, 'signup_daily_limit');
      }
    } catch (e) {
      // 数えられないときは通さない
      console.error(JSON.stringify({ event: 'signup_count_failed', error: nameOf(e) }));
      return refuse(503, 'signup_unavailable');
    }
    const [sent] = await Promise.all([invite(email), wait(REPLY_AFTER_MS)]);
    return sent ? json(202, {}) : refuse(503, 'signup_unavailable');
  };
}

/** 上限は費用を守るものなので、設定が無い・壊れているときは動かさない */
function limitFromEnv(): number {
  const n = Number(process.env.SIGNUP_DAILY_LIMIT);
  if (!Number.isInteger(n) || n < 1) throw new Error('invalid SIGNUP_DAILY_LIMIT');
  return n;
}

let cached: ReturnType<typeof createHandler> | undefined;
export const handler = async (event: APIGatewayProxyEventV2) => {
  if (!cached) {
    const { AdminCreateUserCommand, CognitoIdentityProviderClient } = await import('@aws-sdk/client-cognito-identity-provider');
    // 自動でやり直すと、メールが2通届いて先のコードが使えなくなることがあるので、1回だけにする
    const cognito = new CognitoIdentityProviderClient({ maxAttempts: 1 });
    const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    cached = createHandler({
      count: (cmd) => db.send(cmd),
      createUser: (input) => cognito.send(new AdminCreateUserCommand(input)),
      table: process.env.TABLE_NAME!,
      userPoolId: process.env.USER_POOL_ID!,
      open: process.env.SIGN_UP === 'open',
      total: limitFromEnv(),
    });
  }
  return cached(event);
};

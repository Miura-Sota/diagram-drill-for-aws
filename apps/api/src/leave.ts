import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { LeaveErrorCode } from '@dojo/shared';
import { leftKey } from './db';
import { json, userPartition } from './http';

/**
 * 退会（DELETE /account）。ログイン中の本人のデータとアカウントを消す。
 *
 * 1. Cognito に聞いて、ログインがまだ有効か確かめる（だめなら何も消さない）
 * 2. 退会の目印を書く。ここから先、ほかの端末やタブからの保存は断られる（db.ts の notLeft）
 * 3. USER#<sub> の下をすべて消す
 * 4. 空になったのを確かめてから、Cognito のアカウントを消す
 *
 * アカウントを最後に消すので、途中で止まってもログインでき、もう一度呼べば続きから進む。
 * データが多いと1回では終わらない。{ done: false } を返したら、画面がもう一度呼ぶ。
 *
 * 消す相手はアクセストークンだけで決める。Cognito の DeleteUser は、そのトークンの本人しか消せない
 * （利用者を選んで消せる管理者の権限は、この Lambda に付けていない）
 */

/** 1回の呼び出しで消し続ける時間。Lambda は同時に10個までしか動かせないことがあるので、長く占有しない */
export const WORK_MS = 5000;
/** 1秒に使う書き込みの量。テーブル全体の上限（dojo-stack.ts の TABLE_MAX、1秒15）を使い切らず、ほかの人の保存の分を残す */
const WRITES_PER_SECOND = 10;
const PAGE_SIZE = 10;
/** 目印を残す時間。消したあとも、出してあるトークンは最長1時間使えるので、それより長くする */
const KEEP_MS = 24 * 60 * 60 * 1000;

const nameOf = (e: unknown) => String((e as { name?: unknown } | null)?.name);

export interface LeaveDeps {
  send: (cmd: PutCommand | QueryCommand | DeleteCommand) => Promise<{ Items?: Record<string, unknown>[]; ConsumedCapacity?: { CapacityUnits?: number } }>;
  /** どちらもアクセストークンの本人だけを相手にする */
  cognito: { getUser: (accessToken: string) => Promise<unknown>; deleteUser: (accessToken: string) => Promise<unknown> };
  table: string;
  now?: () => number;
  wait?: (ms: number) => Promise<unknown>;
}

export function createHandler({ send, cognito, table, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }: LeaveDeps) {
  const refuse = (status: number, code: LeaveErrorCode) => json(status, { code });

  /** 本人の分を消す。時間が来たら途中でやめて false */
  const sweep = async (userPk: string): Promise<boolean> => {
    const started = now();
    let used = 0;
    let deleted = 0;
    for (;;) {
      const { Items = [] } = await send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': userPk },
          ProjectionExpression: 'sk',
          Limit: PAGE_SIZE,
          // 目印を書く直前に保存されたものも、見落とさないように
          ConsistentRead: true,
        }),
      );
      if (Items.length === 0) return true;
      for (const { sk } of Items) {
        const ahead = started + (used / WRITES_PER_SECOND) * 1000 - now();
        if (ahead > 0) await wait(ahead);
        // 読むだけで時間が過ぎても、1回に1つは進める
        if (deleted > 0 && now() - started >= WORK_MS) return false;
        const r = await send(new DeleteCommand({ TableName: table, Key: { pk: userPk, sk }, ReturnConsumedCapacity: 'TOTAL' }));
        used += r.ConsumedCapacity?.CapacityUnits ?? 1;
        deleted++;
      }
    }
  };

  /** Cognito を呼ぶ。もう消えている人なら 'gone'、断るべきときは返事 */
  const ask = async (step: string, call: () => Promise<unknown>): Promise<'ok' | 'gone' | { refused: APIGatewayProxyResultV2 }> => {
    try {
      await call();
      return 'ok';
    } catch (e) {
      const name = nameOf(e);
      if (name === 'UserNotFoundException') return 'gone';
      if (name === 'NotAuthorizedException') return { refused: refuse(401, 'sign_in_again') };
      // エラーの本文には利用者の情報が入りうるので、種類だけを残す
      console.error(JSON.stringify({ event: 'leave_failed', step, error: name }));
      return { refused: refuse(503, 'leave_unavailable') };
    }
  };

  return async (event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyResultV2> => {
    const userPk = userPartition(event);
    // API Gateway が確かめたのと同じトークン。Cognito の操作に使えるのはアクセストークンだけ
    const token = event.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!userPk || !token || event.requestContext.authorizer.jwt.claims.token_use !== 'access') return refuse(401, 'sign_in_again');

    const user = await ask('get', () => cognito.getUser(token));
    if (typeof user === 'object') return user.refused;
    try {
      await send(new PutCommand({ TableName: table, Item: { ...leftKey(userPk), expiresAt: Math.floor((now() + KEEP_MS) / 1000) } }));
      if (!(await sweep(userPk))) return json(202, { done: false });
    } catch (e) {
      console.error(JSON.stringify({ event: 'leave_failed', step: 'data', error: nameOf(e) }));
      return refuse(503, 'leave_unavailable');
    }
    // 前の返事が届かず、もう一度押した人。アカウントはもう無い
    if (user === 'gone') return json(200, { done: true });
    const removed = await ask('delete', () => cognito.deleteUser(token));
    return typeof removed === 'object' ? removed.refused : json(200, { done: true });
  };
}

let cached: ReturnType<typeof createHandler> | undefined;
export const handler = async (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  if (!cached) {
    const { CognitoIdentityProviderClient, DeleteUserCommand, GetUserCommand } = await import('@aws-sdk/client-cognito-identity-provider');
    const client = new CognitoIdentityProviderClient({});
    const db = DynamoDBDocumentClient.from(new DynamoDBClient({ maxAttempts: 5 }));
    cached = createHandler({
      send: (cmd) => db.send(cmd as DeleteCommand) as never,
      cognito: {
        getUser: (AccessToken) => client.send(new GetUserCommand({ AccessToken })),
        deleteUser: (AccessToken) => client.send(new DeleteUserCommand({ AccessToken })),
      },
      table: process.env.TABLE_NAME!,
    });
  }
  return cached(event);
};

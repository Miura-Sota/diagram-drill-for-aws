import type { PreSignUpTriggerEvent } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { jstDay } from './reviewQuota';

const KEEP_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Cognito の自己登録の直前に呼ばれる、予備の歯止め。1日の登録数を数え、上限を超えたら断る。
 * 普段の登録は signup.ts が受け付け、自己登録は閉じているので、ここでは何も断らない。
 * コンソールで自己登録を開けてしまったときに、作られる人数（＝料金）に天井を付けるためにある。
 *   テーブル: pk=SIGNUP_TOTAL  sk=SIGNUP#<日本時間の日付>（TTL で消える。メールアドレスなどは記録しない）
 */
export function createHandler(send: (cmd: UpdateCommand) => Promise<unknown>, table: string, limit: number, now: () => Date = () => new Date()) {
  // 上限に達した日は覚えておき、連打されても DynamoDB を呼ばない（ほかの人の保存の分を使わない）
  let fullDay = '';
  return async (event: PreSignUpTriggerEvent): Promise<PreSignUpTriggerEvent> => {
    // signup.ts と、持ち主が AWS の画面から作るときは数えない
    if (event.triggerSource === 'PreSignUp_AdminCreateUser') return event;
    const at = now();
    const { day } = jstDay(at);
    if (day === fullDay) throw new Error('signup_daily_limit');
    try {
      await send(
        new UpdateCommand({
          TableName: table,
          Key: { pk: 'SIGNUP_TOTAL', sk: `SIGNUP#${day}` },
          UpdateExpression: 'SET #ttl = :ttl ADD #n :one',
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit',
          ExpressionAttributeNames: { '#n': 'count', '#ttl': 'expiresAt' },
          ExpressionAttributeValues: { ':one': 1, ':limit': limit, ':ttl': Math.floor((at.getTime() + KEEP_MS) / 1000) },
        }),
      );
    } catch (e) {
      const name = String((e as { name?: unknown } | null)?.name);
      if (name === 'ConditionalCheckFailedException') {
        fullDay = day;
        throw new Error('signup_daily_limit');
      }
      // 数えられないときも断る。この文は登録しようとした人に返るので、エラーの種類だけにする
      throw new Error(`signup_unavailable ${name}`);
    }
    return event;
  };
}

/** 上限は費用を守るものなので、設定が無い・壊れているときは動かさない */
function limitFromEnv(): number {
  const n = Number(process.env.SIGNUP_DAILY_LIMIT);
  if (!Number.isInteger(n) || n < 1) throw new Error('invalid SIGNUP_DAILY_LIMIT');
  return n;
}

let cached: ReturnType<typeof createHandler> | undefined;
export const handler = (event: PreSignUpTriggerEvent) => {
  if (!cached) {
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    cached = createHandler((cmd) => client.send(cmd), process.env.TABLE_NAME!, limitFromEnv());
  }
  return cached(event);
};

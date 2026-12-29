import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { findProblem, isCountKind } from '@dojo/shared';
import { conditionFailed } from './db';
import { json, readBody } from './http';
import { jstDay } from './reviewQuota';

/**
 * お題ごとの人数の受付（POST /counts、ログイン不要）。
 * 残すのは、日ごと・お題ごとの合計だけ（pk=COUNTS、sk=<日付>#<お題のid>）。だれが・どこからかは、受け取っても残さない
 */
export const COUNTS_PK = 'COUNTS';
/** お題と種類ごとの、1日の上限。連打されても、数字がこれより大きくは狂わない */
export const DAILY_LIMIT = 300;

export interface CountsDeps {
  send: (cmd: UpdateCommand) => Promise<unknown>;
  table: string;
  /** 公開サイト。手元で動かした画面などからの分は数えない */
  origin: string;
  now?: () => Date;
}

export function createHandler({ send, table, origin, now = () => new Date() }: CountsDeps) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
    if (event.headers.origin !== origin) return json(403, { message: 'unknown origin' });
    const req = readBody(event);
    if ('error' in req) return req.error;
    const problem = findProblem(req.body.problemId);
    const input = req.body.kinds;
    if (!problem || !Array.isArray(input) || input.length === 0 || !input.every(isCountKind)) return json(400, { message: 'invalid count' });
    const kinds = [...new Set(input)];
    try {
      await send(
        new UpdateCommand({
          TableName: table,
          Key: { pk: COUNTS_PK, sk: `${jstDay(now()).day}#${problem.id}` },
          UpdateExpression: `ADD ${kinds.map((k) => `#${k} :one`).join(', ')}`,
          ConditionExpression: kinds.map((k) => `(attribute_not_exists(#${k}) OR #${k} < :limit)`).join(' AND '),
          ExpressionAttributeNames: Object.fromEntries(kinds.map((k) => [`#${k}`, k])),
          ExpressionAttributeValues: { ':one': 1, ':limit': DAILY_LIMIT },
        }),
      );
      return { statusCode: 204 };
    } catch (e) {
      if (conditionFailed(e)) return json(429, { message: 'daily limit' });
      console.error(JSON.stringify({ event: 'count_failed', error: String((e as { name?: unknown } | null)?.name) }));
      return json(503, { message: 'unavailable' });
    }
  };
}

let cached: ReturnType<typeof createHandler> | undefined;
export const handler = async (event: APIGatewayProxyEventV2) => {
  if (!cached) {
    const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    cached = createHandler({ send: (cmd) => db.send(cmd), table: process.env.TABLE_NAME!, origin: process.env.SITE_ORIGIN! });
  }
  return cached(event);
};

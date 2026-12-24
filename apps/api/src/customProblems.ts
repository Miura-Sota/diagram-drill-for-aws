import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ACCOUNT_LEAVING, CUSTOM_MAX, CUSTOM_MAX_BYTES, isCustomId, parseCustomProblem } from '@dojo/shared';
import { cancelCodes, notLeft, type Send } from './db';
import { json, readBody } from './http';

const MAX_ATTEMPTS = 4;

const conditionFailed = (e: unknown) => (e as { name?: unknown })?.name === 'ConditionalCheckFailedException';

/**
 * 自分で作ったお題。本人の分だけを読み書きする（userPk はログイン情報から決め、リクエストの値は使わない）
 * GET    /custom-problems      … 全件（新しい順）
 * PUT    /custom-problems/{id} … 保存。同じ id があれば置き換える
 * DELETE /custom-problems/{id} … 削除。無ければ何もしない
 * テーブル: pk=USER#<sub>
 *   お題 sk=CUSTOM#<id>（id は作った時刻で始まるので、sk の順が作った順になる）
 *   件数 sk=CUSTOM_COUNT（上限を同時の保存でも超えないよう、お題の追加・削除と一緒に書き換える）
 */
export function createCustomProblems(send: Send, table: string) {
  const keyOf = (userPk: string, id: string) => ({ pk: userPk, sk: `CUSTOM#${id}` });
  const countBy = (userPk: string, by: 1 | -1) => ({
    TableName: table,
    Key: { pk: userPk, sk: 'CUSTOM_COUNT' },
    UpdateExpression: 'ADD #n :by',
    ConditionExpression: by > 0 ? 'attribute_not_exists(#n) OR #n < :limit' : '#n > :limit',
    ExpressionAttributeNames: { '#n': 'count' },
    ExpressionAttributeValues: { ':by': by, ':limit': by > 0 ? CUSTOM_MAX : 0 },
  });

  /** まとめて書く。ほかの保存とぶつかったら少し待ってやり直す。条件に合わなければ、合わなかったものを items の順に返す */
  const transact = async (items: NonNullable<TransactWriteCommand['input']['TransactItems']>): Promise<boolean[]> => {
    for (let attempt = 1; ; attempt++) {
      try {
        await send(new TransactWriteCommand({ TransactItems: items }));
        return [];
      } catch (e) {
        const codes = cancelCodes(e);
        const failed = codes.map((c) => c === 'ConditionalCheckFailed');
        if (failed.includes(true)) return failed;
        if (!codes.includes('TransactionConflict') || attempt >= MAX_ATTEMPTS) throw e;
        await new Promise((r) => setTimeout(r, 50 * attempt + Math.random() * 50));
      }
    }
  };

  const save = async (userPk: string, id: string, input: unknown): Promise<APIGatewayProxyResultV2> => {
    const problem = parseCustomProblem(input);
    if (!problem || problem.id !== id) return json(400, { message: 'invalid problem' });
    if (Buffer.byteLength(JSON.stringify(problem), 'utf8') > CUSTOM_MAX_BYTES) return json(413, { message: 'problem too large' });
    const put = { TableName: table, Item: { ...keyOf(userPk, id), problem } };
    for (let attempt = 1; ; attempt++) {
      try {
        await send(new PutCommand({ ...put, ConditionExpression: 'attribute_exists(pk)' }));
        return json(200, { problem });
      } catch (e) {
        if (!conditionFailed(e)) throw e;
      }
      const [exists, full, left] = await transact([
        { Put: { ...put, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Update: countBy(userPk, 1) },
        // 上の置き換えには付けない。退会の途中でも、もとからあるお題の中身が変わるだけで、そのあと消える
        notLeft(table, userPk),
      ]);
      if (left) return json(409, { message: 'account is being deleted', code: ACCOUNT_LEAVING });
      // 同じお題が別のタブから先に保存された。置き換えとしてやり直す
      if (exists && attempt < MAX_ATTEMPTS) continue;
      if (exists) throw new Error('custom problem keeps changing');
      return full ? json(409, { message: 'too many problems', code: 'custom_limit' }) : json(201, { problem });
    }
  };

  const remove = async (userPk: string, id: string): Promise<APIGatewayProxyResultV2> => {
    const [missing, broken] = await transact([
      { Delete: { TableName: table, Key: keyOf(userPk, id), ConditionExpression: 'attribute_exists(pk)' } },
      { Update: countBy(userPk, -1) },
    ]);
    if (!missing && broken) throw new Error('custom problem count is out of step');
    return json(200, {});
  };

  return async (event: APIGatewayProxyEventV2WithJWTAuthorizer, userPk: string): Promise<APIGatewayProxyResultV2> => {
    const id = event.pathParameters?.id ?? '';
    switch (event.routeKey) {
      case 'GET /custom-problems': {
        // 上限まで作っても数百KBなので、1回の Query（上限1MB）で全件読める。保存した直後にも正しく出るよう、強い整合性で読む
        const res = await send(
          new QueryCommand({
            TableName: table,
            KeyConditionExpression: 'pk = :pk AND begins_with(sk, :sk)',
            ExpressionAttributeValues: { ':pk': userPk, ':sk': 'CUSTOM#' },
            ScanIndexForward: false,
            ConsistentRead: true,
          }),
        );
        return json(200, { items: (res.Items ?? []).map((i) => i.problem) });
      }
      case 'PUT /custom-problems/{id}': {
        const req = readBody(event);
        return 'error' in req ? req.error : save(userPk, id, req.body);
      }
      case 'DELETE /custom-problems/{id}':
        return isCustomId(id) ? remove(userPk, id) : json(400, { message: 'invalid id' });
      default:
        return json(405, { message: 'method not allowed' });
    }
  };
}

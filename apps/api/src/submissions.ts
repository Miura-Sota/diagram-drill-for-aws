import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { ACCOUNT_LEAVING, findProblem, scoreProblem } from '@dojo/shared';
import { createCustomProblems } from './customProblems';
import { cancelCodes, notLeft, type Send } from './db';
import { createDrafts } from './drafts';
import { json, readDiagramRequest, userPartition } from './http';

const PAGE_SIZE = 50;
const MAX_WRITE_ATTEMPTS = 4;

const encodeToken = (key?: Record<string, unknown>) => (key ? Buffer.from(JSON.stringify(key)).toString('base64url') : undefined);

function decodeToken(token: string | undefined, userPk: string): Record<string, unknown> | null | undefined {
  if (!token) return undefined;
  try {
    const key = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    // 他人のパーティションを指すトークンは受け付けない
    if (typeof key?.pk !== 'string' || key.pk !== userPk || typeof key?.sk !== 'string') return null;
    return { pk: key.pk, sk: key.sk };
  } catch {
    return null;
  }
}

/**
 * POST /submissions  … 図を提出。入力を検証・正規化し、サーバー側で再採点して保存
 * GET  /submissions?problemId=xxx&nextToken=yyy … 自分の提出履歴（新しい順、50件ずつ）
 * GET  /best-scores … 自分の問題ごとの最高点（まとめて全件）
 * /custom-problems … 自分で作ったお題（customProblems.ts）
 * /drafts … 描きかけの図（drafts.ts）
 * テーブル: pk=USER#<sub>
 *   提出   sk=SUB#<problemId>#<ISO時刻>
 *   最高点 sk=BEST#<problemId>（提出のたびに、超えたときだけ上書きする）
 */
export function createHandler(send: Send, table: string, now: () => Date = () => new Date()) {
  const customProblems = createCustomProblems(send, table);
  const drafts = createDrafts(send, table, now);
  return async (event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyResultV2> => {
    const userPk = userPartition(event);
    if (!userPk) return json(401, { message: 'unauthorized' });
    if (event.routeKey.includes(' /custom-problems')) return customProblems(event, userPk);
    if (event.routeKey.includes(' /drafts/')) return drafts(event, userPk);

    if (event.routeKey === 'POST /submissions') {
      const req = readDiagramRequest(event);
      if ('error' in req) return req.error;
      const { problem, diagram: normalized } = req;

      const result = scoreProblem(normalized, problem);
      const createdAt = now().toISOString();
      const submission = {
        TableName: table,
        Item: {
          pk: userPk,
          sk: `SUB#${problem.id}#${createdAt}`,
          problemId: problem.id,
          diagram: normalized,
          score: result.score,
          results: result.results,
          createdAt,
        },
      };
      const best = {
        TableName: table,
        Item: { pk: userPk, sk: `BEST#${problem.id}`, problemId: problem.id, score: result.score, createdAt },
        ConditionExpression: 'attribute_not_exists(pk) OR #score < :score',
        ExpressionAttributeNames: { '#score': 'score' },
        ExpressionAttributeValues: { ':score': result.score },
      };
      // 提出と最高点がずれないよう、まとめて書く
      let puts: { Put: typeof submission | typeof best }[] = [{ Put: submission }, { Put: best }];
      for (let attempt = 1; ; attempt++) {
        try {
          await send(new TransactWriteCommand({ TransactItems: [...puts, notLeft(table, userPk)] }));
          break;
        } catch (e) {
          const codes = cancelCodes(e);
          if (codes[puts.length] === 'ConditionalCheckFailed') return json(409, { message: 'account is being deleted', code: ACCOUNT_LEAVING });
          if (puts.length > 1 && codes[0] === 'None' && codes[1] === 'ConditionalCheckFailed') {
            // 最高点を超えていない。最高点は下がらないので、この間に他の提出があっても提出だけ書けばよい
            puts = [{ Put: submission }];
            continue;
          }
          // 複数タブなどからの同時提出で競合したら、少し待ってやり直す（SDKはこのエラーを再試行しない）
          if (!codes.includes('TransactionConflict') || attempt >= MAX_WRITE_ATTEMPTS) throw e;
          await new Promise((r) => setTimeout(r, 50 * attempt + Math.random() * 50));
        }
      }
      return json(201, result);
    }

    if (event.routeKey === 'GET /best-scores') {
      // 1問1件の小さな項目なので、1回の Query（上限1MB）で全問題ぶん読める
      const res = await send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :sk)',
          ExpressionAttributeValues: { ':pk': userPk, ':sk': 'BEST#' },
        }),
      );
      return json(200, { items: (res.Items ?? []).map(({ problemId, score, createdAt }) => ({ problemId, score, createdAt })) });
    }

    if (event.routeKey === 'GET /submissions') {
      const qs = event.queryStringParameters ?? {};
      if (qs.problemId && !findProblem(qs.problemId)) return json(400, { message: 'unknown problemId' });
      const startKey = decodeToken(qs.nextToken, userPk);
      if (startKey === null) return json(400, { message: 'invalid nextToken' });
      const res = await send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :sk)',
          ExpressionAttributeValues: { ':pk': userPk, ':sk': qs.problemId ? `SUB#${qs.problemId}#` : 'SUB#' },
          ScanIndexForward: false,
          Limit: PAGE_SIZE,
          ExclusiveStartKey: startKey,
        }),
      );
      return json(200, {
        // 図は画面で使わない。返すと1回で最大1MBになり、呼び続けられたときの転送料が大きくなる
        items: (res.Items ?? []).map(({ problemId, score, createdAt }) => ({ problemId, score, createdAt })),
        nextToken: encodeToken(res.LastEvaluatedKey),
      });
    }

    return json(405, { message: 'method not allowed' });
  };
}

let ddb: DynamoDBDocumentClient | undefined;
export const handler = (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  // テーブルの1秒あたりの上限（dojo-stack.ts の TABLE_MAX）に一瞬だけ届いたときは、失敗にせず待ってやり直す（既定は3回まで）
  ddb ??= DynamoDBDocumentClient.from(new DynamoDBClient({ maxAttempts: 5 }));
  const client = ddb;
  return createHandler((cmd) => client.send(cmd as QueryCommand) as never, process.env.TABLE_NAME!)(event);
};

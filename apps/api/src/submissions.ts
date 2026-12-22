import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { findProblem, normalizeDiagram, scoreProblem } from '@dojo/shared';

/** 図は最大100ノードでも数十KB。DynamoDBの1項目上限(400KB)より十分小さく抑える */
export const MAX_BODY_BYTES = 64 * 1024;
const PAGE_SIZE = 50;
const MAX_WRITE_ATTEMPTS = 4;

type Send = (cmd: PutCommand | QueryCommand | TransactWriteCommand) => Promise<{ Items?: Record<string, unknown>[]; LastEvaluatedKey?: Record<string, unknown> }>;

const json = (statusCode: number, body: unknown): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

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

/** まとめ書きが取り消された理由（[提出, 最高点] の順）。それ以外のエラーは空 */
function cancelCodes(e: unknown): (string | undefined)[] {
  const err = e as { name?: unknown; CancellationReasons?: { Code?: string }[] };
  if (err?.name !== 'TransactionCanceledException' || !Array.isArray(err.CancellationReasons)) return [];
  return err.CancellationReasons.map((r) => r?.Code);
}

/**
 * POST /submissions  … 図を提出。入力を検証・正規化し、サーバー側で再採点して保存
 * GET  /submissions?problemId=xxx&nextToken=yyy … 自分の提出履歴（新しい順、50件ずつ）
 * GET  /best-scores … 自分の問題ごとの最高点（まとめて全件）
 * テーブル: pk=USER#<sub>
 *   提出   sk=SUB#<problemId>#<ISO時刻>
 *   最高点 sk=BEST#<problemId>（提出のたびに、超えたときだけ上書きする）
 */
export function createHandler(send: Send, table: string, now: () => Date = () => new Date()) {
  return async (event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyResultV2> => {
    const sub = event.requestContext.authorizer?.jwt?.claims?.sub;
    if (typeof sub !== 'string' || !sub) return json(401, { message: 'unauthorized' });
    const userPk = `USER#${sub}`;
    const method = event.requestContext.http.method;

    if (method === 'POST') {
      const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
      if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return json(413, { message: 'payload too large' });
      let body: unknown;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        return json(400, { message: 'invalid json' });
      }
      const { problemId, diagram } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
      const problem = findProblem(problemId);
      if (!problem) return json(400, { message: 'unknown problemId' });
      const normalized = normalizeDiagram(diagram);
      if (!normalized) return json(400, { message: 'invalid diagram' });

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
      for (let attempt = 1; ; attempt++) {
        try {
          // 提出と最高点がずれないよう、まとめて書く
          await send(new TransactWriteCommand({ TransactItems: [{ Put: submission }, { Put: best }] }));
          break;
        } catch (e) {
          const codes = cancelCodes(e);
          if (codes[0] === 'None' && codes[1] === 'ConditionalCheckFailed') {
            // 最高点を超えていない。最高点は下がらないので、この間に他の提出があっても提出だけ書けばよい
            await send(new PutCommand(submission));
            break;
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

    if (method === 'GET') {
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
        items: (res.Items ?? []).map(({ pk: _pk, sk: _sk, ...rest }) => rest),
        nextToken: encodeToken(res.LastEvaluatedKey),
      });
    }

    return json(405, { message: 'method not allowed' });
  };
}

let ddb: DynamoDBDocumentClient | undefined;
export const handler = (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  ddb ??= DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const client = ddb;
  return createHandler((cmd) => client.send(cmd as PutCommand) as never, process.env.TABLE_NAME!)(event);
};

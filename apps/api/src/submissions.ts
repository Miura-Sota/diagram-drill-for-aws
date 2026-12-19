import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { PROBLEM_MAP, scoreProblem, type Diagram } from '@dojo/shared';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE = process.env.TABLE_NAME!;
const MAX_NODES = 100;

const json = (statusCode: number, body: unknown): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

function isDiagram(d: unknown): d is Diagram {
  const x = d as Diagram;
  return Boolean(x && Array.isArray(x.nodes) && Array.isArray(x.edges) && x.nodes.length <= MAX_NODES && x.edges.length <= MAX_NODES * 4);
}

/**
 * POST /submissions  … 図を提出。採点はサーバー側でも共通ロジックで再計算して保存
 * GET  /submissions?problemId=xxx … 自分の提出履歴
 * テーブル: pk=USER#<sub>, sk=SUB#<problemId>#<ISO時刻>
 */
export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyResultV2> {
  const userId = event.requestContext.authorizer.jwt.claims.sub as string;
  const method = event.requestContext.http.method;

  if (method === 'POST') {
    let body: { problemId?: string; diagram?: unknown };
    try {
      body = JSON.parse(event.body ?? '{}');
    } catch {
      return json(400, { message: 'invalid json' });
    }
    const problem = body.problemId ? PROBLEM_MAP[body.problemId] : undefined;
    if (!problem) return json(400, { message: 'unknown problemId' });
    if (!isDiagram(body.diagram)) return json(400, { message: 'invalid diagram' });

    const result = scoreProblem(body.diagram, problem);
    const createdAt = new Date().toISOString();
    await ddb.send(
      new PutCommand({
        TableName: TABLE,
        Item: {
          pk: `USER#${userId}`,
          sk: `SUB#${problem.id}#${createdAt}`,
          problemId: problem.id,
          diagram: body.diagram,
          score: result.score,
          results: result.results,
          createdAt,
        },
      }),
    );
    return json(201, result);
  }

  if (method === 'GET') {
    const problemId = event.queryStringParameters?.problemId ?? '';
    const res = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :sk)',
        ExpressionAttributeValues: { ':pk': `USER#${userId}`, ':sk': problemId ? `SUB#${problemId}#` : 'SUB#' },
        ScanIndexForward: false,
        Limit: 50,
      }),
    );
    return json(200, { items: (res.Items ?? []).map(({ pk: _pk, ...rest }) => rest) });
  }

  return json(405, { message: 'method not allowed' });
}

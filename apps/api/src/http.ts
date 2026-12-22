import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { findProblem, normalizeDiagram, type Diagram, type Problem } from '@dojo/shared';

/** 図は最大100ノードでも数十KB。DynamoDBの1項目上限(400KB)より十分小さく抑える */
export const MAX_BODY_BYTES = 64 * 1024;

export const json = (statusCode: number, body: unknown): APIGatewayProxyResultV2 => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** ログイン中のユーザーのパーティションキー。認可情報が無ければ null */
export function userPartition(event: APIGatewayProxyEventV2WithJWTAuthorizer): string | null {
  const sub = event.requestContext.authorizer?.jwt?.claims?.sub;
  return typeof sub === 'string' && sub ? `USER#${sub}` : null;
}

/** 本文の { problemId, diagram } を検証・正規化する。だめなら返すべきエラー応答を error に入れる */
export function readDiagramRequest(
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
): { problem: Problem; diagram: Diagram } | { error: APIGatewayProxyResultV2 } {
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return { error: json(413, { message: 'payload too large' }) };
  let body: unknown;
  try {
    body = JSON.parse(raw || '{}');
  } catch {
    return { error: json(400, { message: 'invalid json' }) };
  }
  const { problemId, diagram: input } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const problem = findProblem(problemId);
  if (!problem) return { error: json(400, { message: 'unknown problemId' }) };
  const diagram = normalizeDiagram(input);
  if (!diagram) return { error: json(400, { message: 'invalid diagram' }) };
  return { problem, diagram };
}

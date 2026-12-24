import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { findProblem, normalizeDiagram, REASON_MAX, type Diagram, type Problem, type ReasonQuestion } from '@dojo/shared';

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

type Refused = { error: APIGatewayProxyResultV2 };
type Body = Record<string, unknown>;

/** 本文のJSONを読む。だめなら返すべきエラー応答を error に入れる（下の関数も同じ） */
export function readBody(event: Pick<APIGatewayProxyEventV2WithJWTAuthorizer, 'body' | 'isBase64Encoded'>): { body: Body } | Refused {
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) return { error: json(413, { message: 'payload too large' }) };
  let body: unknown;
  try {
    body = JSON.parse(raw || '{}');
  } catch {
    return { error: json(400, { message: 'invalid json' }) };
  }
  return { body: (typeof body === 'object' && body !== null ? body : {}) as Body };
}

/** { problemId, diagram } を検証・正規化する */
export function parseDiagramBody({ problemId, diagram: input }: Body): { problem: Problem; diagram: Diagram } | Refused {
  const problem = findProblem(problemId);
  if (!problem) return { error: json(400, { message: 'unknown problemId' }) };
  const diagram = normalizeDiagram(input);
  if (!diagram) return { error: json(400, { message: 'invalid diagram' }) };
  return { problem, diagram };
}

/** { problemId, questionId, answer } を検証する。長すぎる答えは、黙って切らずに断る */
export function parseReasonBody({ problemId, questionId, answer: input }: Body): { problem: Problem; question: ReasonQuestion; answer: string } | Refused {
  const problem = findProblem(problemId);
  if (!problem) return { error: json(400, { message: 'unknown problemId' }) };
  const question = problem.reasons.find((q) => q.id === questionId);
  if (!question) return { error: json(400, { message: 'unknown questionId' }) };
  const answer = typeof input === 'string' ? input.trim() : '';
  if (!answer || answer.length > REASON_MAX) return { error: json(400, { message: 'invalid answer' }) };
  return { problem, question, answer };
}

export function readDiagramRequest(event: APIGatewayProxyEventV2WithJWTAuthorizer) {
  const req = readBody(event);
  return 'error' in req ? req : parseDiagramBody(req.body);
}

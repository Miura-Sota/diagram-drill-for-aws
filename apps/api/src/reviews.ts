import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, type GetCommand } from '@aws-sdk/lib-dynamodb';
import { parseReview, type ReviewErrorCode } from '@dojo/shared';
import { json, readDiagramRequest, userPartition } from './http';
import { buildReviewPrompt, removeNodeNumbers } from './reviewPrompt';
import { createProvider, type ReviewProvider } from './reviewProvider';
import { createQuota, type QuotaSend } from './reviewQuota';

/** API Gateway（HTTP API）は30秒、Lambda は29秒で打ち切るので、その前に諦めて回数を戻す */
export const REVIEW_TIMEOUT_MS = 26_000;

class ReviewTimeout extends Error {}

const refuse = (status: number, code: ReviewErrorCode) => json(status, { message: code, code });

/** 提供元が signal を無視しても、時間が来たら必ず失敗にする */
async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ReviewTimeout('review timed out'));
      ctl.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(ctl.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST /reviews … 図を提出してAIの講評を受け取る（1回分を消費。失敗したら戻す）
 * GET  /reviews … 今日の利用回数
 */
export function createHandler(deps: {
  send: QuotaSend;
  table: string;
  provider: ReviewProvider;
  /** 1日の上限回数。user は1人あたり、total はアプリ全体（費用の天井） */
  limits: { user: number; total: number };
  now?: () => Date;
  timeoutMs?: number;
}) {
  const { send, table, provider, limits, now = () => new Date(), timeoutMs = REVIEW_TIMEOUT_MS } = deps;
  const quota = createQuota(send, table, limits);

  return async (event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyResultV2> => {
    const userPk = userPartition(event);
    if (!userPk) return json(401, { message: 'unauthorized' });

    if (event.routeKey === 'GET /reviews') return json(200, { usage: await quota.usage(userPk, now()) });

    if (event.routeKey === 'POST /reviews') {
      const req = readDiagramRequest(event);
      if ('error' in req) return req.error;
      // 空の図で回数と費用を使わない
      if (req.diagram.nodes.length === 0) return json(400, { message: 'empty diagram' });

      const slot = await quota.consume(userPk, now());
      if (!slot.ok) return refuse(429, slot.code);

      try {
        const prompt = buildReviewPrompt(req.problem, req.diagram);
        const review = parseReview(await withTimeout(timeoutMs, (signal) => provider.review(prompt, signal)));
        if (!review) throw new Error('unexpected review format');
        return json(200, { review: removeNodeNumbers(review), usage: slot.usage });
      } catch (e) {
        console.error('review failed', e);
        // 回数を戻せなかったら「減っていない」とは伝えない（code を付けない）
        const [status, code] = e instanceof ReviewTimeout ? ([504, 'review_timeout'] as const) : ([502, 'review_failed'] as const);
        return (await slot.refund()) ? refuse(status, code) : json(status, { message: 'review failed' });
      }
    }

    return json(405, { message: 'method not allowed' });
  };
}

/** 上限は費用を守るものなので、設定が無い・壊れているときは動かさない */
export function parseLimit(v: string | undefined): number {
  const n = Number(v);
  if (!v || !Number.isInteger(n) || n < 1) throw new Error(`invalid review limit: ${v}`);
  return n;
}

let cached: ReturnType<typeof createHandler> | undefined;
export const handler = (event: APIGatewayProxyEventV2WithJWTAuthorizer) => {
  if (!cached) {
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));
    cached = createHandler({
      send: (cmd) => client.send(cmd as GetCommand),
      table: process.env.TABLE_NAME!,
      provider: createProvider(process.env.AI_REVIEW_PROVIDER, process.env.AI_REVIEW_MODEL_ID),
      limits: { user: parseLimit(process.env.REVIEW_USER_LIMIT), total: parseLimit(process.env.REVIEW_TOTAL_LIMIT) },
    });
  }
  return cached(event);
};

import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, type GetCommand } from '@aws-sdk/lib-dynamodb';
import { parseReasonReview, parseReview, type ReasonReview, type Review, type ReviewErrorCode } from '@dojo/shared';
import { json, parseDiagramBody, parseReasonBody, readBody, userPartition } from './http';
import { buildReasonPrompt, buildReviewPrompt, removeNodeNumbers, type ReviewPrompt } from './reviewPrompt';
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

interface ReviewJob {
  prompt: ReviewPrompt;
  /** AIの出力を検証して整える。使えなければ null */
  parse: (output: unknown) => Review | ReasonReview | null;
}

/** 何を講評するかを決める。questionId があれば「なぜ？」の答え、無ければ図 */
function readJob(event: APIGatewayProxyEventV2WithJWTAuthorizer): ReviewJob | { error: APIGatewayProxyResultV2 } {
  const read = readBody(event);
  if ('error' in read) return read;
  if (read.body.questionId !== undefined) {
    const req = parseReasonBody(read.body);
    if ('error' in req) return req;
    return { prompt: buildReasonPrompt(req.problem, req.question, req.answer), parse: parseReasonReview };
  }
  const req = parseDiagramBody(read.body);
  if ('error' in req) return req;
  // 空の図で回数と費用を使わない
  if (req.diagram.nodes.length === 0) return { error: json(400, { message: 'empty diagram' }) };
  return {
    prompt: buildReviewPrompt(req.problem, req.diagram),
    parse: (output) => {
      const review = parseReview(output);
      return review && removeNodeNumbers(review);
    },
  };
}

/**
 * POST /reviews … 図か「なぜ？」の答えを送り、AIの講評を受け取る（どちらも同じ枠から1回分を消費。失敗したら戻す）。
 *                 送られた図と答えは、保存もログへの記録もしない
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
    // 回数はメールアドレスでも数える。IDトークンには必ず入っている（アクセストークンには無いので、ここで断る）
    const email = event.requestContext.authorizer.jwt.claims.email;
    if (!userPk || typeof email !== 'string' || !email) return json(401, { message: 'unauthorized' });
    const who = { userPk, email };

    if (event.routeKey === 'GET /reviews') return json(200, { usage: await quota.usage(who, now()) });

    if (event.routeKey === 'POST /reviews') {
      const job = readJob(event);
      if ('error' in job) return job.error;

      const slot = await quota.consume(who, now());
      if (!slot.ok) return refuse(429, slot.code);

      try {
        const review = job.parse(await withTimeout(timeoutMs, (signal) => provider.review(job.prompt, signal)));
        if (!review) throw new Error('unexpected review format');
        return json(200, { review, usage: slot.usage });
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

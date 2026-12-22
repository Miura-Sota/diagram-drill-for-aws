import { parseReview, parseReviewUsage, type Diagram, type Review, type ReviewUsage, type ScoreResult } from '@dojo/shared';

export interface Submission {
  problemId: string;
  score: number;
  createdAt: string;
}

export interface Api {
  submit(problemId: string, diagram: Diagram): Promise<ScoreResult>;
  /** 問題ごとの最高点（1問1件） */
  bestScores(): Promise<Submission[]>;
  history(opts?: { problemId?: string; nextToken?: string }): Promise<{ items: Submission[]; nextToken?: string }>;
  /** AIの講評を受け取る（1日の回数を1回使う） */
  review(problemId: string, diagram: Diagram): Promise<{ review: Review; usage: ReviewUsage }>;
  reviewUsage(): Promise<ReviewUsage>;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** サーバーが付けた理由（ReviewErrorCode など）。無いこともある */
    public code?: string,
  ) {
    super(message);
  }
}

const isSubmission = (v: unknown): v is Submission => {
  const s = v as Submission;
  return (
    typeof s?.problemId === 'string' &&
    typeof s.score === 'number' &&
    Number.isFinite(s.score) &&
    typeof s.createdAt === 'string' &&
    !Number.isNaN(Date.parse(s.createdAt))
  );
};

/** API Gateway（Cognito の IDトークンで認可）を呼ぶ */
export function createApi(apiUrl: string, getToken: () => Promise<string | null>, fetchImpl: typeof fetch = fetch): Api {
  const call = async (path: string, init: RequestInit = {}) => {
    const token = await getToken();
    if (!token) throw new ApiError(401, 'not signed in');
    const res = await fetchImpl(`${apiUrl}${path}`, {
      ...init,
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
      throw new ApiError(res.status, `request failed: ${res.status}`, typeof body?.code === 'string' ? body.code : undefined);
    }
    return res.json() as Promise<unknown>;
  };

  return {
    async submit(problemId, diagram) {
      const r = (await call('/submissions', { method: 'POST', body: JSON.stringify({ problemId, diagram }) })) as ScoreResult;
      if (typeof r?.score !== 'number' || !Array.isArray(r.results)) throw new ApiError(502, 'unexpected response');
      return r;
    },
    async bestScores() {
      const r = (await call('/best-scores')) as { items?: unknown };
      return Array.isArray(r?.items) ? r.items.filter(isSubmission) : [];
    },
    async history({ problemId, nextToken } = {}) {
      const qs = new URLSearchParams();
      if (problemId) qs.set('problemId', problemId);
      if (nextToken) qs.set('nextToken', nextToken);
      const q = qs.toString();
      const r = (await call(`/submissions${q ? `?${q}` : ''}`)) as { items?: unknown; nextToken?: unknown };
      const items = Array.isArray(r?.items) ? r.items.filter(isSubmission) : [];
      return { items, nextToken: typeof r?.nextToken === 'string' ? r.nextToken : undefined };
    },
    async review(problemId, diagram) {
      const r = (await call('/reviews', { method: 'POST', body: JSON.stringify({ problemId, diagram }) })) as { review?: unknown; usage?: unknown };
      const review = parseReview(r?.review);
      const usage = parseReviewUsage(r?.usage);
      if (!review || !usage) throw new ApiError(502, 'unexpected response');
      return { review, usage };
    },
    async reviewUsage() {
      const usage = parseReviewUsage(((await call('/reviews')) as { usage?: unknown })?.usage);
      if (!usage) throw new ApiError(502, 'unexpected response');
      return usage;
    },
  };
}

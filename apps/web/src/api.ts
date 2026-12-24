import { parseCustomProblem, parseReasonReview, parseReview, parseReviewUsage, type CustomProblem, type Diagram, type ReasonReview, type Review, type ReviewUsage, type ScoreResult } from '@dojo/shared';

export interface Submission {
  problemId: string;
  score: number;
  createdAt: string;
}

/** 講評と、使ったあとの回数 */
export interface Reviewed<T> {
  review: T;
  usage: ReviewUsage;
}

export interface Api {
  submit(problemId: string, diagram: Diagram): Promise<ScoreResult>;
  /** 問題ごとの最高点（1問1件） */
  bestScores(): Promise<Submission[]>;
  history(opts?: { problemId?: string; nextToken?: string }): Promise<{ items: Submission[]; nextToken?: string }>;
  /** 図の講評をAIから受け取る（1日の回数を1回使う） */
  review(problemId: string, diagram: Diagram): Promise<Reviewed<Review>>;
  /** 「なぜ？」の答えの講評をAIから受け取る（図の講評と同じ回数を1回使う） */
  reviewReason(problemId: string, questionId: string, answer: string): Promise<Reviewed<ReasonReview>>;
  reviewUsage(): Promise<ReviewUsage>;
  /** アカウントに保存した自分のお題（新しい順） */
  customProblems(): Promise<CustomProblem[]>;
  /** 同じ id があれば置き換える。上限を超えるときは code が custom_limit の ApiError */
  saveCustomProblem(problem: CustomProblem): Promise<void>;
  /** 無ければ何もしない */
  deleteCustomProblem(id: string): Promise<void>;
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

/** 断られたときの返事を ApiError にする */
async function apiError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
  return new ApiError(res.status, `request failed: ${res.status}`, typeof body?.code === 'string' ? body.code : undefined);
}

/**
 * 新規登録を申し込む（ログイン不要）。登録コードがメールで届く。
 * 登録済みのメールアドレスでも同じように成功する（登録の有無を、ほかの人に知られないため）
 */
export async function requestSignUp(apiUrl: string, email: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  const res = await fetchImpl(`${apiUrl}/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) }).catch(() => {
    throw Object.assign(new Error('network error'), { name: 'NetworkError' });
  });
  if (!res.ok) throw await apiError(res);
}

/** API Gateway（Cognito の IDトークンで認可）を呼ぶ */
export function createApi(apiUrl: string, getToken: () => Promise<string | null>, fetchImpl: typeof fetch = fetch): Api {
  const call = async (path: string, init: RequestInit = {}) => {
    const token = await getToken();
    if (!token) throw new ApiError(401, 'not signed in');
    const res = await fetchImpl(`${apiUrl}${path}`, {
      ...init,
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw await apiError(res);
    return res.json() as Promise<unknown>;
  };

  const requestReview = async <T>(body: object, parse: (v: unknown) => T | null): Promise<Reviewed<T>> => {
    const r = (await call('/reviews', { method: 'POST', body: JSON.stringify(body) })) as { review?: unknown; usage?: unknown };
    const review = parse(r?.review);
    const usage = parseReviewUsage(r?.usage);
    if (!review || !usage) throw new ApiError(502, 'unexpected response');
    return { review, usage };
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
    review: (problemId, diagram) => requestReview({ problemId, diagram }, parseReview),
    reviewReason: (problemId, questionId, answer) => requestReview({ problemId, questionId, answer }, parseReasonReview),
    async reviewUsage() {
      const usage = parseReviewUsage(((await call('/reviews')) as { usage?: unknown })?.usage);
      if (!usage) throw new ApiError(502, 'unexpected response');
      return usage;
    },
    async customProblems() {
      const r = (await call('/custom-problems')) as { items?: unknown };
      // 読めなかったのを「1問もない」と取り違えると、お題を二重に送ってしまう
      if (!Array.isArray(r?.items)) throw new ApiError(502, 'unexpected response');
      return r.items.map(parseCustomProblem).filter((p) => p !== null);
    },
    async saveCustomProblem(problem) {
      await call(`/custom-problems/${problem.id}`, { method: 'PUT', body: JSON.stringify(problem) });
    },
    async deleteCustomProblem(id) {
      await call(`/custom-problems/${id}`, { method: 'DELETE' });
    },
  };
}

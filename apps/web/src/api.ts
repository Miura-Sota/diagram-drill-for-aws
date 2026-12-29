import { parseCustomProblem, parseDraftVersion, parseReasonReview, parseReview, parseReviewUsage, type CustomProblem, type Diagram, type DraftVersion, type ReasonReview, type Review, type ReviewUsage, type ScoreResult } from '@dojo/shared';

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
  /** アカウントに保存した描きかけの図。無ければ null。owner と違う人に入れ替わっていたら失敗する（保存も同じ） */
  draft(problemId: string, owner: string): Promise<DraftVersion | null>;
  /** base は、もとにした版（初めてなら null）。ほかの端末が先に保存していたら code が draft_conflict の ApiError */
  saveDraft(problemId: string, draft: DraftVersion, base: string | null, owner: string): Promise<void>;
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

/** 流量の上限や一時的な失敗で断られたとき、続けてやり直す回数と間隔 */
const LEAVE_RETRIES = 3;
const LEAVE_RETRY_MS = 2000;

/**
 * 退会する。データが多いと1回では終わらないので、終わるまで繰り返す。
 * トークンは最初に受け取ったものを使い続ける（途中で別のタブの人が入れ替わっても、その人を消さない）
 */
export async function requestLeave(
  apiUrl: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
  wait: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  for (let failed = 0; ; ) {
    try {
      const res = await fetchImpl(`${apiUrl}/account`, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw await apiError(res);
      const { done } = ((await res.json()) ?? {}) as { done?: unknown };
      if (done === true) return;
      if (done !== false) throw new ApiError(502, 'unexpected response');
      failed = 0;
    } catch (e) {
      const passing = !(e instanceof ApiError) || e.status === 429 || e.status >= 500;
      if (!passing || ++failed > LEAVE_RETRIES) throw e;
      await wait(LEAVE_RETRY_MS);
    }
  }
}

/** API Gateway（Cognito の IDトークンで認可）を呼ぶ。getToken は、owner を渡されたら、その人のものだけを返す */
export function createApi(apiUrl: string, getToken: (owner?: string) => Promise<string | null>, fetchImpl: typeof fetch = fetch): Api {
  const call = async (path: string, init: RequestInit = {}, owner?: string) => {
    const token = await getToken(owner);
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
    async draft(problemId, owner) {
      const r = (await call(`/drafts/${problemId}`, {}, owner)) as { draft?: unknown };
      if (r?.draft === null) return null;
      // 読めなかったのを「まだ無い」と取り違えると、ほかの端末の図に上書きしようとしてしまう
      const draft = parseDraftVersion(r?.draft);
      if (!draft) throw new ApiError(502, 'unexpected response');
      return draft;
    },
    async saveDraft(problemId, draft, base, owner) {
      // keepalive: 画面を閉じるときに送り始めたものも、最後まで送る
      await call(`/drafts/${problemId}`, { method: 'PUT', body: JSON.stringify({ ...draft, base }), keepalive: true }, owner);
    },
  };
}

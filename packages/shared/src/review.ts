/** AIレビュー（講評）の結果。採点（scoring.ts）とは別物で、点数には影響しない */
export interface Review {
  summary: string;
  good: string[];
  improve: ReviewAdvice[];
}

export interface ReviewAdvice {
  point: string;
  reason: string;
}

/** 1日の利用回数。日本時間の0時に戻る */
export interface ReviewUsage {
  used: number;
  limit: number;
  resetAt: string;
}

/** 断る理由。画面の文言はこれで出し分ける */
export type ReviewErrorCode =
  /** その人の1日分を使い切った */
  | 'daily_limit'
  /** アプリ全体の1日分を使い切った（費用の上限） */
  | 'total_limit'
  /** AIの返事が時間内に来なかった（回数は戻してある） */
  | 'review_timeout'
  /** AIから講評を受け取れなかった（回数は戻してある） */
  | 'review_failed';

/** improve は未達成の項目を全部含むので、チェック項目の数（最大9）より多めに取る */
const MAX = { good: 5, improve: 12, summary: 600, text: 400 } as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** AIの出力を検証して整える。AIは形を守らないことがあるので、API・画面の両方で必ず通す。使えなければ null */
export function parseReview(input: unknown): Review | null {
  if (!isObj(input)) return null;
  const summary = text(input.summary, MAX.summary);
  if (!summary) return null;
  const good = list(input.good).map((g) => text(g, MAX.text)).filter(Boolean).slice(0, MAX.good);
  const improve = list(input.improve)
    .map((i) => (isObj(i) ? { point: text(i.point, MAX.text), reason: text(i.reason, MAX.text) } : { point: '', reason: '' }))
    .filter((i) => i.point)
    .slice(0, MAX.improve);
  return { summary, good, improve };
}

export function parseReviewUsage(input: unknown): ReviewUsage | null {
  if (!isObj(input)) return null;
  const { used, limit, resetAt } = input;
  if (!Number.isInteger(used) || !Number.isInteger(limit) || (used as number) < 0 || (limit as number) < 0) return null;
  if (typeof resetAt !== 'string' || Number.isNaN(Date.parse(resetAt))) return null;
  return { used: used as number, limit: limit as number, resetAt };
}

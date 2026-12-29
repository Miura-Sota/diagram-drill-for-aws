import { normalizeDiagram } from './normalize';
import type { Diagram } from './types';

/** アカウントに保存する描きかけの図1件の大きさの上限（JSON にした図のバイト数）。模範解答の図は1〜3KB */
export const DRAFT_MAX_BYTES = 16 * 1024;
/** 履歴（past）に残す版の数。同じお題を描いた端末の数だけあれば足りる */
export const DRAFT_PAST_MAX = 10;

/** ほかの端末が先に保存していた（PUT /drafts） */
export const DRAFT_CONFLICT = 'draft_conflict';
/** 自分のお題がアカウントに無い（消したか、まだ移していない） */
export const NO_PROBLEM = 'no_problem';

export interface Draft {
  diagram: Diagram;
  /** 採点が済んだままの図か。開くときは白紙から始め、「前回の図」として出す */
  graded: boolean;
}

/** アカウントに保存する図。版の番号は保存する端末が付ける（返事が届かなくても、自分が保存した版だと分かるように） */
export interface DraftVersion extends Draft {
  /** 版の番号。「端末ごとの印-乱数」 */
  rev: string;
  /** この版のもとになった版。端末ごとに最後の1つだけ、新しい順 */
  past: string[];
}

const REV = /^[a-z0-9]{1,16}-[a-z0-9]{1,16}$/;
export const isDraftRev = (v: unknown): v is string => typeof v === 'string' && REV.test(v);

/** 外から来た図（APIの入力と返事）を検証して整える。形が違えば null */
export function parseDraftVersion(input: unknown): DraftVersion | null {
  if (typeof input !== 'object' || input === null) return null;
  const { diagram: raw, graded, rev, past } = input as Record<string, unknown>;
  const diagram = normalizeDiagram(raw);
  if (!diagram || typeof graded !== 'boolean' || !isDraftRev(rev)) return null;
  if (!Array.isArray(past) || past.length > DRAFT_PAST_MAX || !past.every(isDraftRev)) return null;
  return { diagram, graded, rev, past };
}

export const draftBytes = (d: Diagram) => new TextEncoder().encode(JSON.stringify(d)).length;

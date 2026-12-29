/** お題ごとに数えるもの。開いた・採点した・満点になった */
export const COUNT_KINDS = ['opened', 'graded', 'perfect'] as const;
export type CountKind = (typeof COUNT_KINDS)[number];

export const isCountKind = (v: unknown): v is CountKind => COUNT_KINDS.some((k) => k === v);

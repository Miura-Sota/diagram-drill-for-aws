import { FIELDS, PROBLEMS, type FieldId, type Problem } from '@dojo/shared';

/** 選べる難易度と分野。お題のないものは出さない */
export const LEVELS = ([1, 2, 3] as const).filter((level) => PROBLEMS.some((p) => p.difficulty === level));
export const SHOWN_FIELDS = FIELDS.filter((f) => PROBLEMS.some((p) => p.field === f.id));

/** 一覧を絞る条件。null は「すべて」 */
export interface Filter {
  level: Problem['difficulty'] | null;
  field: FieldId | null;
  /** まだ解いていない（一覧に点数が出ない）ものだけ */
  unsolved: boolean;
}

/** URLの「?」から後ろを読む。選べない値は、条件が無いものとして扱う */
export function parseFilter(search: string): Filter {
  const q = new URLSearchParams(search);
  return {
    level: LEVELS.find((level) => String(level) === q.get('level')) ?? null,
    field: SHOWN_FIELDS.find((f) => f.id === q.get('field'))?.id ?? null,
    unsolved: q.get('unsolved') === '1',
  };
}

/** 条件をURLの形にする。条件が無ければ空 */
export function searchOf({ level, field, unsolved }: Filter): string {
  const q = new URLSearchParams();
  if (level) q.set('level', String(level));
  if (field) q.set('field', field);
  if (unsolved) q.set('unsolved', '1');
  const text = q.toString();
  return text && `?${text}`;
}

/** 条件をすべて満たすお題 */
export const filterProblems = (problems: Problem[], { level, field, unsolved }: Filter, solved: (id: string) => boolean): Problem[] =>
  problems.filter((p) => (!level || p.difficulty === level) && (!field || p.field === field) && !(unsolved && solved(p.id)));

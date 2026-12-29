import { PROBLEMS } from '@dojo/shared';
import { LEVELS, parseFilter, searchOf, SHOWN_FIELDS, type Filter } from '../filter';

/** お題の一覧を絞る欄。count は絞った結果の数（点数を待っていて、まだ分からなければ null） */
export function Filters({ filter, onChange, count, scoresFailed }: { filter: Filter; onChange: (f: Filter) => void; count: number | null; scoresFailed: boolean }) {
  const active = searchOf(filter) !== '';
  return (
    <div className="filters" role="group" aria-label="お題を絞る">
      <label>
        難易度
        <select value={filter.level ?? ''} onChange={(e) => onChange({ ...filter, level: LEVELS.find((l) => String(l) === e.target.value) ?? null })}>
          <option value="">すべて</option>
          {LEVELS.map((level) => <option key={level} value={level}>難易度{level}</option>)}
        </select>
      </label>
      <label>
        分野
        <select value={filter.field ?? ''} onChange={(e) => onChange({ ...filter, field: SHOWN_FIELDS.find((f) => f.id === e.target.value)?.id ?? null })}>
          <option value="">すべて</option>
          {SHOWN_FIELDS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      </label>
      <label className="option">
        <input type="checkbox" checked={filter.unsolved} onChange={(e) => onChange({ ...filter, unsolved: e.target.checked })} />
        まだ解いていないものだけ
      </label>
      <div className="filter-result">
        <p role="status">
          {count === null ? '点数を読み込んでいます' : !active ? `${count}問` : count === 0 ? '条件に合うお題はありません' : `${PROBLEMS.length}問のうち${count}問`}
          {scoresFailed && '（点数を読み込めなかったので、解いたお題も出しています）'}
        </p>
        {active && <button type="button" className="link" onClick={() => onChange(parseFilter(''))}>条件を外す</button>}
      </div>
    </div>
  );
}

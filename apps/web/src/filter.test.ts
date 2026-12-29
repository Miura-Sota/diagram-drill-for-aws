import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIELDS, PROBLEMS } from '@dojo/shared';
import { Filters } from './components/Filters';
import { filterProblems, LEVELS, parseFilter, searchOf, SHOWN_FIELDS, type Filter } from './filter';
import { navigate, replaceSearch } from './router';

const NONE: Filter = { level: null, field: null, unsolved: false };

describe('一覧の絞り込み', () => {
  it('条件は、URLにして読み直しても変わらない', () => {
    for (const level of [null, ...LEVELS]) for (const field of [null, ...SHOWN_FIELDS.map((f) => f.id)]) for (const unsolved of [false, true]) {
      const filter = { level, field, unsolved };
      expect(parseFilter(searchOf(filter))).toEqual(filter);
    }
    expect(searchOf(NONE)).toBe('');
    expect(searchOf({ level: 2, field: 'web', unsolved: true })).toBe('?level=2&field=web&unsolved=1');
  });

  it('選べない値や壊れたURLは、条件が無いものとして扱う', () => {
    const empty = FIELDS.filter((f) => !SHOWN_FIELDS.includes(f)).map((f) => `?field=${f.id}`);
    for (const search of ['', '?', '?level=9&field=constructor&unsolved=true', '?level=1.0', '?field=%E0%A4%A', '?utm_source=x', ...empty]) expect(parseFilter(search)).toEqual(NONE);
  });

  it('3つの条件を組み合わせると、すべてを満たすお題だけが残る', () => {
    const solved = new Set(['ec-three-tier']);
    const ids = (f: Partial<Filter>) => filterProblems(PROBLEMS, { ...NONE, ...f }, (id) => solved.has(id)).map((p) => p.id);
    expect(ids({})).toHaveLength(PROBLEMS.length);
    expect(ids({ level: 2, field: 'web' })).toContain('ec-three-tier');
    const all = ids({ level: 2, field: 'web', unsolved: true });
    expect(all).toEqual(PROBLEMS.filter((p) => p.difficulty === 2 && p.field === 'web' && p.id !== 'ec-three-tier').map((p) => p.id));
    expect(all.length).toBeGreaterThan(0);
  });

  it('結果の数を出し、点数を待つ間・0問・読み込みの失敗を伝える', () => {
    const html = (filter: Filter, count: number | null, scoresFailed = false) => renderToStaticMarkup(createElement(Filters, { filter, count, scoresFailed, onChange: () => {} }));
    expect(html(NONE, 19)).not.toContain('条件を外す');
    expect(html({ ...NONE, level: 1 }, 5)).toContain(`${PROBLEMS.length}問のうち5問`);
    expect(html({ ...NONE, level: 1 }, 5)).toContain('条件を外す');
    expect(html({ ...NONE, unsolved: true }, null)).toContain('点数を読み込んでいます');
    expect(html({ ...NONE, unsolved: true }, 0)).toContain('条件に合うお題はありません');
    expect(html({ ...NONE, unsolved: true }, 19, true)).toContain('点数を読み込めなかった');
  });
});

describe('絞った一覧と、ほかの画面の行き来', () => {
  afterEach(() => vi.unstubAllGlobals());
  const open = (start: string, state: unknown = null) => {
    const location = new URL(start, 'https://example.com');
    const history = {
      state,
      pushes: 0,
      pushState(s: unknown, _: string, to: string) { this.pushes++; this.replaceState(s, _, to); },
      replaceState(s: unknown, _: string, to: string) { this.state = s; location.href = new URL(to, location.href).href; },
    };
    vi.stubGlobal('location', location);
    vi.stubGlobal('history', history);
    return { history, at: () => location.pathname + location.search };
  };

  it('ほかの画面をいくつ通っても、一覧へのリンクで絞り込みが戻る', () => {
    const { at } = open('/?level=2');
    navigate('/p/static-site');
    expect(at()).toBe('/p/static-site');
    navigate('/about');
    navigate('/');
    expect(at()).toBe('/?level=2');
  });
  it('一覧の中で題名を押すと、絞り込みを外す', () => {
    const { at } = open('/?level=2');
    navigate('/');
    expect(at()).toBe('/');
  });
  it('履歴に付いた値が壊れていても、一覧へ戻れる', () => {
    for (const state of [null, 'x', { list: 1 }, { list: '/evil.example' }]) {
      const { at } = open('/p/static-site', state);
      navigate('/');
      expect(at()).toBe('/');
    }
  });
  it('条件を変えても、「戻る」の回数は増えない', () => {
    const { history, at } = open('/');
    replaceSearch('?level=1');
    replaceSearch('?level=1&unsolved=1');
    expect([at(), history.pushes]).toEqual(['/?level=1&unsolved=1', 0]);
  });
});

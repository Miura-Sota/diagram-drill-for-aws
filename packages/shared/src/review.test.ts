import { describe, expect, it } from 'vitest';
import { PROBLEMS } from './problems';
import { parseReasonReview, parseReview, parseReviewUsage } from './review';

describe('parseReview', () => {
  it('正しい形はそのまま通す', () => {
    const r = { summary: '全体', good: ['良い'], improve: [{ point: '直す', reason: '理由' }] };
    expect(parseReview(r)).toEqual(r);
  });

  it.each([
    ['null', null],
    ['文字列', '講評'],
    ['配列', []],
    ['summaryが無い', { good: ['a'] }],
    ['summaryが空白だけ', { summary: '  ' }],
    ['summaryが文字列でない', { summary: { a: 1 } }],
  ])('%s は null', (_, input) => expect(parseReview(input)).toBeNull());

  it('欠けた項目や形の合わない要素は落とす', () => {
    expect(parseReview({ summary: 's', good: 'x', improve: ['a', null, { reason: 'だけ' }, { point: 'p' }] })).toEqual({
      summary: 's',
      good: [],
      improve: [{ point: 'p', reason: '' }],
    });
  });

  it('すべてのチェック項目が未達成でも、直す点を切り捨てない', () => {
    for (const p of PROBLEMS) {
      // 未達成の全項目＋採点に出ない点2個
      const improve = Array.from({ length: p.checks.length + 2 }, (_, i) => ({ point: `p${i}`, reason: 'r' }));
      expect(parseReview({ summary: 's', good: [], improve })!.improve).toEqual(improve);
    }
  });

  it('長すぎる文章と多すぎる項目は切る', () => {
    const r = parseReview({ summary: 'あ'.repeat(5000), good: Array(50).fill('い'.repeat(5000)), improve: Array(50).fill({ point: 'p', reason: 'r' }) })!;
    expect(r.summary).toHaveLength(600);
    expect(r.good).toHaveLength(5);
    expect(r.good[0]).toHaveLength(400);
    expect(r.improve).toHaveLength(12);
  });
});

describe('parseReasonReview', () => {
  const ok = { summary: '全体', good: ['良い'], missing: ['足りない'], tip: '直し方', example: '例' };
  it('正しい形はそのまま通し、欠けた項目は空にする', () => {
    expect(parseReasonReview(ok)).toEqual(ok);
    expect(parseReasonReview({ summary: 's', good: 'x', missing: [1, ' ', 'm'], tip: {} })).toEqual({ summary: 's', good: [], missing: ['m'], tip: '', example: '' });
  });
  it.each([null, '講評', [], { good: ['a'] }, { summary: ' ' }])('使えないものは null: %j', (v) => expect(parseReasonReview(v)).toBeNull());
  it('長すぎる文章と多すぎる項目は切る', () => {
    const long = 'あ'.repeat(5000);
    const r = parseReasonReview({ summary: long, good: Array(9).fill(long), missing: Array(9).fill('m'), tip: long, example: long })!;
    expect([r.summary.length, r.good.length, r.good[0].length, r.missing.length, r.tip.length, r.example.length]).toEqual([600, 3, 400, 3, 400, 400]);
  });
});

describe('parseReviewUsage', () => {
  const ok = { used: 1, limit: 5, resetAt: '2026-12-22T15:00:00.000Z' };
  it('正しい形を通す', () => expect(parseReviewUsage(ok)).toEqual(ok));
  it.each([null, { ...ok, used: '1' }, { ...ok, used: -1 }, { ...ok, limit: NaN }, { ...ok, resetAt: 'x' }])('壊れた値は null: %j', (v) =>
    expect(parseReviewUsage(v)).toBeNull(),
  );
});

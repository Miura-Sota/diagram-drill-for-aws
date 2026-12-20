import { describe, expect, it } from 'vitest';
import { PROBLEMS, PROBLEM_MAP } from './problems';
import { scoreProblem } from './scoring';
import { SERVICE_MAP } from './services';
import type { Diagram } from './types';

const node = (id: string, serviceId: string, options: string[] = []) => ({
  id, serviceId, x: 0, y: 0, w: 120, h: 64, options: Object.fromEntries(options.map((o) => [o, true])),
});
const edge = (from: string, to: string) => ({ id: `${from}-${to}`, from, to });

describe('問題データ', () => {
  it.each(PROBLEMS.map((p) => [p.id, p] as const))('%s: 模範解答は満点', (_, p) => {
    const r = scoreProblem(p.modelAnswer, p);
    expect(r.results.filter((x) => !x.passed)).toEqual([]);
    expect(r.score).toBe(100);
  });

  it.each(PROBLEMS.map((p) => [p.id, p] as const))('%s: パレット・模範解答のサービスは定義済み', (_, p) => {
    for (const id of p.palette) expect(SERVICE_MAP[id]).toBeDefined();
    for (const n of p.modelAnswer.nodes) expect(p.palette).toContain(n.serviceId);
  });

  it('問題は10問以上で、IDが重複しない', () => {
    expect(PROBLEMS.length).toBeGreaterThanOrEqual(10);
    expect(new Set(PROBLEMS.map((p) => p.id)).size).toBe(PROBLEMS.length);
  });

  it.each(PROBLEMS.map((p) => [p.id, p] as const))('%s: 空の図では合格しない', (_, p) => {
    expect(scoreProblem({ nodes: [], edges: [] }, p).score).toBeLessThan(50);
  });

  it('空の図はほぼ0点', () => {
    expect(scoreProblem({ nodes: [], edges: [] }, PROBLEMS[0]).passed).toBe(1); // noDirectEdge のみ成立
  });
});

describe('役割ベースの採点', () => {
  const p = PROBLEM_MAP['ec-three-tier'];

  it('キャッシュ層は ElastiCache でも CloudFront でもOK', () => {
    const withCf: Diagram = {
      nodes: [node('u', 'user'), node('cf', 'cloudfront'), node('alb', 'alb'), node('ec2', 'ec2'), node('db', 'rds')],
      edges: [edge('u', 'cf'), edge('cf', 'alb'), edge('alb', 'ec2'), edge('ec2', 'db')],
    };
    const r = scoreProblem(withCf, p);
    expect(r.results.find((x) => x.id === 'cache')?.passed).toBe(true);
    // 間に CloudFront が挟まっても LB 経由の経路はたどれる
    expect(r.results.find((x) => x.id === 'lb')?.passed).toBe(true);
  });

  it('経由すべき層が無いと失敗し、理由が付く', () => {
    const d: Diagram = {
      nodes: [node('u', 'user'), node('ec2', 'ec2'), node('db', 'rds')],
      edges: [edge('u', 'ec2'), edge('ec2', 'db'), edge('u', 'db')],
    };
    const r = scoreProblem(d, p);
    const lb = r.results.find((x) => x.id === 'lb')!;
    expect(lb.passed).toBe(false);
    expect(lb.hint).toBeTruthy();
    expect(r.results.find((x) => x.id === 'db-private')?.passed).toBe(false);
  });

  it('矢印の向きを考慮する', () => {
    const d: Diagram = {
      nodes: [node('u', 'user'), node('alb', 'alb'), node('ec2', 'ec2')],
      edges: [edge('alb', 'u'), edge('ec2', 'alb')],
    };
    expect(scoreProblem(d, p).results.find((x) => x.id === 'lb')?.passed).toBe(false);
  });
});

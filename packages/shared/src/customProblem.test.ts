import { describe, expect, it } from 'vitest';
import { graphOf } from './build';
import { canCheck, CUSTOM_CHECKS, CUSTOM_LIMITS, parseCustomProblem, splitRequirements, toPracticeProblem } from './customProblem';
import { findProblem } from './problems';
import { evaluateRule, scoreDiagram } from './scoring';
import { SERVICES } from './services';
import type { Diagram } from './types';

const CHECKS = CUSTOM_CHECKS.flatMap((g) => g.checks);
const check = (id: string) => CHECKS.find((c) => c.id === id)!;
const passes = (d: Diagram, id: string) => evaluateRule(d, check(id).rule);
const ALL = SERVICES.map((s) => s.id);

/** 項目ごとの、満たす図。書いた項目がすべて合格すること */
const GOOD: [string[], Diagram][] = [
  [
    ['dns', 'cdn', 'no-public-storage', 'waf', 'waf-only', 'auth', 'lb', 'lb-only', 'autoscaling', 'compute-az', 'managed', 'rdb', 'db-private', 'db-az', 'replica', 'db-backup', 'cache', 'versioning', 'lifecycle'],
    graphOf(
      [['u', 'user'], ['dns', 'route53'], ['auth', 'cognito'], ['waf', 'waf'], ['cf', 'cloudfront'], ['s3', 's3', ['versioning', 'lifecycle']], ['alb', 'alb'], ['app', 'ecs', ['autoScaling', 'multiAz']], ['db', 'aurora', ['multiAz', 'readReplica', 'backup']], ['cache', 'elasticache']],
      [['u', 'dns'], ['u', 'auth'], ['u', 'waf'], ['waf', 'cf'], ['cf', 's3'], ['cf', 'alb'], ['alb', 'app'], ['app', 'db'], ['app', 'cache']],
    ),
  ],
  [
    ['api', 'throttling', 'managed', 'nosql', 'db-private', 'db-backup', 'storage', 'no-public-storage', 'queue', 'dlq', 'fanout', 'notify', 'monitor', 'alarm'],
    graphOf(
      [['u', 'user'], ['api', 'apigw', ['throttling']], ['f', 'lambda'], ['db', 'dynamodb', ['pitr']], ['s3', 's3'], ['t', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['w', 'lambda'], ['cw', 'cloudwatch', ['alarm']], ['t2', 'sns'], ['staff', 'user']],
      [['u', 'api'], ['api', 'f'], ['f', 'db'], ['f', 's3'], ['f', 't'], ['t', 'q1'], ['t', 'q2'], ['q1', 'w'], ['q2', 'w'], ['w', 'cw'], ['cw', 't2'], ['t2', 'staff']],
    ),
  ],
  [['schedule', 'managed', 'nosql', 'storage'], graphOf([['e', 'eventbridge'], ['f', 'lambda'], ['db', 'dynamodb'], ['s3', 's3']], [['e', 'f'], ['f', 'db'], ['f', 's3']])],
  [['stream', 'storage'], graphOf([['d', 'device'], ['k', 'kinesis'], ['fh', 'firehose'], ['s3', 's3']], [['d', 'k'], ['k', 'fh'], ['fh', 's3']])],
];

describe('自分のお題の採点項目', () => {
  it('ID と言葉が重ならない', () => {
    expect(new Set(CHECKS.map((c) => c.id)).size).toBe(CHECKS.length);
    expect(new Set(CHECKS.map((c) => c.label)).size).toBe(CHECKS.length);
  });

  it('どの項目にも、満たす図がある', () => {
    for (const [ids, d] of GOOD) expect(ids.filter((id) => !passes(d, id))).toEqual([]);
    expect(CHECKS.map((c) => c.id).filter((id) => !GOOD.some(([ids]) => ids.includes(id)))).toEqual([]);
  });

  it('項目と理由に、初心者に伝わりにくい「コンピュート」を使わない', () => {
    expect(CHECKS.filter((c) => (c.label + c.hint).includes('コンピュート')).map((c) => c.id)).toEqual([]);
  });

  it('白紙や、矢印のない図では、どの項目も合格しない', () => {
    for (const d of [graphOf([], []), ...GOOD.map(([, g]) => ({ ...g, edges: [] }))]) {
      expect(CHECKS.filter((c) => evaluateRule(d, c.rule)).map((c) => c.id)).toEqual([]);
    }
  });

  it('迂回路があると合格しない', () => {
    const web = (extra: [string, string][]) =>
      graphOf([['u', 'user'], ['waf', 'waf'], ['alb', 'alb'], ['app', 'ec2'], ['db', 'rds'], ['cf', 'cloudfront'], ['s3', 's3']], [['u', 'waf'], ['waf', 'alb'], ['alb', 'app'], ['app', 'db'], ['waf', 'cf'], ['cf', 's3'], ...extra]);
    const ids = ['waf-only', 'lb-only', 'db-private', 'no-public-storage'];
    const failed = (extra: [string, string][]) => ids.filter((id) => !passes(web(extra), id));
    expect(failed([])).toEqual([]);
    expect(failed([['u', 'alb']])).toEqual(['waf-only']);
    expect(failed([['waf', 'app']])).toEqual(['lb-only']);
    expect(failed([['alb', 'db']])).toEqual(['db-private']);
    expect(failed([['u', 's3']])).toEqual(['waf-only', 'no-public-storage']);
  });

  it('すべてのキューに退避先があり、通知先が利用者と別でないと合格しない', () => {
    expect(passes(graphOf([['u', 'user'], ['a', 'sqs', ['dlq']], ['b', 'sqs']], [['u', 'a'], ['u', 'b']]), 'dlq')).toBe(false);
    expect(passes(graphOf([['u', 'user'], ['t', 'sns']], [['u', 't'], ['t', 'u']]), 'notify')).toBe(false);
  });
});

describe('canCheck', () => {
  it('満たす図のサービスだけで選べ、サービスが足りなければ選べない', () => {
    for (const [ids, d] of GOOD) {
      const palette = d.nodes.map((n) => n.serviceId);
      expect(ids.filter((id) => !canCheck(check(id).rule, palette))).toEqual([]);
    }
    expect(CHECKS.filter((c) => !canCheck(c.rule, ALL))).toEqual([]);
    expect(CHECKS.filter((c) => canCheck(c.rule, ['user']) || canCheck(c.rule, []))).toEqual([]);
  });

  it('そのオプションを持つサービスがあるときだけ選べる', () => {
    expect(canCheck(check('autoscaling').rule, ['user', 'lambda'])).toBe(false);
    expect(canCheck(check('autoscaling').rule, ['user', 'lambda', 'ec2'])).toBe(true);
    expect(canCheck(check('db-backup').rule, ['user', 'dynamodb'])).toBe(true);
  });
});

describe('parseCustomProblem', () => {
  const valid = { id: 'my-abc1', title: '社内Wiki', scenario: '', requirements: ['止めたくない'], palette: ['user', 'alb', 'ec2'], checks: ['lb'] };

  it('正しいお題はそのまま読み、採点できる形にする', () => {
    expect(parseCustomProblem(valid)).toEqual(valid);
    const p = toPracticeProblem(parseCustomProblem(valid)!);
    const d = graphOf([['u', 'user'], ['a', 'alb'], ['e', 'ec2']], [['u', 'a'], ['a', 'e']]);
    expect(scoreDiagram(d, p.checks).score).toBe(100);
    expect(scoreDiagram({ ...d, edges: [] }, p.checks).score).toBe(0);
  });

  it('知らないサービスと項目、サービスが足りない項目を落とす', () => {
    const p = parseCustomProblem({ ...valid, palette: ['ec2', 'alb', 'user', 'user', 'constructor', 1], checks: ['rdb', 'lb', 'lb', '__proto__', null] });
    expect(p).toEqual(valid);
  });

  it('長すぎる文と多すぎる要件は切る', () => {
    const p = parseCustomProblem({ ...valid, title: 'あ'.repeat(500), requirements: [...Array(50).keys()].map(String) })!;
    expect(p.title).toHaveLength(CUSTOM_LIMITS.title);
    expect(p.requirements).toHaveLength(CUSTOM_LIMITS.requirements);
  });

  it.each([
    ['null', null],
    ['配列', []],
    ['id が用意されたお題と同じ形', { ...valid, id: 'static-site' }],
    ['id に記号', { ...valid, id: 'my-a/b' }],
    ['題名が空白だけ', { ...valid, title: ' 　' }],
    ['要件なし', { ...valid, requirements: [] }],
    ['要件が配列でない', { ...valid, requirements: '止めたくない' }],
    ['採点できる項目なし', { ...valid, checks: ['rdb'] }],
    ['項目が足りない', { id: 'my-1' }],
  ])('%s は null', (_, input) => {
    expect(parseCustomProblem(input)).toBeNull();
  });

  it('id は用意されたお題を指さない', () => {
    expect(findProblem(valid.id)).toBeUndefined();
  });
});

describe('splitRequirements', () => {
  it('空行と重複、行頭の記号を落とす', () => {
    expect(splitRequirements('・速くしたい\r\n\n  - 安くしたい \n速くしたい\n-1℃で保管する')).toEqual(['速くしたい', '安くしたい', '-1℃で保管する']);
  });
});

import { describe, expect, it } from 'vitest';
import { graphOf } from './build';
import { PROBLEMS, findProblem } from './problems';
import { scoreProblem } from './scoring';
import { findService } from './services';
import type { Diagram } from './types';

/**
 * 各問題の「崩した図」: 指定したチェックだけが不合格になること。
 * 抜け道（迂回路・飾りのノード・自己ループなど）を塞げているかの確認。
 */
const BROKEN: Record<string, { name: string; diagram: Diagram; fails: string[] }[]> = {
  'static-site': [
    {
      name: 'ストレージを直接公開',
      diagram: graphOf([['u', 'user'], ['dns', 'route53'], ['cf', 'cloudfront'], ['s3', 's3', ['versioning']]], [['u', 'dns'], ['u', 'cf'], ['cf', 's3'], ['u', 's3']]),
      fails: ['no-direct'],
    },
    {
      name: '経路につながっていないS3にだけバージョニング',
      diagram: graphOf([['u', 'user'], ['dns', 'route53'], ['cf', 'cloudfront'], ['s3', 's3'], ['s3b', 's3', ['versioning']]], [['u', 'dns'], ['u', 'cf'], ['cf', 's3']]),
      fails: ['versioning'],
    },
  ],
  'ec-three-tier': [
    {
      name: '経路のEC2/RDSにオプション無し、孤立したECS/Auroraにだけオプション',
      diagram: graphOf(
        [['u', 'user'], ['alb', 'alb'], ['ec2', 'ec2'], ['db', 'rds'], ['c', 'elasticache'], ['ecs', 'ecs', ['autoScaling', 'multiAz']], ['au', 'aurora', ['multiAz']]],
        [['u', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'c']],
      ),
      fails: ['autoscaling', 'compute-az', 'db-az'],
    },
    {
      name: 'CloudFrontで止まっていてアプリにつながっていない',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling', 'multiAz']], ['db', 'rds', ['multiAz']]],
        [['u', 'cf'], ['u', 'alb'], ['alb', 'ec2'], ['ec2', 'db']],
      ),
      fails: ['cache'],
    },
    {
      name: 'アプリからCloudFrontへの逆向きの矢印',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling', 'multiAz']], ['db', 'rds', ['multiAz']]],
        [['u', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'cf']],
      ),
      fails: ['cache'],
    },
  ],
  'serverless-image-api': [
    {
      name: 'Lambda→SQS→同じLambdaの自己ループ',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']]],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 's3'], ['fn', 'ddb'], ['fn', 'q'], ['q', 'fn']],
      ),
      fails: ['async'],
    },
    {
      name: '孤立したキューにだけDLQ',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs'], ['w', 'lambda'], ['q2', 'sqs', ['dlq']]],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 's3'], ['fn', 'ddb'], ['fn', 'q'], ['q', 'w']],
      ),
      fails: ['dlq'],
    },
  ],
};

/** 模範解答の補足（modelAnswerNote）で挙げた別解。満点になること */
const ALTERNATIVES: Record<string, { name: string; diagram: Diagram }[]> = {
  'static-site': [
    {
      name: 'WAFを前段に置く',
      diagram: graphOf([['u', 'user'], ['dns', 'route53'], ['w', 'waf'], ['cf', 'cloudfront'], ['s3', 's3', ['versioning']]], [['u', 'dns'], ['u', 'w'], ['w', 'cf'], ['cf', 's3']]),
    },
  ],
  'ec-three-tier': [
    {
      name: 'ElastiCacheの代わりにCloudFront',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling', 'multiAz']], ['db', 'rds', ['multiAz']]],
        [['u', 'cf'], ['cf', 'alb'], ['alb', 'ec2'], ['ec2', 'db']],
      ),
    },
  ],
  'serverless-image-api': [
    {
      name: 'S3イベント通知→SQS→Lambda',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']], ['w', 'lambda']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 's3'], ['fn', 'ddb'], ['s3', 'q'], ['q', 'w']],
      ),
    },
  ],
};

const cases = PROBLEMS.map((p) => [p.id, p] as const);

describe('問題データ', () => {
  it('IDが重複しない', () => {
    expect(new Set(PROBLEMS.map((p) => p.id)).size).toBe(PROBLEMS.length);
  });

  it('プロトタイプ上の名前では問題が見つからない', () => {
    for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(findProblem(id)).toBeUndefined();
  });

  it.each(cases)('%s: 模範解答は満点', (_, p) => {
    const r = scoreProblem(p.modelAnswer, p);
    expect(r.results.filter((x) => !x.passed)).toEqual([]);
  });

  it.each(cases)('%s: パレット・模範解答のサービスは定義済み', (_, p) => {
    for (const id of p.palette) expect(findService(id)).toBeDefined();
    for (const n of p.modelAnswer.nodes) expect(p.palette).toContain(n.serviceId);
  });

  it.each(cases)('%s: 空の図では合格しない', (_, p) => {
    expect(scoreProblem({ nodes: [], edges: [] }, p).score).toBeLessThan(50);
  });

  it.each(cases)('%s: 崩した図のテストと別解のテストがある', (id) => {
    expect(BROKEN[id]?.length).toBeGreaterThan(0);
    expect(ALTERNATIVES[id]?.length).toBeGreaterThan(0);
  });
});

describe.each(Object.entries(BROKEN))('%s: 崩した図は不合格', (id, list) => {
  it.each(list.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const r = scoreProblem(c.diagram, findProblem(id)!);
    expect(r.results.filter((x) => !x.passed).map((x) => x.id).sort()).toEqual([...c.fails].sort());
  });
});

describe.each(Object.entries(ALTERNATIVES))('%s: 補足の別解も満点', (id, list) => {
  it.each(list.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const r = scoreProblem(c.diagram, findProblem(id)!);
    expect(r.results.filter((x) => !x.passed)).toEqual([]);
  });
});

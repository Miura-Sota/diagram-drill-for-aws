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
      name: 'ALBからDBへ直接つないでアプリを迂回',
      diagram: graphOf(
        [['u', 'user'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling', 'multiAz']], ['c', 'elasticache'], ['db', 'rds', ['multiAz']]],
        [['u', 'alb'], ['alb', 'ec2'], ['ec2', 'c'], ['ec2', 'db'], ['alb', 'db']],
      ),
      fails: ['db-private'],
    },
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
      name: 'APIの処理とつながっていない孤立した処理で保存・非同期処理',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['fn2', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']], ['w', 'lambda']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn2', 's3'], ['fn2', 'ddb'], ['fn2', 'q'], ['q', 'w']],
      ),
      fails: ['storage', 'nosql', 'async', 'dlq'],
    },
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
  'spa-serverless': [
    {
      name: 'API GatewayからDBへ直接つないで処理を迂回',
      diagram: graphOf([['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb']], [['u', 'cf'], ['cf', 's3'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb'], ['api', 'ddb']]),
      fails: ['no-direct-db'],
    },
    {
      name: 'S3を直接公開',
      diagram: graphOf([['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb']], [['u', 'cf'], ['cf', 's3'], ['u', 's3'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb']]),
      fails: ['no-direct-s3'],
    },
    {
      name: 'APIサービスを通さずLambdaを直接呼ぶ',
      diagram: graphOf([['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['fn', 'lambda'], ['ddb', 'dynamodb']], [['u', 'cf'], ['cf', 's3'], ['u', 'fn'], ['fn', 'ddb']]),
      fails: ['api'],
    },
  ],
  'nightly-batch-alert': [
    {
      name: 'スケジュール起動の処理とつながっていない孤立Lambdaで集計・通知',
      diagram: graphOf(
        [['eb', 'eventbridge'], ['a', 'lambda'], ['b', 'lambda'], ['ddb', 'dynamodb'], ['s3', 's3'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user']],
        [['eb', 'a'], ['b', 'ddb'], ['b', 's3'], ['b', 'cw'], ['cw', 'sns'], ['sns', 'ops']],
      ),
      fails: ['source', 'report', 'monitor', 'alarm', 'notify'],
    },
    {
      name: '常時起動のEC2をスケジュール起動',
      diagram: graphOf(
        [['eb', 'eventbridge'], ['ec2', 'ec2'], ['ddb', 'dynamodb'], ['s3', 's3'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user']],
        [['eb', 'ec2'], ['ec2', 'ddb'], ['ec2', 's3'], ['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops']],
      ),
      fails: ['schedule'],
    },
    {
      name: 'つながっていないCloudWatchにだけアラーム',
      diagram: graphOf(
        [['eb', 'eventbridge'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['s3', 's3'], ['cw', 'cloudwatch'], ['cw2', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user']],
        [['eb', 'fn'], ['fn', 'ddb'], ['fn', 's3'], ['fn', 'cw'], ['cw', 'sns'], ['sns', 'ops']],
      ),
      fails: ['alarm'],
    },
  ],
  'order-fanout': [
    {
      name: 'DLQがキュー1本だけ',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['q1', 'w1'], ['q2', 'w2']],
      ),
      fails: ['dlq'],
    },
    {
      name: 'SNSから届くキューは1本、もう1本は孤立',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['w', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['q1', 'w']],
      ),
      fails: ['fanout'],
    },
    {
      name: '注文処理から後続処理を直接呼ぶ',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['mail', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['q1', 'w1'], ['q2', 'w2'], ['o', 'mail']],
      ),
      fails: ['decouple'],
    },
  ],
  'secure-member-site': [
    {
      name: 'ALBからDBへ直接つないでアプリを迂回',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling', 'multiAz']], ['db', 'rds', ['multiAz']]],
        [['u', 'w'], ['w', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['alb', 'db']],
      ),
      fails: ['db-private'],
    },
    {
      name: 'WAF経由とALB経由を並べてWAFを迂回できる',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling', 'multiAz']], ['db', 'rds', ['multiAz']]],
        [['u', 'w'], ['w', 'ec2'], ['u', 'alb'], ['alb', 'ec2'], ['ec2', 'db']],
      ),
      fails: ['waf-only', 'no-direct-web'],
    },
    {
      name: 'Auto Scalingなし',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['alb', 'alb'], ['ec2', 'ec2', ['multiAz']], ['db', 'rds', ['multiAz']]],
        [['u', 'w'], ['w', 'alb'], ['alb', 'ec2'], ['ec2', 'db']],
      ),
      fails: ['autoscaling'],
    },
  ],
  'news-read-heavy': [
    {
      name: 'アプリからCloudFrontへの逆向きの矢印をキャッシュとみなさない',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling']], ['db', 'rds', ['readReplica']]],
        [['u', 'cf'], ['cf', 's3'], ['u', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'cf']],
      ),
      fails: ['cache'],
    },
    {
      name: '孤立したRDSにだけリードレプリカ',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling']], ['c', 'elasticache'], ['db', 'rds'], ['db2', 'rds', ['readReplica']]],
        [['u', 'cf'], ['cf', 's3'], ['u', 'alb'], ['alb', 'ec2'], ['ec2', 'c'], ['ec2', 'db']],
      ),
      fails: ['replica'],
    },
  ],
  'container-members': [
    {
      name: 'コンテナとつながっていないDB・キャッシュ',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling', 'multiAz']], ['ec2', 'ec2'], ['c', 'elasticache'], ['db', 'aurora', ['multiAz']]],
        [['u', 'auth'], ['u', 'alb'], ['alb', 'ecs'], ['ec2', 'c'], ['ec2', 'db']],
      ),
      fails: ['session', 'rdb', 'db-az'],
    },
    {
      name: '孤立したECSにだけAuto Scaling・マルチAZ',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['alb', 'alb'], ['ecs', 'ecs'], ['ecs2', 'ecs', ['autoScaling', 'multiAz']], ['c', 'elasticache'], ['db', 'aurora', ['multiAz']]],
        [['u', 'auth'], ['u', 'alb'], ['alb', 'ecs'], ['ecs', 'c'], ['ecs', 'db']],
      ),
      fails: ['autoscaling', 'az'],
    },
    {
      name: 'セッションストアなし',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling', 'multiAz']], ['db', 'aurora', ['multiAz']]],
        [['u', 'auth'], ['u', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
      ),
      fails: ['session'],
    },
  ],
  'iot-sensor-pipeline': [
    {
      name: 'ストリームとつながっていない孤立Lambdaで保存・通知',
      diagram: graphOf(
        [['dev', 'device'], ['ks', 'kinesis'], ['a', 'lambda'], ['b', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['dev', 'ks'], ['ks', 'a'], ['b', 'ddb'], ['b', 'sns'], ['sns', 'ops'], ['ks', 'fh'], ['fh', 's3']],
      ),
      fails: ['latest', 'alert'],
    },
    {
      name: '通知先がデバイス',
      diagram: graphOf(
        [['dev', 'device'], ['ks', 'kinesis'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['dev', 'ks'], ['ks', 'fn'], ['fn', 'ddb'], ['fn', 'sns'], ['sns', 'dev'], ['ks', 'fh'], ['fh', 's3']],
      ),
      fails: ['alert'],
    },
    {
      name: '孤立したS3にだけライフサイクル',
      diagram: graphOf(
        [['dev', 'device'], ['ks', 'kinesis'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['s3', 's3'], ['s3b', 's3', ['lifecycle']]],
        [['dev', 'ks'], ['ks', 'fn'], ['fn', 'ddb'], ['fn', 'sns'], ['sns', 'ops'], ['ks', 'fh'], ['fh', 's3']],
      ),
      fails: ['lifecycle'],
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
  'spa-serverless': [
    {
      name: 'CloudFrontで /api/* をAPI Gatewayへ振り分け',
      diagram: graphOf([['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb']], [['u', 'cf'], ['cf', 's3'], ['cf', 'api'], ['api', 'fn'], ['fn', 'ddb']]),
    },
  ],
  'nightly-batch-alert': [
    {
      name: 'EventBridgeからECS（Fargate）タスクを起動',
      diagram: graphOf(
        [['eb', 'eventbridge'], ['ecs', 'ecs'], ['ddb', 'dynamodb'], ['s3', 's3'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user']],
        [['eb', 'ecs'], ['ecs', 'ddb'], ['ecs', 's3'], ['ecs', 'cw'], ['cw', 'sns'], ['sns', 'ops']],
      ),
    },
  ],
  'order-fanout': [
    {
      name: 'EventBridgeのルールで各キューへ振り分け',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['eb', 'eventbridge'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'eb'], ['eb', 'q1'], ['eb', 'q2'], ['eb', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3']],
      ),
    },
  ],
  'secure-member-site': [
    {
      name: 'CloudFront＋WAFを前段に置く',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['w', 'waf'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling', 'multiAz']], ['db', 'rds', ['multiAz']]],
        [['u', 'cf'], ['cf', 'w'], ['w', 'alb'], ['alb', 'ec2'], ['ec2', 'db']],
      ),
    },
  ],
  'news-read-heavy': [
    {
      name: 'ElastiCacheの代わりにCloudFrontで記事ページをキャッシュ',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ec2', 'ec2', ['autoScaling']], ['db', 'rds', ['readReplica']]],
        [['u', 'cf'], ['cf', 's3'], ['cf', 'alb'], ['alb', 'ec2'], ['ec2', 'db']],
      ),
    },
  ],
  'container-members': [
    {
      name: 'ALBにCognito認証を組み込む',
      diagram: graphOf(
        [['u', 'user'], ['alb', 'alb'], ['auth', 'cognito'], ['ecs', 'ecs', ['autoScaling', 'multiAz']], ['c', 'elasticache'], ['db', 'aurora', ['multiAz']]],
        [['u', 'alb'], ['alb', 'auth'], ['alb', 'ecs'], ['ecs', 'c'], ['ecs', 'db']],
      ),
    },
    {
      name: 'セッションをDynamoDBに置く',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling', 'multiAz']], ['ddb', 'dynamodb'], ['db', 'aurora', ['multiAz']]],
        [['u', 'auth'], ['u', 'alb'], ['alb', 'ecs'], ['ecs', 'ddb'], ['ecs', 'db']],
      ),
    },
  ],
  'iot-sensor-pipeline': [
    {
      name: '生データの保管をLambdaから直接S3へ',
      diagram: graphOf(
        [['dev', 'device'], ['ks', 'kinesis'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['ops', 'user'], ['s3', 's3', ['lifecycle']]],
        [['dev', 'ks'], ['ks', 'fn'], ['fn', 'ddb'], ['fn', 'sns'], ['sns', 'ops'], ['fn', 's3']],
      ),
    },
  ],
};

const cases = PROBLEMS.map((p) => [p.id, p] as const);

describe('問題データ', () => {
  it('問題は10問以上', () => {
    expect(PROBLEMS.length).toBeGreaterThanOrEqual(10);
  });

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

  it.each(cases)('%s: 「なぜ？」の質問に、回答例と見比べる目安がある', (_, p) => {
    expect(p.reasons.length).toBeGreaterThanOrEqual(2);
    expect(p.reasons.length).toBeLessThanOrEqual(3);
    expect(new Set(p.reasons.map((r) => r.id)).size).toBe(p.reasons.length);
    for (const r of p.reasons) {
      expect(r.question).toMatch(/か$/);
      expect(r.points.length).toBeGreaterThanOrEqual(2);
      // 口で30秒ほどで話せる長さ
      expect(r.answer.length).toBeLessThanOrEqual(170);
      // 説明する用語は、質問か回答例に出てくるものだけ
      for (const t of r.terms) expect(r.question + r.answer).toContain(t.name);
    }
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

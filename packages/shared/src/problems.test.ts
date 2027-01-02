import { describe, expect, it } from 'vitest';
import { graphOf } from './build';
import { PROBLEMS, findProblem } from './problems';
import { frameAround, framesOf, isInside } from './frames';
import { evaluateRule, matches, scoreProblem } from './scoring';
import { findService, isFrame } from './services';
import type { Diagram, NodeSelector, Problem } from './types';

/** 模範解答に、間違った矢印を1本足した図 */
function modelPlus(id: string, from: string, to: string): Diagram {
  const { nodes, edges } = findProblem(id)!.modelAnswer;
  for (const end of [from, to]) if (!nodes.some((n) => n.id === end)) throw new Error(`模範解答に無い: ${id} の ${end}`);
  return { nodes, edges: [...edges, { id: 'wrong', from, to }] };
}

/** 模範解答のアイコンを1つ、別のサービスに置き換えた図 */
function modelSwap(id: string, node: string, serviceId: string): Diagram {
  const { nodes, edges } = findProblem(id)!.modelAnswer;
  if (!nodes.some((n) => n.id === node)) throw new Error(`模範解答に無い: ${id} の ${node}`);
  return { nodes: nodes.map((n) => (n.id === node ? { ...n, serviceId, options: {} } : n)), edges };
}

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
    { name: 'ユーザーからEC2へ直接つないで、ロードバランサーを迂回', diagram: modelPlus('ec-three-tier', 'u', 'ec2'), fails: ['lb'] },
    { name: 'ロードバランサーからElastiCacheへ直接つなぐ', diagram: modelPlus('ec-three-tier', 'alb', 'cache'), fails: ['cache'] },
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
  'vpc-web-tier': [
    {
      name: 'DBをパブリックサブネットに置く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pub']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
      fails: ['db-private'],
    },
    {
      name: 'DBをVPCの外に置く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
      fails: ['db-private'],
    },
    {
      name: 'Webサーバーの1台だけがパブリックサブネットにある',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['ec2b', 'ec2', [], 'pub']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw'], ['alb', 'ec2b']],
      ),
      fails: ['web-private'],
    },
    {
      name: 'NATゲートウェイをプライベートサブネットに置く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
      fails: ['nat-place'],
    },
    {
      name: 'NATゲートウェイを通さず、Webサーバーをインターネットゲートウェイへ直接つなぐ',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'igw']],
      ),
      fails: ['outbound', 'nat-place'],
    },
    {
      name: 'DBをインターネットゲートウェイへ直接つなぐ',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw'], ['db', 'igw']],
      ),
      fails: ['outbound'],
    },
    {
      name: 'ロードバランサーをプライベートサブネットに置く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pri'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
      fails: ['lb-public'],
    },
    {
      name: 'ロードバランサーを通らずにWebサーバーへ届く道がある',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw'], ['igw', 'ec2']],
      ),
      fails: ['entry'],
    },
    {
      name: 'ロードバランサーからDBへ直接つなぐ',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw'], ['alb', 'db']],
      ),
      fails: ['db-only'],
    },
    {
      name: 'パブリックサブネットしかない',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pub'], ['db', 'rds', [], 'pub']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
      fails: ['subnets', 'web-private', 'db-private'],
    },
    {
      name: 'サブネットの枠を、VPCの外に描く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet'], ['pri', 'private-subnet'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
      fails: ['subnets'],
    },
    {
      name: '枠を1つも描かない',
      diagram: graphOf(
        [['u', 'user'], ['igw', 'igw'], ['alb', 'alb'], ['nat', 'nat'], ['ec2', 'ec2'], ['db', 'rds']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
      fails: ['subnets', 'lb-public', 'web-private', 'db-private', 'nat-place'],
    },
  ],
  'serverless-image-api': [
    { name: 'CognitoからDynamoDBへ直接つなぐ', diagram: modelPlus('serverless-image-api', 'auth', 'ddb'), fails: ['nosql'] },
    { name: 'APIの処理を、管理の要るEC2で動かす', diagram: modelSwap('serverless-image-api', 'fn', 'ec2'), fails: ['api'] },
    { name: 'サムネイルを、管理の要るEC2で作る', diagram: modelSwap('serverless-image-api', 'worker', 'ec2'), fails: ['api'] },
    {
      name: '直接アップロードした画像のサムネイルをAPIと同じ処理で作り、つながっていないS3・キュー・処理を飾りに置く',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']], ['s3b', 's3'], ['q2', 'sqs', ['dlq']], ['w', 'lambda']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb'], ['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['s3b', 'q2'], ['q2', 'w']],
      ),
      fails: ['async'],
    },
    {
      name: '直接アップロードした画像のサムネイルを、APIと同じ処理で作る',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']]],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb'], ['u', 's3'], ['s3', 'q'], ['q', 'fn']],
      ),
      fails: ['async'],
    },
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
      name: 'サムネイルの処理の先に、次の処理へ渡す別のキューがあるだけ',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs'], ['w', 'lambda'], ['q2', 'sqs'], ['w2', 'lambda']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 's3'], ['fn', 'ddb'], ['fn', 'q'], ['q', 'w'], ['w', 's3'], ['w', 'q2'], ['q2', 'w2']],
      ),
      fails: ['dlq'],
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
      name: '監視サービスを通さず、Lambdaの失敗をSNSへ直接送る',
      diagram: graphOf(
        [['eb', 'eventbridge'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['s3', 's3'], ['sns', 'sns'], ['ops', 'user']],
        [['eb', 'fn'], ['fn', 'ddb'], ['fn', 's3'], ['fn', 'sns'], ['sns', 'ops']],
      ),
      fails: ['monitor', 'alarm', 'notify'],
    },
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
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3']],
      ),
      fails: ['dlq'],
    },
    {
      name: '別のアイコンのデッドレターキューが、3つのうち2つのキューにしか無い',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['d1', 'sqs'], ['d2', 'sqs']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['q1', 'd1'], ['q2', 'd2']],
      ),
      fails: ['dlq'],
    },
    {
      name: '3つの後続処理を、デッドレターキューの先でつなぐ',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['d1', 'sqs'], ['d2', 'sqs'], ['d3', 'sqs'], ['r', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['sns', 'q1'], ['q1', 'd1'], ['q2', 'd2'], ['q3', 'd3'], ['d1', 'r'], ['r', 'q2'], ['r', 'q3']],
      ),
      fails: ['fanout'],
    },
    {
      name: '通知から届くキューは1つで、残りは共有のデッドレターキューの先にある',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['dead', 'sqs'], ['r', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['sns', 'q1'], ['q1', 'dead'], ['q2', 'dead'], ['q3', 'dead'], ['dead', 'r'], ['r', 'q2'], ['r', 'q3']],
      ),
      fails: ['fanout'],
    },
    {
      name: '数珠つなぎの後続処理に、デッドレターキューから戻す矢印も描く',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['d1', 'sqs'], ['d2', 'sqs'], ['d3', 'sqs']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['sns', 'q1'], ['q1', 'd1'], ['q2', 'd2'], ['q3', 'd3'], ['w1', 'q2'], ['w2', 'q3'], ['d1', 'q1'], ['d2', 'q2'], ['d3', 'q3']],
      ),
      fails: ['fanout'],
    },
    {
      name: '失敗した分を、ほかの後続処理のキューへ送る',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['q1', 'q2']],
      ),
      fails: ['fanout', 'dlq'],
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
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['mail', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['o', 'mail']],
      ),
      fails: ['decouple'],
    },
    {
      name: 'キューが2つ、後続処理が1つだけ',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['w1', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['q1', 'w1']],
      ),
      fails: ['fanout'],
    },
    {
      name: '後続処理が2つしかない',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['q1', 'w1'], ['q2', 'w2']],
      ),
      fails: ['fanout'],
    },
    {
      name: '3つのキューを、同じ1つの処理が読む',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w1'], ['q3', 'w1']],
      ),
      fails: ['fanout'],
    },
    {
      name: '後続処理のうち2つは、キューを挟まずに動かす',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w1'], ['q3', 'w1'], ['sns', 'w2'], ['sns', 'w3']],
      ),
      fails: ['fanout'],
    },
    {
      name: '3つの後続処理を、キューで数珠つなぎにする',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['q1', 'w1'], ['w1', 'q2'], ['q2', 'w2'], ['w2', 'q3'], ['q3', 'w3']],
      ),
      fails: ['fanout'],
    },
    {
      name: '数珠つなぎの後続処理に、自分のキューへ送り直す矢印も描く',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['w1', 'q2'], ['w2', 'q3'], ['w1', 'q1'], ['w2', 'q2'], ['w3', 'q3']],
      ),
      fails: ['fanout'],
    },
    {
      name: '数珠つなぎのキューに、注文とつながっていない通知サービスからも配る',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['other', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['w1', 'q2'], ['w2', 'q3'], ['other', 'q2'], ['other', 'q3']],
      ),
      fails: ['fanout'],
    },
    {
      name: '3つのうち2つのキューと処理が、注文とつながっていない通知サービスの先にある',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['other', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['other', 'q2'], ['other', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3']],
      ),
      fails: ['fanout'],
    },
    {
      name: 'キューの先に、処理が1つも無い',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']]],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3']],
      ),
      fails: ['consume', 'decouple'],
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
    { name: 'CloudFrontからRDSへ直接つなぐ', diagram: modelPlus('news-read-heavy', 'cf', 'db'), fails: ['rdb'] },
    { name: 'ロードバランサーからRDSへ直接つなぐ', diagram: modelPlus('news-read-heavy', 'alb', 'db'), fails: ['rdb'] },
    { name: 'CloudFrontからS3を通ってRDSへつなぐ', diagram: modelPlus('news-read-heavy', 's3', 'db'), fails: ['rdb'] },
    { name: 'ユーザーからEC2へ直接つないで、ロードバランサーを迂回', diagram: modelPlus('news-read-heavy', 'u', 'ec2'), fails: ['lb'] },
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
    { name: 'ロードバランサーからAuroraへ直接つなぐ', diagram: modelPlus('container-members', 'alb', 'db'), fails: ['rdb'] },
    { name: 'CognitoからAuroraへ直接つなぐ', diagram: modelPlus('container-members', 'auth', 'db'), fails: ['rdb'] },
    { name: 'ユーザーからECSへ直接つないで、ロードバランサーを迂回', diagram: modelPlus('container-members', 'u', 'ecs'), fails: ['lb'] },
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
  'internal-only-system': [
    { name: 'VPNからEC2へ直接つないで、ロードバランサーを迂回', diagram: modelPlus('internal-only-system', 'vpn', 'ec2'), fails: ['lb'] },
    {
      name: 'インターネットからも、ロードバランサーに届く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['alb', 'alb', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'vpc'], ['s3', 's3'], ['igw', 'igw', [], 'vpc']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3'], ['u', 'igw'], ['igw', 'alb']],
      ),
      fails: ['link', 'no-internet'],
    },
    {
      name: 'S3への通信を、NATゲートウェイから外に出す',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['alb', 'alb', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['s3', 's3'], ['nat', 'nat', [], 'pub'], ['igw', 'igw', [], 'vpc']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw'], ['igw', 's3']],
      ),
      fails: ['endpoint', 'no-internet'],
    },
    {
      name: 'エンドポイントのほかに、サーバーからS3へ直接の矢印もある',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['alb', 'alb', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'vpc'], ['s3', 's3']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3'], ['ec2', 's3']],
      ),
      fails: ['endpoint'],
    },
    {
      name: 'S3をプライベートサブネットの中に置く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['alb', 'alb', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'vpc'], ['s3', 's3', [], 'pri']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3']],
      ),
      fails: ['s3-place'],
    },
    {
      name: 'ロードバランサーをパブリックサブネットに置く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['alb', 'alb', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'vpc'], ['s3', 's3']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3']],
      ),
      fails: ['private'],
    },
    {
      name: 'ロードバランサーを置かない',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'vpc'], ['s3', 's3']],
        [['u', 'vpn'], ['vpn', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3']],
      ),
      fails: ['lb'],
    },
    {
      name: 'VPNからDBへ直接つなぐ',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['alb', 'alb', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'vpc'], ['s3', 's3']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3'], ['vpn', 'db']],
      ),
      fails: ['db'],
    },
  ],
  'iot-sensor-pipeline': [
    { name: '生データの保管だけを、管理の要るEC2で動かす', diagram: modelSwap('iot-sensor-pipeline', 'fh', 'ec2'), fails: ['process'] },
    {
      name: 'ストリームのデータを、管理の要るEC2で処理する',
      diagram: graphOf(
        [['dev', 'device'], ['ks', 'kinesis'], ['ec2', 'ec2'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['dev', 'ks'], ['ks', 'ec2'], ['ec2', 'ddb'], ['ec2', 'sns'], ['sns', 'ops'], ['ks', 'fh'], ['fh', 's3']],
      ),
      fails: ['process'],
    },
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
  'csv-auto-import': [
    {
      name: '決まった時刻にファイルを見に行く（到着をきっかけにしていない）',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['eb', 'eventbridge'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']]],
        [['u', 's3'], ['eb', 'fn'], ['fn', 's3'], ['fn', 'ddb'], ['fn', 'q']],
      ),
      fails: ['trigger', 'save', 'failed'],
    },
    {
      name: '常時起動のEC2で受ける',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['q', 'sqs', ['dlq']], ['ec2', 'ec2'], ['db', 'rds']],
        [['u', 's3'], ['s3', 'q'], ['q', 'ec2'], ['ec2', 'db']],
      ),
      fails: ['trigger'],
    },
    {
      name: 'S3からLambdaを直接動かし、つながっていないキューにだけDLQ',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']]],
        [['u', 's3'], ['s3', 'fn'], ['fn', 'ddb']],
      ),
      fails: ['failed'],
    },
    {
      name: '孤立したS3にだけライフサイクル',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3'], ['s3b', 's3', ['lifecycle']], ['q', 'sqs', ['dlq']], ['fn', 'lambda'], ['ddb', 'dynamodb']],
        [['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 'ddb']],
      ),
      fails: ['expire'],
    },
    {
      name: '失敗した分を元のキューへ戻し、使わないキューをユーザーからつなぐ',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['q', 'sqs'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['extra', 'sqs']],
        [['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 'q'], ['fn', 'ddb'], ['u', 'extra']],
      ),
      fails: ['failed'],
    },
    {
      name: '失敗した分を、ファイルの到着を受ける元のキューへ戻す',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['q', 'sqs'], ['fn', 'lambda'], ['ddb', 'dynamodb']],
        [['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 'q'], ['fn', 'ddb']],
      ),
      fails: ['failed'],
    },
  ],
  'spa-container-api': [
    { name: 'CloudFrontからECSへ直接つないで、ロードバランサーを迂回', diagram: modelPlus('spa-container-api', 'cf', 'ecs'), fails: ['balance'] },
    {
      name: '画面用とAPI用に、CloudFrontを2つ並べる',
      diagram: graphOf(
        [['u', 'user'], ['cf1', 'cloudfront'], ['cf2', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling']], ['db', 'rds']],
        [['u', 'cf1'], ['cf1', 's3'], ['u', 'cf2'], ['cf2', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
      ),
      fails: ['api'],
    },
    {
      name: '画面のS3が無い（APIがCDNを通っていることは認める）',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling']], ['db', 'rds']],
        [['u', 'cf'], ['cf', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
      ),
      fails: ['spa'],
    },
    {
      name: '画面はCDN、APIは別の入口（ALBを直接公開）',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling']], ['db', 'rds']],
        [['u', 'cf'], ['cf', 's3'], ['u', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
      ),
      fails: ['api', 'one-entrance'],
    },
    {
      name: 'CDN経由に加えて、ALBへ直接届く抜け道',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling']], ['db', 'rds']],
        [['u', 'cf'], ['cf', 's3'], ['cf', 'alb'], ['u', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
      ),
      fails: ['one-entrance'],
    },
    {
      name: 'S3を直接公開',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling']], ['db', 'rds']],
        [['u', 'cf'], ['cf', 's3'], ['u', 's3'], ['cf', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
      ),
      fails: ['one-entrance'],
    },
    {
      name: '振り分ける役が無く、孤立したECSにだけAuto Scaling',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['ecs', 'ecs'], ['ecs2', 'ecs', ['autoScaling']], ['db', 'rds']],
        [['u', 'cf'], ['cf', 's3'], ['cf', 'ecs'], ['ecs', 'db']],
      ),
      fails: ['balance', 'autoscaling'],
    },
    {
      name: 'ALBからDBへ直接つないでAPIを迂回',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling']], ['db', 'rds']],
        [['u', 'cf'], ['cf', 's3'], ['cf', 'alb'], ['alb', 'ecs'], ['ecs', 'db'], ['alb', 'db']],
      ),
      fails: ['db-private'],
    },
  ],
  'support-chat': [
    {
      name: 'サーバーから送り返す矢印が無い（画面が確認しに行くだけ）',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['staff', 'user']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb'], ['fn', 'sns'], ['sns', 'staff']],
      ),
      fails: ['push'],
    },
    {
      name: '通知サービスから先が担当者につながっていない',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['staff', 'user']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 'api'], ['api', 'staff'], ['fn', 'ddb'], ['fn', 'sns']],
      ),
      fails: ['mail'],
    },
    {
      name: 'EC2で動かし、履歴はキャッシュにだけ置く',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['alb', 'alb'], ['ec2', 'ec2'], ['c', 'elasticache'], ['sns', 'sns'], ['staff', 'user']],
        [['u', 'auth'], ['u', 'alb'], ['alb', 'ec2'], ['ec2', 'alb'], ['alb', 'staff'], ['ec2', 'c'], ['ec2', 'sns'], ['sns', 'staff']],
      ),
      fails: ['entrance', 'history', 'db-private'],
    },
    {
      name: 'API GatewayからDBへ直接つないで処理を迂回',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['staff', 'user']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 'api'], ['api', 'staff'], ['fn', 'ddb'], ['api', 'ddb'], ['fn', 'sns'], ['sns', 'staff']],
      ),
      fails: ['db-private'],
    },
  ],
  'tenant-documents': [
    {
      name: '画面用のS3に書類も入れ、別のS3をもう1つつなぐ',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['web', 's3', ['versioning']], ['extra', 's3'], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['u', 'api'], ['api', 'fn'], ['fn', 'web'], ['fn', 'extra'], ['fn', 'ddb']],
      ),
      fails: ['separate'],
    },
    {
      name: '画面用のS3にだけバージョニング',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['web', 's3', ['versioning']], ['api', 'apigw'], ['fn', 'lambda'], ['docs', 's3'], ['ddb', 'dynamodb']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['u', 'api'], ['api', 'fn'], ['fn', 'docs'], ['fn', 'ddb']],
      ),
      fails: ['versioning'],
    },
    {
      name: '画面と書類を1つのS3に置く',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['s3', 's3', ['versioning']], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 's3'], ['u', 'api'], ['api', 'fn'], ['fn', 's3'], ['fn', 'ddb']],
      ),
      fails: ['separate'],
    },
    {
      name: '書類をCDNから配るだけで、会社を確かめる処理を通していない',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['web', 's3'], ['docs', 's3', ['versioning']], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['cf', 'docs'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb']],
      ),
      fails: ['documents', 'versioning'],
    },
    {
      name: 'APIの処理とつながっていない孤立した処理で書類と記録を扱う',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['web', 's3'], ['api', 'apigw'], ['fn', 'lambda'], ['fn2', 'lambda'], ['docs', 's3', ['versioning']], ['ddb', 'dynamodb']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['u', 'api'], ['api', 'fn'], ['fn2', 'docs'], ['fn2', 'ddb']],
      ),
      fails: ['documents', 'separate', 'audit', 'db-private'],
    },
  ],
  'multi-region-dr': [
    {
      name: '大阪の処理が、データベースにつながっていない',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'apigw'], ['f1', 'lambda'], ['a2', 'apigw'], ['f2', 'lambda'], ['ddb', 'dynamodb', ['globalTables']]],
        [['u', 'dns'], ['dns', 'a1'], ['a1', 'f1'], ['f1', 'ddb'], ['dns', 'a2'], ['a2', 'f2']],
      ),
      fails: ['two-computes'],
    },
    {
      name: 'データベースがどこにもつながっていない（処理が2つあることは認める）',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'apigw'], ['f1', 'lambda'], ['a2', 'apigw'], ['f2', 'lambda'], ['ddb', 'dynamodb', ['globalTables']]],
        [['u', 'dns'], ['dns', 'a1'], ['a1', 'f1'], ['dns', 'a2'], ['a2', 'f2']],
      ),
      fails: ['data', 'replicate', 'db-private'],
    },
    {
      name: 'DNSは描いただけで、入口を案内していない',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'apigw'], ['f1', 'lambda'], ['a2', 'apigw'], ['f2', 'lambda'], ['ddb', 'dynamodb', ['globalTables']]],
        [['u', 'dns'], ['u', 'a1'], ['a1', 'f1'], ['f1', 'ddb'], ['u', 'a2'], ['a2', 'f2'], ['f2', 'ddb']],
      ),
      fails: ['two-entrances'],
    },
    {
      name: '大阪は入口だけで、処理は東京の1つを使う',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'apigw'], ['a2', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb', ['globalTables']]],
        [['u', 'dns'], ['dns', 'a1'], ['dns', 'a2'], ['a1', 'fn'], ['a2', 'fn'], ['fn', 'ddb']],
      ),
      fails: ['two-computes'],
    },
    {
      name: '大阪の一式が、どこからもつながっていない',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'apigw'], ['f1', 'lambda'], ['d1', 'dynamodb'], ['a2', 'apigw'], ['f2', 'lambda'], ['d2', 'dynamodb', ['globalTables']]],
        [['u', 'dns'], ['dns', 'a1'], ['a1', 'f1'], ['f1', 'd1'], ['a2', 'f2'], ['f2', 'd2']],
      ),
      fails: ['two-entrances', 'two-computes', 'replicate'],
    },
    {
      name: 'リージョンごとに別々のテーブル（グローバルテーブルなし）',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'apigw'], ['f1', 'lambda'], ['d1', 'dynamodb'], ['a2', 'apigw'], ['f2', 'lambda'], ['d2', 'dynamodb']],
        [['u', 'dns'], ['dns', 'a1'], ['a1', 'f1'], ['f1', 'd1'], ['dns', 'a2'], ['a2', 'f2'], ['f2', 'd2']],
      ),
      fails: ['replicate'],
    },
    {
      name: '両方のリージョンでEC2を動かし続ける',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'alb'], ['e1', 'ec2'], ['a2', 'alb'], ['e2', 'ec2'], ['ddb', 'dynamodb', ['globalTables']]],
        [['u', 'dns'], ['dns', 'a1'], ['a1', 'e1'], ['e1', 'ddb'], ['dns', 'a2'], ['a2', 'e2'], ['e2', 'ddb']],
      ),
      fails: ['pay-per-use'],
    },
  ],
  'server-log-archive': [
    {
      name: 'サーバーからS3へ直接コピーする',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['ec2', 's3']],
      ),
      fails: ['archive', 'no-program'],
    },
    {
      name: 'Lambdaがログを読み出してS3へ運ぶ',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['fn', 'lambda'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['cw', 'fn'], ['fn', 's3']],
      ),
      fails: ['no-program'],
    },
    {
      name: 'Firehoseを描いても、LambdaがS3へ運んでいる',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['fn', 'lambda'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['cw', 'fh'], ['fh', 'fn'], ['fn', 's3']],
      ),
      fails: ['no-program'],
    },
    {
      name: '通知サービスの先にFirehoseをつなぎ、残るのは通知だけ',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['sns', 'fh'], ['fh', 's3']],
      ),
      fails: ['archive'],
    },
    {
      name: '通知を受けた担当者の先に、Firehoseをつなぐ',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['ops', 'fh'], ['fh', 's3']],
      ),
      fails: ['archive'],
    },
    {
      name: 'LambdaがログをKinesisへ運ぶ',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['fn', 'lambda'], ['ks', 'kinesis'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['cw', 'fn'], ['fn', 'ks'], ['ks', 'fh'], ['fh', 's3']],
      ),
      fails: ['no-program'],
    },
    {
      name: 'CloudWatchからS3へ書き出すだけ',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['cw', 's3']],
      ),
      fails: ['no-program'],
    },
    {
      name: 'サーバーとつながっていないCloudWatchに、飾りのLambdaからログを送る',
      diagram: graphOf(
        [['ec2', 'ec2'], ['fn', 'lambda'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['fn', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['cw', 'fh'], ['fh', 's3']],
      ),
      fails: ['collect', 'alarm', 'notify', 'archive', 'no-program', 'lifecycle'],
    },
    {
      name: '孤立したS3にだけライフサイクル、通知サービスの先に担当者がいない',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['s3', 's3'], ['s3b', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['cw', 'fh'], ['fh', 's3']],
      ),
      fails: ['notify', 'lifecycle'],
    },
  ],
  'lottery-entry-buffer': [
    {
      name: '申し込みのたびに、APIの処理がDBへ直接書く（キューなし）',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['fn', 'lambda'], ['db', 'rds']],
        [['u', 'w'], ['w', 'api'], ['api', 'fn'], ['fn', 'db']],
      ),
      fails: ['buffer', 'smooth', 'dlq'],
    },
    {
      name: 'キューにも入れるが、受け付けた処理がDBにも直接書く',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['fn', 'lambda'], ['q', 'sqs', ['dlq']], ['fn2', 'lambda'], ['db', 'rds']],
        [['u', 'w'], ['w', 'api'], ['api', 'fn'], ['fn', 'q'], ['q', 'fn2'], ['fn2', 'db'], ['fn', 'db']],
      ),
      fails: ['smooth'],
    },
    {
      name: 'キューからDBへ直接つなぐ',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['fn', 'lambda'], ['q', 'sqs', ['dlq']], ['db', 'rds']],
        [['u', 'w'], ['w', 'api'], ['api', 'fn'], ['fn', 'q'], ['q', 'db']],
      ),
      fails: ['record'],
    },
    {
      name: '記録する処理が無く、キューからDBへ直接つなぐ',
      diagram: graphOf([['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['q', 'sqs', ['dlq']], ['db', 'rds']], [['u', 'w'], ['w', 'api'], ['api', 'q'], ['q', 'db']]),
      fails: ['record'],
    },
    {
      name: 'キューの次にロードバランサーを置く',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['q', 'sqs', ['dlq']], ['alb', 'alb'], ['ecs', 'ecs'], ['db', 'rds']],
        [['u', 'w'], ['w', 'api'], ['api', 'q'], ['q', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
      ),
      fails: ['record'],
    },
    {
      name: '入口からDBへも直接つなぐ',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['q', 'sqs', ['dlq']], ['fn', 'lambda'], ['db', 'rds']],
        [['u', 'w'], ['w', 'api'], ['api', 'q'], ['q', 'fn'], ['fn', 'db'], ['api', 'db']],
      ),
      fails: ['smooth', 'db-private'],
    },
    {
      name: 'WAFを通る道のほかに、APIへ直接届く道がある',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['q', 'sqs', ['dlq']], ['fn', 'lambda'], ['db', 'rds']],
        [['u', 'w'], ['w', 'api'], ['u', 'api'], ['api', 'q'], ['q', 'fn'], ['fn', 'db']],
      ),
      fails: ['waf'],
    },
    {
      name: '失敗した分を、同じキューへ戻すだけ',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['q', 'sqs'], ['fn', 'lambda'], ['db', 'rds']],
        [['u', 'w'], ['w', 'api'], ['api', 'q'], ['q', 'fn'], ['fn', 'q'], ['fn', 'db']],
      ),
      fails: ['dlq'],
    },
    {
      name: 'つながっていないキューにだけDLQ、記録先はキャッシュ',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['q', 'sqs'], ['q2', 'sqs', ['dlq']], ['fn', 'lambda'], ['c', 'elasticache'], ['db', 'rds']],
        [['u', 'w'], ['w', 'api'], ['api', 'q'], ['q', 'fn'], ['fn', 'c']],
      ),
      fails: ['record', 'smooth', 'dlq', 'db-private'],
    },
  ],
  'sales-log-sql': [
    {
      name: 'Redshiftに読み込んで集計する',
      diagram: graphOf([['u', 'user'], ['rs', 'redshift'], ['glue', 'glue'], ['s3', 's3']], [['u', 'rs'], ['rs', 'glue'], ['rs', 's3'], ['glue', 's3']]),
      fails: ['no-server'],
    },
    {
      name: 'Lambdaがファイルを読んで、RDSに入れる',
      diagram: graphOf([['u', 'user'], ['fn', 'lambda'], ['s3', 's3'], ['db', 'rds']], [['u', 'fn'], ['fn', 's3'], ['fn', 'db']]),
      fails: ['query', 'no-server', 'catalog'],
    },
    {
      name: 'Glueから集計サービスへ、逆向きに矢印を引く',
      diagram: graphOf([['u', 'user'], ['athena', 'athena'], ['glue', 'glue'], ['s3', 's3']], [['u', 'athena'], ['athena', 's3'], ['glue', 'athena'], ['glue', 's3']]),
      fails: ['catalog'],
    },
    {
      name: 'S3からGlueへ矢印を引く',
      diagram: graphOf([['u', 'user'], ['athena', 'athena'], ['glue', 'glue'], ['s3', 's3']], [['u', 'athena'], ['athena', 's3'], ['athena', 'glue'], ['s3', 'glue']]),
      fails: ['catalog'],
    },
    {
      name: '集計サービスが、ユーザーとつながっていない',
      diagram: graphOf([['u', 'user'], ['athena', 'athena'], ['glue', 'glue'], ['s3', 's3']], [['u', 's3'], ['athena', 'glue'], ['athena', 's3'], ['glue', 's3']]),
      fails: ['query', 'catalog'],
    },
    {
      name: 'RedshiftからS3を読み込む矢印だけを描く',
      diagram: graphOf(
        [['u', 'user'], ['athena', 'athena'], ['glue', 'glue'], ['rs', 'redshift'], ['s3', 's3']],
        [['u', 'athena'], ['athena', 'glue'], ['athena', 's3'], ['glue', 's3'], ['rs', 's3']],
      ),
      fails: ['no-server'],
    },
    {
      name: 'Athenaのほかに、EC2でも集計する',
      diagram: graphOf(
        [['u', 'user'], ['athena', 'athena'], ['glue', 'glue'], ['ec2', 'ec2'], ['s3', 's3']],
        [['u', 'athena'], ['athena', 'glue'], ['athena', 's3'], ['glue', 's3'], ['u', 'ec2'], ['ec2', 's3']],
      ),
      fails: ['no-server'],
    },
  ],
  'spot-video-convert': [
    {
      name: '通常のEC2で変換する',
      diagram: graphOf([['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['ec2', 'ec2']], [['u', 's3'], ['s3', 'q'], ['q', 'ec2'], ['ec2', 's3']]),
      fails: ['spot'],
    },
    {
      name: 'Lambdaで変換する',
      diagram: graphOf([['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['fn', 'lambda']], [['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 's3']]),
      fails: ['spot'],
    },
    {
      name: 'キューの依頼をLambdaが受け取り、スポットインスタンスを動かす',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['fn', 'lambda'], ['spot', 'spot']],
        [['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 'spot'], ['spot', 's3']],
      ),
      fails: ['spot'],
    },
    {
      name: 'キューの先にSNSを置き、スポットインスタンスへ送る',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['sns', 'sns'], ['spot', 'spot']],
        [['u', 's3'], ['s3', 'q'], ['q', 'sns'], ['sns', 'spot'], ['spot', 's3']],
      ),
      fails: ['spot'],
    },
    {
      name: '通常のEC2が変換して保存し、スポットインスタンスは行き止まり',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['ec2', 'ec2'], ['spot', 'spot']],
        [['u', 's3'], ['s3', 'q'], ['q', 'ec2'], ['ec2', 's3'], ['q', 'spot']],
      ),
      fails: ['spot'],
    },
    {
      name: 'S3のイベントでLambdaが変換し、キューの先のスポットインスタンスは行き止まり',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3'], ['fn', 'lambda'], ['q', 'sqs'], ['spot', 'spot']],
        [['u', 's3'], ['s3', 'fn'], ['fn', 's3'], ['s3', 'q'], ['q', 'spot']],
      ),
      fails: ['save'],
    },
    {
      name: 'キューが無い',
      diagram: graphOf([['u', 'user'], ['s3', 's3'], ['spot', 'spot']], [['u', 's3'], ['s3', 'spot'], ['spot', 's3']]),
      fails: ['queue', 'spot'],
    },
    {
      name: 'S3を通らずに、ユーザーからキューへ入れる',
      diagram: graphOf([['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['spot', 'spot']], [['u', 'q'], ['q', 'spot'], ['spot', 's3']]),
      fails: ['queue'],
    },
    {
      name: '変換した動画を保存しない',
      diagram: graphOf([['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['spot', 'spot']], [['u', 's3'], ['s3', 'q'], ['q', 'spot']]),
      fails: ['save'],
    },
    {
      name: 'ユーザーからキューへ直接入れ、変換後のS3からキューへ戻る道だけがある',
      diagram: graphOf([['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['spot', 'spot']], [['u', 'q'], ['q', 'spot'], ['spot', 's3'], ['s3', 'q']]),
      fails: ['queue'],
    },
    {
      name: 'キューから保存先のS3へ直接つなぎ、スポットインスタンスは行き止まり',
      diagram: graphOf(
        [['u', 'user'], ['in', 's3'], ['q', 'sqs'], ['spot', 'spot'], ['out', 's3']],
        [['u', 'in'], ['in', 'q'], ['q', 'out'], ['q', 'spot']],
      ),
      fails: ['save'],
    },
    {
      name: 'ユーザーからスポットインスタンスへも直接つなぐ',
      diagram: graphOf([['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['spot', 'spot']], [['u', 's3'], ['s3', 'q'], ['q', 'spot'], ['spot', 's3'], ['u', 'spot']]),
      fails: ['spot'],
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
  'vpc-web-tier': [
    {
      name: 'プライベートサブネットを1つにまとめる',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'pub'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
    },
    {
      name: 'NATゲートウェイをサブネットに置かない（リージョナル）',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pub', 'public-subnet', [], 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pub'], ['nat', 'nat', [], 'vpc'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
      ),
    },
    {
      name: '2つのアベイラビリティーゾーンの分を、別々の枠で描く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pubA', 'public-subnet', [], 'vpc'], ['priA', 'private-subnet', [], 'vpc'], ['pubC', 'public-subnet', [], 'vpc'], ['priC', 'private-subnet', [], 'vpc'], ['u', 'user'], ['igw', 'igw', [], 'vpc'], ['alb', 'alb', [], 'pubA'], ['natA', 'nat', [], 'pubA'], ['natC', 'nat', [], 'pubC'], ['ec2A', 'ec2', [], 'priA'], ['ec2C', 'ec2', [], 'priC'], ['db', 'rds', [], 'priA']],
        [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2A'], ['alb', 'ec2C'], ['ec2A', 'db'], ['ec2C', 'db'], ['ec2A', 'natA'], ['ec2C', 'natC'], ['natA', 'igw'], ['natC', 'igw']],
      ),
    },
  ],
  'serverless-image-api': [
    {
      name: '署名付きURLで、スマホからS3へ直接アップロードする',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']], ['w', 'lambda']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb'], ['u', 's3'], ['s3', 'q'], ['q', 'w'], ['w', 's3']],
      ),
    },
    {
      name: '署名付きURLで直接アップロードし、サムネイルの書き込みは描かない',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']], ['w', 'lambda']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb'], ['u', 's3'], ['s3', 'q'], ['q', 'w']],
      ),
    },
    {
      name: '署名付きURLで直接アップロードし、APIの処理からキューへ頼む',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs', ['dlq']], ['w', 'lambda']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb'], ['u', 's3'], ['fn', 'q'], ['q', 'w'], ['w', 's3']],
      ),
    },
    {
      name: 'デッドレターキューを、別のSQSとして描く',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['api', 'apigw'], ['fn', 'lambda'], ['s3', 's3'], ['ddb', 'dynamodb'], ['q', 'sqs'], ['w', 'lambda'], ['dead', 'sqs']],
        [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 's3'], ['fn', 'ddb'], ['fn', 'q'], ['q', 'w'], ['w', 's3'], ['q', 'dead']],
      ),
    },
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
      name: '1つのキューの手前に、データの形を変えるLambdaを挟む',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['t', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['sns', 't'], ['t', 'q1']],
      ),
    },
    {
      name: 'デッドレターキューを、キューごとに別のSQSとして描く',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['d1', 'sqs'], ['d2', 'sqs'], ['d3', 'sqs']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['q1', 'd1'], ['q2', 'd2'], ['q3', 'd3']],
      ),
    },
    {
      name: '別のSQSとして描いたデッドレターキュー1つを、3つのキューで使う',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['dead', 'sqs']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['q1', 'dead'], ['q2', 'dead'], ['q3', 'dead']],
      ),
    },
    {
      name: '別のSQSとして描いたデッドレターキューから、元のキューへ戻す',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['d1', 'sqs'], ['d2', 'sqs'], ['d3', 'sqs']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'd1'], ['q2', 'd2'], ['q3', 'd3'], ['d1', 'q1'], ['d2', 'q2'], ['d3', 'q3']],
      ),
    },
    {
      name: '3つのキューで使うデッドレターキューから、それぞれのキューへ戻す',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['dead', 'sqs']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'dead'], ['q2', 'dead'], ['q3', 'dead'], ['dead', 'q1'], ['dead', 'q2'], ['dead', 'q3']],
      ),
    },
    {
      name: 'デッドレターキューから、処理を挟んで元のキューへ戻す',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs'], ['q3', 'sqs'], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['d1', 'sqs'], ['d2', 'sqs'], ['d3', 'sqs'], ['r', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'd1'], ['q2', 'd2'], ['q3', 'd3'], ['d1', 'r'], ['r', 'q1']],
      ),
    },
    {
      name: 'デッドレターキューを、設定と別のSQSの両方で描く',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['d1', 'sqs'], ['d2', 'sqs'], ['d3', 'sqs']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['q1', 'd1'], ['q2', 'd2'], ['q3', 'd3']],
      ),
    },
    {
      name: '後続処理から、自分が読むキューへ送り直す',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['w1', 'q1'], ['w2', 'q2'], ['w3', 'q3']],
      ),
    },
    {
      name: '後続処理から送り直し、別のSQSとして描いたデッドレターキューからも元のキューへ戻す',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q1', 'sqs'], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda'], ['d1', 'sqs']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3'], ['w1', 'q1'], ['q1', 'd1'], ['d1', 'q1']],
      ),
    },
    {
      name: '通知サービスの手前にも、キューを置く',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['o', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns'], ['q0', 'sqs', ['dlq']], ['w0', 'lambda'], ['q1', 'sqs', ['dlq']], ['q2', 'sqs', ['dlq']], ['q3', 'sqs', ['dlq']], ['w1', 'lambda'], ['w2', 'lambda'], ['w3', 'lambda']],
        [['u', 'api'], ['api', 'o'], ['o', 'ddb'], ['o', 'q0'], ['q0', 'w0'], ['w0', 'sns'], ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'], ['q1', 'w1'], ['q2', 'w2'], ['q3', 'w3']],
      ),
    },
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
  'internal-only-system': [
    {
      name: '専用線（Direct Connect）でつなぐ',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'dx'], ['alb', 'alb', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'vpc'], ['s3', 's3']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3']],
      ),
    },
    {
      name: 'インターフェイス型のエンドポイントを、サブネットの中に描く',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['alb', 'alb', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'pri'], ['s3', 's3']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3']],
      ),
    },
    {
      name: '専用線とVPNの両方でつなぐ',
      diagram: graphOf(
        [['vpc', 'vpc'], ['pri', 'private-subnet', [], 'vpc'], ['u', 'user'], ['vpn', 'vpn'], ['alb', 'alb', [], 'pri'], ['ec2', 'ec2', [], 'pri'], ['db', 'rds', [], 'pri'], ['vpce', 'vpce', [], 'vpc'], ['s3', 's3'], ['dx', 'dx']],
        [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3'], ['u', 'dx'], ['dx', 'alb']],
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
  'csv-auto-import': [
    {
      name: 'S3からLambdaを直接動かし、失敗した分を別のキューへ送る',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['fn', 'lambda'], ['db', 'rds'], ['q', 'sqs']],
        [['u', 's3'], ['s3', 'fn'], ['fn', 'db'], ['fn', 'q']],
      ),
    },
    {
      name: 'EventBridgeを通してECS（Fargate）のタスクを動かす',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['eb', 'eventbridge'], ['ecs', 'ecs'], ['db', 'rds'], ['q', 'sqs']],
        [['u', 's3'], ['s3', 'eb'], ['eb', 'ecs'], ['ecs', 'db'], ['ecs', 'q']],
      ),
    },
    {
      name: '到着を受けるキューとは別に、失敗した分のキューを描く',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['q', 'sqs'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['failed', 'sqs']],
        [['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 'ddb'], ['fn', 'failed'], ['failed', 'fn']],
      ),
    },
    {
      name: 'デッドレターキューを、別のアイコンとしてキューの先に描く',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['q', 'sqs'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['dead', 'sqs']],
        [['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 'ddb'], ['q', 'dead']],
      ),
    },
    {
      name: '処理がS3へCSVを読みに行く矢印も描く',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3', ['lifecycle']], ['q', 'sqs', ['dlq']], ['fn', 'lambda'], ['ddb', 'dynamodb']],
        [['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 's3'], ['fn', 'ddb']],
      ),
    },
    {
      name: 'APIでアップロード先のURLを渡してから、S3に置いてもらう',
      diagram: graphOf(
        [['u', 'user'], ['api', 'apigw'], ['url', 'lambda'], ['s3', 's3', ['lifecycle']], ['q', 'sqs', ['dlq']], ['fn', 'lambda'], ['ddb', 'dynamodb']],
        [['u', 'api'], ['api', 'url'], ['u', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 'ddb']],
      ),
    },
  ],
  'spa-container-api': [
    {
      name: 'ALBの代わりにAPI Gatewayを置く',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['s3', 's3'], ['api', 'apigw'], ['ecs', 'ecs', ['autoScaling']], ['db', 'rds']],
        [['u', 'cf'], ['cf', 's3'], ['cf', 'api'], ['api', 'ecs'], ['ecs', 'db']],
      ),
    },
    {
      name: 'WAFを前段に置き、DNSからたどる',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['w', 'waf'], ['cf', 'cloudfront'], ['s3', 's3'], ['alb', 'alb'], ['ecs', 'ecs', ['autoScaling']], ['db', 'aurora']],
        [['u', 'dns'], ['dns', 'w'], ['w', 'cf'], ['cf', 's3'], ['cf', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
      ),
    },
  ],
  'support-chat': [
    {
      name: 'ALBとECS、ElastiCacheでコンテナ同士に新着を伝える',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['alb', 'alb'], ['e1', 'ecs'], ['e2', 'ecs'], ['c', 'elasticache'], ['db', 'rds'], ['sns', 'sns'], ['staff', 'user']],
        [['u', 'auth'], ['u', 'alb'], ['alb', 'e1'], ['e1', 'c'], ['c', 'e2'], ['e2', 'alb'], ['alb', 'staff'], ['e1', 'db'], ['e1', 'sns'], ['sns', 'staff']],
      ),
    },
    {
      name: '利用者と担当者を1つのアイコンで描く',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['ws', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb'], ['sns', 'sns']],
        [['u', 'auth'], ['u', 'ws'], ['ws', 'fn'], ['fn', 'ws'], ['ws', 'u'], ['fn', 'ddb'], ['fn', 'sns'], ['sns', 'u']],
      ),
    },
  ],
  'tenant-documents': [
    {
      name: '署名付きURLで、ユーザーが書類用のS3と直接やり取りする',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['web', 's3'], ['api', 'apigw'], ['fn', 'lambda'], ['docs', 's3', ['versioning']], ['ddb', 'dynamodb']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['u', 'api'], ['api', 'fn'], ['fn', 'docs'], ['u', 'docs'], ['fn', 'ddb']],
      ),
    },
    {
      name: '書類もCDNから署名付きで配り、処理からCDNへ戻る矢印も描く',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['web', 's3'], ['docs', 's3', ['versioning']], ['api', 'apigw'], ['fn', 'lambda'], ['ddb', 'dynamodb']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['cf', 'docs'], ['u', 'api'], ['api', 'fn'], ['fn', 'docs'], ['fn', 'cf'], ['fn', 'ddb']],
      ),
    },
    {
      name: '会社ごとにバケットを分ける',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['web', 's3'], ['api', 'apigw'], ['fn', 'lambda'], ['a', 's3', ['versioning']], ['b', 's3', ['versioning']], ['ddb', 'dynamodb']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['u', 'api'], ['api', 'fn'], ['fn', 'a'], ['fn', 'b'], ['fn', 'ddb']],
      ),
    },
    {
      name: '入口をCDNにまとめ、ALBとECSとRDSで作る',
      diagram: graphOf(
        [['u', 'user'], ['auth', 'cognito'], ['cf', 'cloudfront'], ['web', 's3'], ['alb', 'alb'], ['ecs', 'ecs'], ['docs', 's3', ['versioning']], ['db', 'rds']],
        [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['cf', 'alb'], ['alb', 'ecs'], ['ecs', 'docs'], ['ecs', 'db']],
      ),
    },
  ],
  'multi-region-dr': [
    {
      name: 'グローバルテーブルを1つのアイコンにまとめ、ユーザーから入口への矢印も描く',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'apigw'], ['f1', 'lambda'], ['a2', 'apigw'], ['f2', 'lambda'], ['ddb', 'dynamodb', ['globalTables']]],
        [['u', 'dns'], ['dns', 'a1'], ['dns', 'a2'], ['u', 'a1'], ['a1', 'f1'], ['f1', 'ddb'], ['u', 'a2'], ['a2', 'f2'], ['f2', 'ddb']],
      ),
    },
    {
      name: 'CloudFrontを前に置き、Route 53で行き先を切り替える',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['dns', 'route53'], ['a1', 'apigw'], ['f1', 'lambda'], ['a2', 'apigw'], ['f2', 'lambda'], ['ddb', 'dynamodb', ['globalTables']]],
        [['u', 'cf'], ['cf', 'dns'], ['dns', 'a1'], ['dns', 'a2'], ['a1', 'f1'], ['a2', 'f2'], ['f1', 'ddb'], ['f2', 'ddb']],
      ),
    },
    {
      name: 'ALBからLambdaを呼び、テーブル同士の複製も矢印で描く',
      diagram: graphOf(
        [['u', 'user'], ['dns', 'route53'], ['a1', 'alb'], ['f1', 'lambda'], ['d1', 'dynamodb', ['globalTables']], ['a2', 'alb'], ['f2', 'lambda'], ['d2', 'dynamodb', ['globalTables']]],
        [['u', 'dns'], ['dns', 'a1'], ['a1', 'f1'], ['f1', 'd1'], ['dns', 'a2'], ['a2', 'f2'], ['f2', 'd2'], ['d1', 'd2'], ['d2', 'd1']],
      ),
    },
  ],
  'server-log-archive': [
    {
      name: 'CloudWatchとFirehoseの間にKinesisを挟む',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['sns', 'sns'], ['ops', 'user'], ['ks', 'kinesis'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['cw', 'ks'], ['ks', 'fh'], ['fh', 's3']],
      ),
    },
    {
      name: '通知の文面をLambdaで整えてから送る',
      diagram: graphOf(
        [['ec2', 'ec2'], ['cw', 'cloudwatch', ['alarm']], ['fn', 'lambda'], ['sns', 'sns'], ['ops', 'user'], ['fh', 'firehose'], ['s3', 's3', ['lifecycle']]],
        [['ec2', 'cw'], ['cw', 'fn'], ['fn', 'sns'], ['sns', 'ops'], ['cw', 'fh'], ['fh', 's3']],
      ),
    },
  ],
  'lottery-entry-buffer': [
    {
      name: '入力を確かめるLambdaを挟み、デッドレターキューを別のSQSとして描く',
      diagram: graphOf(
        [['u', 'user'], ['w', 'waf'], ['api', 'apigw'], ['fn', 'lambda'], ['q', 'sqs'], ['dead', 'sqs'], ['fn2', 'lambda'], ['db', 'aurora']],
        [['u', 'w'], ['w', 'api'], ['api', 'fn'], ['fn', 'q'], ['q', 'fn2'], ['q', 'dead'], ['fn2', 'db']],
      ),
    },
    {
      name: 'CloudFrontとWAFを前に置き、ALBとECSで受けて、別のECSが記録する',
      diagram: graphOf(
        [['u', 'user'], ['cf', 'cloudfront'], ['w', 'waf'], ['alb', 'alb'], ['web', 'ecs'], ['q', 'sqs', ['dlq']], ['worker', 'ecs'], ['db', 'rds']],
        [['u', 'cf'], ['cf', 'w'], ['w', 'alb'], ['alb', 'web'], ['web', 'q'], ['q', 'worker'], ['worker', 'db']],
      ),
    },
  ],
  'sales-log-sql': [
    {
      name: 'CSVをParquetに変えるGlueのジョブを足し、変えたファイルを別のS3に置く',
      diagram: graphOf(
        [['u', 'user'], ['athena', 'athena'], ['glue', 'glue'], ['raw', 's3'], ['pq', 's3']],
        [['u', 'athena'], ['athena', 'glue'], ['athena', 'pq'], ['glue', 'raw'], ['glue', 'pq']],
      ),
    },
    {
      name: '集計サービスからGlueを通してS3へ、の1本だけで描く',
      diagram: graphOf([['u', 'user'], ['athena', 'athena'], ['glue', 'glue'], ['s3', 's3']], [['u', 'athena'], ['athena', 'glue'], ['glue', 's3']]),
    },
  ],
  'spot-video-convert': [
    {
      name: '1つのバケットで、通知を受け付け用のフォルダに絞る',
      diagram: graphOf([['u', 'user'], ['s3', 's3'], ['q', 'sqs'], ['spot', 'spot']], [['u', 's3'], ['s3', 'q'], ['q', 'spot'], ['spot', 's3']]),
    },
    {
      name: '元の動画を読む矢印を、S3からスポットインスタンスへ向けて描く',
      diagram: graphOf(
        [['u', 'user'], ['in', 's3'], ['q', 'sqs'], ['spot', 'spot'], ['out', 's3']],
        [['u', 'in'], ['in', 'q'], ['q', 'spot'], ['in', 'spot'], ['spot', 'out']],
      ),
    },
    {
      name: 'S3のイベントでLambdaを動かし、Lambdaがキューに入れる',
      diagram: graphOf(
        [['u', 'user'], ['s3', 's3'], ['fn', 'lambda'], ['q', 'sqs'], ['spot', 'spot']],
        [['u', 's3'], ['s3', 'fn'], ['fn', 'q'], ['q', 'spot'], ['spot', 's3']],
      ),
    },
  ],
};

const cases = PROBLEMS.map((p) => [p.id, p] as const);

describe('問題データ', () => {
  it('問題は21問以上', () => {
    expect(PROBLEMS.length).toBeGreaterThanOrEqual(21);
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

  // ネットワークを考えさせるか、決めてあるものとして示すか。どちらでもないと、VPCの中か外かが分からないまま描くことになる
  it.each(cases)('%s: VPCの中に置くサービスを使うなら、前提のネットワークを示すか、枠を描いてもらう', (_, p) => {
    const inVpc: NodeSelector = { anyOf: ['alb', 'ec2', 'spot', 'ecs', 'rds', 'aurora', 'elasticache', 'redshift'].map((service) => ({ service })) };
    const needed = p.modelAnswer.nodes.some((n) => matches(n, inVpc));
    const drawn = p.palette.includes('vpc');
    if (needed) expect(Boolean(p.network) !== drawn).toBe(true);
    if (!p.network) return;
    // 文と図の両方で示す。枠は模範解答とずれていない
    const frames = framesOf(p.network.nodes);
    const premise = p.requirements.filter((r) => r.startsWith('前提：'));
    expect(premise.length).toBeGreaterThan(0);
    expect(premise.every((r) => r.slice('前提：'.length).trim().length > 0)).toBe(true);
    expect(p.requirements.slice(-premise.length)).toEqual(premise);
    for (const [id, name] of [['nat', 'NATゲートウェイ'], ['igw', 'インターネットゲートウェイ']] as const) {
      expect(p.network.nodes.some((n) => n.serviceId === id)).toBe(premise.some((r) => r.includes(name)));
    }
    expect(frames.length).toBeGreaterThan(0);
    for (const n of p.network.nodes) expect(findService(n.serviceId)).toBeDefined();
    const placeOf = (id: string) => {
      const at = frameAround({ nodes: p.network!.nodes }, p.modelAnswer.nodes.find((n) => n.id === id)!);
      return at?.serviceId ?? '外';
    };
    if (!frames.some((f) => f.serviceId === 'vpc')) return;
    for (const n of p.modelAnswer.nodes) {
      const want = n.serviceId === 'alb' ? ['public-subnet'] : matches(n, inVpc) ? ['private-subnet'] : n.serviceId === 'lambda' ? ['private-subnet', '外'] : ['外'];
      expect([n.id, want.includes(placeOf(n.id))]).toEqual([n.id, true]);
      // 前提のアイコンに重ならない
      for (const g of p.network.nodes.filter((g) => !isFrame(g))) expect([n.id, g.id, isInside(g, n) || isInside(n, g)]).toEqual([n.id, g.id, false]);
    }
  });

  it.each(cases.filter(([, p]) => p.network))('%s: 前提の枠だけでは点にならず、置いた場所で点が変わらない', (_, p) => {
    const given: Diagram = { nodes: p.network!.nodes, edges: [] };
    expect(scoreProblem(given, p).passed).toBe(0);
    const far = { ...p.modelAnswer, nodes: p.modelAnswer.nodes.map((n) => ({ ...n, x: n.x + 5000 })) };
    expect(scoreProblem(far, p).score).toBe(100);
  });

  it.each(cases)('%s: 白紙と、矢印を引いていない図は0点', (_, p) => {
    const options = (id: string) => findService(id)!.options.map((o) => o.id);
    const placed: Diagram[] = [
      graphOf([], []),
      graphOf(p.palette.map((id) => [id, id, options(id)]), []),
      { ...p.modelAnswer, edges: [] },
    ];
    for (const d of placed) expect(scoreProblem(d, p).results.filter((x) => x.passed).map((x) => x.id)).toEqual([]);
  });

  it.each(cases)('%s: 「してはいけない」の項目は、その相手を描かないと合格しない', (_, p) => {
    for (const c of p.checks) {
      const parts = c.rule.type === 'allOf' ? c.rule.rules : [c.rule];
      for (const r of parts) {
        if (r.type !== 'mustPass' && r.type !== 'noDirectEdge') continue;
        // 使わないのが正解のもの（インターネットへの出入口など）は、模範解答に無い。白紙で点にならないことは、上のテストで見ている
        if (!p.modelAnswer.nodes.some((n) => matches(n, r.to))) continue;
        const nodes = p.modelAnswer.nodes.filter((n) => !matches(n, r.to));
        expect([c.id, evaluateRule({ ...p.modelAnswer, nodes }, c.rule)]).toEqual([c.id, false]);
      }
    }
  });

  // 満点の図に間違った矢印を機械で足す。1問ずつ手で書く BROKEN では、書き忘れた間違いに気づけないため
  const stillPerfect = (id: string, p: Problem, entry: NodeSelector, target: NodeSelector) =>
    [p.modelAnswer, ...ALTERNATIVES[id]!.map((a) => a.diagram)].flatMap((d) =>
      d.nodes
        .filter((n) => matches(n, entry))
        .flatMap((from) => d.nodes.filter((n) => matches(n, target)).map((to) => ({ from, to })))
        .filter(({ from, to }) => scoreProblem({ ...d, edges: [...d.edges, { id: 'wrong', from: from.id, to: to.id }] }, p).score === 100)
        .map(({ from, to }) => `${from.serviceId}→${to.serviceId}`),
    );

  // APIサービスは入れない。API Gateway は、処理を挟まずに DynamoDB を直接呼べるため（「処理を通す」要件があるお題は、BROKEN で見ている）
  it.each(cases)('%s: 利用者・機器・ロードバランサー・CDN・DNS・WAF・認証をDBやキャッシュへ直接つなぐと、満点にならない', (id, p) => {
    const entry: NodeSelector = { anyOf: [{ role: 'client' }, { role: 'device' }, { role: 'load-balancer' }, { role: 'cdn' }, { role: 'dns' }, { role: 'waf' }, { role: 'auth' }] };
    expect(stillPerfect(id, p, entry, { anyOf: [{ role: 'database' }, { role: 'in-memory-cache' }] })).toEqual([]);
  });

  // 認証は入れない。ログインの情報をアプリへ渡す向きに描くことがあるため。
  // 花火大会のお題を除くのは、ロードバランサーでの振り分けを要件にしていないため（サーバーレスで受けるのが模範解答）
  const balanced = cases.filter(([id, p]) => (p.network || p.palette.includes('vpc')) && p.palette.includes('alb') && id !== 'lottery-entry-buffer');
  it.each(balanced)('%s: ロードバランサーを通らずにサーバーへ直接つなぐと、満点にならない', (id, p) => {
    const entry: NodeSelector = { anyOf: [{ role: 'client' }, { role: 'cdn' }, { role: 'dns' }, { role: 'waf' }, { role: 'site-link' }, { role: 'internet-gateway' }] };
    expect(stillPerfect(id, p, entry, { anyOf: [{ service: 'ec2' }, { role: 'container' }] })).toEqual([]);
  });

  it.each(cases)('%s: 全部のアイコンを全部つないだ図は、満点にならない', (_, p) => {
    const nodes = p.palette.map((id): [string, string, string[]] => [id, id, findService(id)!.options.map((o) => o.id)]);
    const edges = p.palette.flatMap((from) => p.palette.filter((to) => to !== from).map((to): [string, string] => [from, to]));
    expect(scoreProblem(graphOf(nodes, edges), p).score).toBeLessThan(100);
  });

  it.each(['ec-three-tier', 'news-read-heavy'])('%s: Webサーバーの代わりにLambdaを描いた人に、設定が無いことと直し方を伝える', (id) => {
    const p = findProblem(id)!;
    const nodes = p.modelAnswer.nodes.map((n) => (n.serviceId === 'ec2' ? { ...n, serviceId: 'lambda', options: {} } : n));
    const failed = scoreProblem({ ...p.modelAnswer, nodes }, p).results.filter((r) => !r.passed);
    expect(failed.length).toBeGreaterThan(0);
    for (const r of failed) expect(r.hint).toMatch(/Lambda.*EC2/);
  });

  it.each(cases)('%s: 項目と理由に、初心者に伝わりにくい「コンピュート」を使わない', (_, p) => {
    for (const c of p.checks) expect(c.label + c.hint).not.toContain('コンピュート');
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

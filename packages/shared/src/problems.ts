import { buildDiagram as diagram } from './build';
import type { Problem } from './types';

export const PROBLEMS: Problem[] = [
  {
    id: 'static-site',
    title: '企業の静的Webサイト',
    difficulty: 1,
    scenario: '中小企業のコーポレートサイトをAWSでホスティングしたい。中身はHTML・CSS・画像だけの静的サイトで、更新は月に数回。',
    requirements: [
      '独自ドメイン（www.example.co.jp）で公開する',
      '海外からのアクセスも速く表示したい',
      'サーバーの運用はしたくない、コストは最小限に',
      '誤ってファイルを上書き・削除しても元に戻せるようにしたい',
    ],
    palette: ['user', 'route53', 'cloudfront', 'waf', 's3', 'alb', 'ec2', 'elasticache'],
    checks: [
      { id: 'dns', label: 'DNSで独自ドメインを名前解決している', hint: 'ユーザーからDNSサービスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'dns' } } },
      { id: 'hosting', label: '静的ファイルをサーバーレスに配信している', hint: '静的ホスティングできるストレージまで経路がつながっていません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'static-hosting' } } },
      { id: 'cdn', label: 'CDNを経由して配信している（海外からも高速）', hint: 'ユーザーとストレージの間にCDNがありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'static-hosting' }, via: [{ role: 'cdn' }] } },
      { id: 'no-direct', label: 'ストレージを直接公開していない', hint: 'ユーザーからストレージへ直接アクセスしています。CDN経由にしましょう', rule: { type: 'noDirectEdge', from: { role: 'client' }, to: { role: 'object-storage' } } },
      { id: 'versioning', label: '誤削除・上書きから復旧できる', hint: 'ストレージのバージョニングが有効になっていません', rule: { type: 'option', target: { role: 'object-storage' }, option: 'versioning', from: { role: 'client' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 40, 160],
        ['dns', 'route53', 240, 40],
        ['cf', 'cloudfront', 240, 160],
        ['s3', 's3', 460, 160, ['versioning']],
      ],
      [['u', 'dns'], ['u', 'cf'], ['cf', 's3']],
    ),
    modelAnswerNote: 'S3を直接公開せず、CloudFrontのOAC経由でのみ読めるようにするのが定番です。WAFを前段に置くのもアリ。',
  },
  {
    id: 'ec-three-tier',
    title: 'ECサイトの3層構成',
    difficulty: 2,
    scenario: 'アパレルのECサイトをオンプレからAWSへ移行する。セール時はアクセスが平常時の10倍になる。',
    requirements: [
      'Webサーバーは複数台で負荷分散し、アクセス増に合わせて自動で台数を増減したい',
      'AZ障害が起きてもサービスを継続したい',
      '注文データはリレーショナルDBで管理し、DB障害時も自動で切り替えたい',
      '商品一覧ページの応答を速くしたい',
      'DBはインターネットから直接触れないようにしたい',
    ],
    palette: ['user', 'route53', 'cloudfront', 'alb', 'ec2', 'ecs', 'lambda', 'rds', 'aurora', 'dynamodb', 'elasticache', 's3'],
    checks: [
      { id: 'lb', label: 'ロードバランサー経由でWebサーバーへ振り分けている', hint: 'ユーザー→ロードバランサー→コンピュートの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'load-balancer' }] } },
      { id: 'autoscaling', label: 'アクセス増に合わせて自動スケールする', hint: 'コンピュートにAuto Scalingが設定されていません', rule: { type: 'option', target: { role: 'compute' }, option: 'autoScaling', from: { role: 'client' } } },
      { id: 'compute-az', label: 'Webサーバーを複数AZに配置している', hint: 'コンピュートがマルチAZ配置になっていません', rule: { type: 'option', target: { role: 'compute' }, option: 'multiAz', from: { role: 'client' } } },
      { id: 'rdb', label: 'アプリからリレーショナルDBへ接続している', hint: 'コンピュートからRDBへの経路がありません', rule: { type: 'path', from: { role: 'compute' }, to: { role: 'rdb' } } },
      { id: 'db-az', label: 'DB障害時に自動フェイルオーバーできる', hint: 'RDBのマルチAZが有効になっていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'multiAz', from: { role: 'client' } } },
      {
        id: 'cache',
        label: 'キャッシュ層で応答を速くしている',
        hint: 'キャッシュ層が経路上にありません（ユーザーとアプリの間のCDN、またはアプリから使うインメモリキャッシュ）',
        rule: {
          type: 'anyOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'cache' }] },
            { type: 'path', from: { role: 'compute' }, to: { role: 'in-memory-cache' } },
          ],
        },
      },
      { id: 'db-private', label: 'DBにユーザーから直接アクセスさせていない', hint: 'ユーザーからDBへ直接矢印が引かれています', rule: { type: 'noDirectEdge', from: { role: 'client' }, to: { role: 'database' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 200, 40],
        ['alb', 'alb', 200, 180, ['multiAz']],
        ['ec2', 'ec2', 380, 180, ['autoScaling', 'multiAz']],
        ['cache', 'elasticache', 560, 80, ['multiAz']],
        ['db', 'aurora', 560, 260, ['multiAz', 'readReplica']],
      ],
      [['u', 'dns'], ['u', 'alb'], ['alb', 'ec2'], ['ec2', 'cache'], ['ec2', 'db']],
    ),
    modelAnswerNote: 'ElastiCacheの代わりにCloudFrontで商品一覧をキャッシュしてもOK。DBはプライベートサブネットに置きます。',
  },
  {
    id: 'serverless-image-api',
    title: 'スマホアプリの画像投稿API',
    difficulty: 2,
    scenario: '写真共有アプリのバックエンドAPIを作る。利用者数の予測がつかず、夜間はほぼアクセスが無い。',
    requirements: [
      'ログインしたユーザーだけがAPIを使える',
      'サーバーは管理したくない、使った分だけ払いたい',
      'アップロードされた画像を保存する',
      'サムネイル生成は重いので、APIの応答とは切り離して非同期で処理したい',
      '非同期処理に失敗したメッセージは後から調査できるよう残したい',
      '投稿のメタデータは大量アクセスでも安定して読み書きしたい',
    ],
    palette: ['user', 'cognito', 'apigw', 'alb', 'lambda', 'ec2', 'dynamodb', 'rds', 's3', 'sqs', 'sns', 'cloudwatch'],
    checks: [
      { id: 'auth', label: '認証サービスでログインしている', hint: 'ユーザーから認証サービスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'auth' } } },
      { id: 'api', label: 'APIの入口をマネージドなAPIサービスにしている', hint: 'ユーザー→APIサービス→サーバーレスの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'serverless' }, via: [{ role: 'api' }] } },
      { id: 'storage', label: '画像をオブジェクトストレージに保存している', hint: 'コンピュートからオブジェクトストレージへの経路がありません', rule: { type: 'path', from: { role: 'compute' }, to: { role: 'object-storage' } } },
      { id: 'async', label: 'キューを挟んで非同期処理している', hint: 'キューを経由して別の処理に渡す経路がありません', rule: { type: 'path', from: { role: 'compute' }, to: { role: 'compute' }, via: [{ role: 'queue' }] } },
      { id: 'dlq', label: '失敗したメッセージを退避している', hint: 'キューにデッドレターキューが設定されていません', rule: { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'client' } } },
      { id: 'nosql', label: 'メタデータをスケールしやすいNoSQLに保存している', hint: 'コンピュートからNoSQLデータベースへの経路がありません', rule: { type: 'path', from: { role: 'compute' }, to: { role: 'nosql' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['auth', 'cognito', 200, 40],
        ['api', 'apigw', 200, 180, ['throttling']],
        ['fn', 'lambda', 380, 180],
        ['s3', 's3', 560, 40, ['versioning']],
        ['ddb', 'dynamodb', 560, 180, ['pitr']],
        ['q', 'sqs', 380, 320, ['dlq']],
        ['worker', 'lambda', 560, 320],
      ],
      [['u', 'auth'], ['u', 'api'], ['api', 'fn'], ['fn', 's3'], ['fn', 'ddb'], ['fn', 'q'], ['q', 'worker'], ['worker', 's3']],
    ),
    modelAnswerNote: 'S3のイベント通知→SQS→Lambda でも同じ非同期構成になります。API GatewayのオーソライザーにCognitoを設定します。',
  },
];

/** Map なので "constructor" / "__proto__" などには反応しない */
const PROBLEM_BY_ID = new Map(PROBLEMS.map((p) => [p.id, p]));

export function findProblem(id: unknown): Problem | undefined {
  return typeof id === 'string' ? PROBLEM_BY_ID.get(id) : undefined;
}

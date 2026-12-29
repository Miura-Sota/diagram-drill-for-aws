import { buildDiagram } from './build';
import { matches } from './scoring';
import { SERVICES } from './services';
import type { Check, CheckRule, NodeSelector, Problem, ServiceDef } from './types';

// 利用者が自分で作るお題。採点の項目は自由に書けないので、下の一覧から選んでもらう

export interface CustomProblem {
  id: string;
  title: string;
  /** 状況の説明。空でもよい */
  scenario: string;
  requirements: string[];
  /** 使うサービスのID */
  palette: string[];
  /** CUSTOM_CHECKS の id */
  checks: string[];
}

export const CUSTOM_LIMITS = { title: 60, scenario: 400, requirementsText: 1000, requirements: 10 } as const;
/** 1人が保存できる数 */
export const CUSTOM_MAX = 50;
/** アカウントに保存できる1問の大きさ。画面の文字数の上限まで日本語で書いても収まる */
export const CUSTOM_MAX_BYTES = 6 * 1024;

/** 描いて採点するのに要る部分。自分のお題には、難易度・模範解答・理由の質問がない */
export type PracticeProblem = Pick<Problem, 'id' | 'title' | 'scenario' | 'requirements' | 'palette' | 'checks'>;

const CLIENT = { role: 'client' } as const satisfies NodeSelector;
const COMPUTE = { role: 'compute' } as const satisfies NodeSelector;
const STORAGE = { role: 'object-storage' } as const satisfies NodeSelector;
/** 処理の始まり。利用者のほか、機器からの送信や、時刻・出来事での起動も認める */
const ENTRY = { anyOf: [CLIENT, { role: 'device' }, { role: 'event-bus' }] } as const satisfies NodeSelector;
const PUBLISHER = { anyOf: [{ role: 'pubsub' }, { role: 'event-bus' }] } as const satisfies NodeSelector;
/** WAFで守る先。画面のファイルだけのサイトでも使えるようにする */
const PROTECTED = { anyOf: [COMPUTE, { role: 'static-hosting' }] } as const satisfies NodeSelector;

const ON_PREMISES = { role: 'on-premises' } as const satisfies NodeSelector;
/** 社内。社員（ユーザー）と、社内のサーバーのどちらで描いてもよい */
const OFFICE = { anyOf: [CLIENT, ON_PREMISES] } as const satisfies NodeSelector;
const SITE_LINK = { role: 'site-link' } as const satisfies NodeSelector;
/** ネットワークや分析の項目での処理の始まり。ENTRY に社内のサーバーを足したもの（ENTRY を変えると、前からある項目の採点が変わる） */
const START = { anyOf: [ENTRY, ON_PREMISES] } as const satisfies NodeSelector;
/** サブネットに置くサーバー。Lambda は、ふつう VPC の外で動くので入れない */
const SERVER = { anyOf: [{ service: 'ec2' }, { role: 'spot' }, { role: 'container' }] } as const satisfies NodeSelector;
const IGW = { role: 'internet-gateway' } as const satisfies NodeSelector;
const NAT = { role: 'nat' } as const satisfies NodeSelector;
const VPC = { role: 'vpc' } as const satisfies NodeSelector;
const PUBLIC = { role: 'public-subnet' } as const satisfies NodeSelector;
const PRIVATE = { role: 'private-subnet' } as const satisfies NodeSelector;
/** VPC の外にあり、VPCエンドポイントでつなげるサービス。監視は、サーバーから直接の矢印で描く人が多いので入れない */
const OUTSIDE_VPC = {
  anyOf: [STORAGE, { role: 'nosql' }, { role: 'queue' }, { role: 'pubsub' }, { role: 'stream' }, { role: 'secret-store' }, { role: 'encryption-key' }],
} as const satisfies NodeSelector;
const WAREHOUSE = { role: 'data-warehouse' } as const satisfies NodeSelector;
/** 社内やほかのVPCからつなぐ先 */
const INSIDE = { anyOf: [{ role: 'load-balancer' }, COMPUTE, { role: 'database' }, WAREHOUSE] } as const satisfies NodeSelector;
const DATA_STORE = { anyOf: [STORAGE, { role: 'database' }, WAREHOUSE] } as const satisfies NodeSelector;
const STREAMS = { anyOf: [{ role: 'stream' }, { role: 'stream-delivery' }] } as const satisfies NodeSelector;
const ETL = { role: 'etl' } as const satisfies NodeSelector;
const QUERY = { role: 'query' } as const satisfies NodeSelector;

const path = (from: NodeSelector, ...rest: NodeSelector[]): CheckRule => ({ type: 'path', from, via: rest.slice(0, -1), to: rest[rest.length - 1] });
const option = (target: NodeSelector, id: string): CheckRule => ({ type: 'option', target, option: id, from: ENTRY });
const placed = (target: NodeSelector, place: NodeSelector | 'outside', from?: NodeSelector): CheckRule => ({ type: 'placed', target, in: place, from });
/** 迂回路が無いことに加えて、through を通る経路があることも見る */
const only = (from: NodeSelector, through: NodeSelector, to: NodeSelector): CheckRule => ({
  type: 'allOf',
  rules: [path(from, through, to), { type: 'mustPass', from, to, through }],
});

/**
 * 自分のお題で選べる採点項目。ID は保存したお題が参照するので、公開後は変えない・消さない。
 * 1つだけ選ばれても白紙が合格しないよう、どの項目も「つながっていること」を含める
 */
export const CUSTOM_CHECKS: { group: string; checks: Check[] }[] = [
  {
    group: '入口と配信',
    checks: [
      { id: 'dns', label: '利用者がDNSで行き先を調べている', hint: 'ユーザーからDNSサービスへの経路がありません', rule: path(CLIENT, { role: 'dns' }) },
      { id: 'cdn', label: '画面や画像のファイルをCDN経由で配信している', hint: 'ユーザー→CDN→オブジェクトストレージの経路がありません', rule: path(CLIENT, { role: 'cdn' }, STORAGE) },
      {
        id: 'no-public-storage',
        label: 'ストレージを利用者に直接公開していない',
        hint: 'ユーザーからストレージへ直接つながっているか、CDNかアプリを通る経路がありません',
        rule: { type: 'allOf', rules: [path(CLIENT, { anyOf: [{ role: 'cdn' }, COMPUTE] }, STORAGE), { type: 'noDirectEdge', from: CLIENT, to: STORAGE }] },
      },
      { id: 'waf', label: 'WAFを通してからアプリやファイルに届けている', hint: 'ユーザー→WAF→アプリ（またはファイルの置き場所）の経路がありません', rule: path(CLIENT, { role: 'waf' }, PROTECTED) },
      { id: 'waf-only', label: 'WAFを迂回する経路が無い', hint: 'WAFを通らずにアプリやファイルへ届く経路があるか、WAFからの経路がありません', rule: only(CLIENT, { role: 'waf' }, PROTECTED) },
      { id: 'auth', label: '認証サービスでログインしている', hint: 'ユーザーから認証サービスへの経路がありません', rule: path(CLIENT, { role: 'auth' }) },
    ],
  },
  {
    group: 'アプリの処理',
    checks: [
      { id: 'lb', label: 'ロードバランサーからアプリへ振り分けている', hint: 'ユーザー→ロードバランサー→アプリ（EC2など）の経路がありません', rule: path(CLIENT, { role: 'load-balancer' }, COMPUTE) },
      { id: 'lb-only', label: 'アプリへはロードバランサー経由でしか届かない', hint: 'ロードバランサーを通らずにアプリへ届く経路があるか、ロードバランサーからの経路がありません', rule: only(CLIENT, { role: 'load-balancer' }, COMPUTE) },
      { id: 'api', label: 'APIサービスを通して処理を呼んでいる', hint: 'ユーザー→APIサービス→処理（LambdaやEC2など）の経路がありません', rule: path(CLIENT, { role: 'api' }, COMPUTE) },
      { id: 'throttling', label: 'APIの呼びすぎを制限している', hint: 'APIサービスのスロットリングが有効になっていません', rule: option({ role: 'api' }, 'throttling') },
      { id: 'managed', label: 'サーバーを管理しない方法で処理を動かしている', hint: '入口からサーバーレスかコンテナの処理への経路がありません', rule: path(ENTRY, { anyOf: [{ role: 'serverless' }, { role: 'container' }] }) },
      { id: 'autoscaling', label: 'アクセスに合わせて台数を自動で増減する', hint: 'アプリ（EC2など）にAuto Scalingが設定されていません', rule: option(COMPUTE, 'autoScaling') },
      { id: 'compute-az', label: 'アプリを複数AZに配置している', hint: 'アプリ（EC2など）がマルチAZ配置になっていません', rule: option(COMPUTE, 'multiAz') },
      { id: 'spot', label: '処理をスポットインスタンスで動かして、費用を下げている', hint: '入口からスポットインスタンスへの経路がありません', rule: path(START, { role: 'spot' }) },
    ],
  },
  {
    group: 'データの保存',
    checks: [
      { id: 'rdb', label: 'アプリからリレーショナルDBへ接続している', hint: '入口からアプリ（EC2など）を経由してRDBへ届く経路がありません', rule: path(ENTRY, COMPUTE, { role: 'rdb' }) },
      { id: 'nosql', label: 'アプリからNoSQLへ接続している', hint: '入口からアプリ（EC2など）を経由してNoSQLデータベースへ届く経路がありません', rule: path(ENTRY, COMPUTE, { role: 'nosql' }) },
      { id: 'db-private', label: 'DBにはアプリを通してしかアクセスできない', hint: 'アプリ（EC2など）を通らずにDBへ届く経路があるか、アプリからDBへの経路がありません', rule: only(ENTRY, COMPUTE, { role: 'database' }) },
      { id: 'db-az', label: 'DB障害時に自動で切り替わる', hint: 'RDBのマルチAZが有効になっていません', rule: option({ role: 'rdb' }, 'multiAz') },
      { id: 'replica', label: '読み込みをDBの複製に逃がしている', hint: 'RDBにリードレプリカが設定されていません', rule: option({ role: 'rdb' }, 'readReplica') },
      {
        id: 'db-backup',
        label: 'DBを前の状態に戻せる',
        hint: 'RDBの自動バックアップか、DynamoDBのポイントインタイムリカバリが有効になっていません',
        rule: { type: 'anyOf', rules: [option({ role: 'rdb' }, 'backup'), option({ role: 'nosql' }, 'pitr')] },
      },
      { id: 'cache', label: 'よく読むデータをメモリにキャッシュしている', hint: '入口からアプリ（EC2など）を経由してインメモリキャッシュへ届く経路がありません', rule: path(ENTRY, COMPUTE, { role: 'in-memory-cache' }) },
      {
        id: 'storage',
        label: 'ファイルやデータをオブジェクトストレージに保存している',
        hint: '入口から処理（または配信ストリーム）を経由してオブジェクトストレージへ届く経路がありません',
        rule: path(ENTRY, { anyOf: [COMPUTE, { role: 'stream-delivery' }] }, STORAGE),
      },
      { id: 'versioning', label: 'ファイルの誤削除・上書きから戻せる', hint: 'オブジェクトストレージのバージョニングが有効になっていません', rule: option(STORAGE, 'versioning') },
      { id: 'lifecycle', label: '古いファイルを自動で安い保管先に移す・消す', hint: 'オブジェクトストレージにライフサイクルルールが設定されていません', rule: option(STORAGE, 'lifecycle') },
    ],
  },
  {
    group: '連携・通知・監視',
    checks: [
      { id: 'queue', label: 'キューを挟んで非同期に処理している', hint: '入口→キュー→処理（LambdaやEC2など）の経路がありません', rule: path(ENTRY, { role: 'queue' }, COMPUTE) },
      {
        id: 'dlq',
        label: '失敗したメッセージを退避している',
        hint: 'デッドレターキューの無いキューがあります。すべてのキューに、設定で付けるか、専用のキューを別のアイコンで描いてつなぎましょう',
        rule: { type: 'option', target: { role: 'queue' }, option: 'dlq', from: ENTRY, all: true, asIcon: true },
      },
      {
        id: 'fanout',
        label: '1つの出来事を2つ以上のキューに配っている',
        hint: '通知サービス（イベントバス）から届くキューが2つ以上ありません。後の処理ごとにキューを分けましょう。別のキューの先にあるキューやデッドレターキューは数えません',
        // 後の処理からキューへ送り直す矢印があっても、通知サービスから届いていれば数える
        rule: { type: 'allOf', rules: [path(ENTRY, PUBLISHER, { role: 'queue' }), { type: 'reachableCount', from: PUBLISHER, target: { role: 'queue' }, min: 2, stopAt: { role: 'queue' } }] },
      },
      { id: 'schedule', label: '決まった時刻や出来事をきっかけに処理を動かしている', hint: 'イベントバス（スケジューラー）から処理（LambdaやEC2など）への経路がありません', rule: path({ role: 'event-bus' }, COMPUTE) },
      { id: 'stream', label: '大量のデータをストリームで受け付けている', hint: 'ユーザーかデバイスからストリーミングサービスへの経路がありません', rule: path({ anyOf: [CLIENT, { role: 'device' }] }, { role: 'stream' }) },
      {
        id: 'notify',
        label: '担当者へ通知している',
        hint: '通知サービスから担当者への経路がありません。担当者のユーザーを、利用者とは別に置いてつなぎましょう',
        rule: path(ENTRY, { role: 'pubsub' }, CLIENT),
      },
      { id: 'monitor', label: '処理のエラーを監視している', hint: '入口から処理（LambdaやEC2など）を経由して監視サービスへ届く経路がありません', rule: path(ENTRY, COMPUTE, { role: 'monitoring' }) },
      { id: 'alarm', label: '異常が起きたらアラームが鳴る', hint: '監視サービスにアラームが設定されていません', rule: option({ role: 'monitoring' }, 'alarm') },
    ],
  },
  {
    group: 'ネットワーク',
    checks: [
      {
        id: 'region',
        label: 'リージョンの中にVPCを作っている',
        hint: 'リージョンの枠の中に、VPCの枠が必要です。処理（EC2など）をVPCの中に置き、入口から矢印もつなぎましょう',
        rule: { type: 'allOf', rules: [{ type: 'sameVpc', from: START, target: COMPUTE, with: [] }, placed(VPC, { role: 'region' })] },
      },
      {
        id: 'subnets',
        label: 'VPCの中を、パブリックとプライベートのサブネットに分けている',
        hint: 'VPCの枠の中に、パブリックサブネットとプライベートサブネットの両方の枠が必要です。処理（EC2など）も同じVPCの中に置き、入口から矢印もつなぎましょう',
        rule: { type: 'allOf', rules: [{ type: 'sameVpc', from: START, target: COMPUTE, with: [PUBLIC, PRIVATE] }, placed(PUBLIC, VPC), placed(PRIVATE, VPC)] },
      },
      {
        id: 'igw',
        label: 'インターネットからサーバーへ、インターネットゲートウェイを通して届けている',
        hint: 'ユーザー→インターネットゲートウェイ→ロードバランサーやサーバー（EC2など）の経路がないか、通らずに届く経路があります',
        rule: {
          type: 'allOf',
          rules: [
            path(CLIENT, IGW, { anyOf: [{ role: 'load-balancer' }, SERVER] }),
            // 社内からの接続と、API Gateway からVPCの中への接続は、インターネットゲートウェイを通らない
            { type: 'mustPass', from: CLIENT, to: { anyOf: [{ role: 'load-balancer' }, SERVER] }, through: { anyOf: [IGW, SITE_LINK, { role: 'api' }] } },
          ],
        },
      },
      { id: 'lb-public', label: 'ロードバランサーをパブリックサブネットに置いている', hint: 'パブリックサブネットの枠の外に、ロードバランサーがあります', rule: placed({ role: 'load-balancer' }, PUBLIC, CLIENT) },
      { id: 'server-private', label: 'サーバー（EC2・ECS）をプライベートサブネットに置いている', hint: 'プライベートサブネットの枠の外に、サーバー（EC2やECS）があります', rule: placed(SERVER, PRIVATE, START) },
      {
        id: 'db-subnet',
        label: 'VPCの中で動くDBやキャッシュを、プライベートサブネットに置いている',
        hint: 'プライベートサブネットの枠の外に、DB（RDS・Aurora・Redshift）かElastiCacheがあります',
        rule: placed({ anyOf: [{ role: 'rdb' }, WAREHOUSE, { role: 'in-memory-cache' }] }, PRIVATE, START),
      },
      {
        id: 'outside-vpc',
        label: 'S3やDynamoDBを、VPCの外に置いている',
        hint: 'S3とDynamoDBは、VPCの中には作れないサービスです。サーバー（EC2やECS）をVPCの枠の中に、S3やDynamoDBを枠の外に置きましょう',
        rule: { type: 'allOf', rules: [placed(SERVER, { anyOf: [VPC, PUBLIC, PRIVATE] }, START), placed({ anyOf: [STORAGE, { role: 'nosql' }] }, 'outside', START)] },
      },
      {
        id: 'nat',
        label: '処理から外への通信を、NATゲートウェイに通している',
        hint: '処理（EC2など）→NATゲートウェイ→インターネットゲートウェイの順につなぎましょう。処理やDBから、インターネットゲートウェイへ直接はつなぎません',
        rule: { type: 'allOf', rules: [path(START, COMPUTE, NAT, IGW), { type: 'noDirectEdge', from: { anyOf: [COMPUTE, { role: 'database' }] }, to: IGW }] },
      },
      {
        id: 'nat-place',
        label: 'NATゲートウェイを、インターネットに出られる場所に置いている',
        hint: 'NATゲートウェイは、パブリックサブネットの中に置きましょう。プライベートサブネットやVPCの外からは、インターネットへ中継できません',
        // サブネットに置かないリージョナルNATゲートウェイは、VPCの枠のすぐ中に描く
        rule: placed(NAT, { anyOf: [PUBLIC, VPC] }, START),
      },
      {
        id: 'endpoint',
        label: 'サーバーからS3などへの通信を、VPCエンドポイントに通している',
        hint: 'サーバー（EC2やECS）→VPCエンドポイント→S3など（VPCの外のサービス）の順につなぎましょう。サーバーやNATゲートウェイからの直接の矢印は外します',
        // 経路と、禁止する直接の矢印で、同じ SERVER を見る
        rule: { type: 'allOf', rules: [path(START, SERVER, { role: 'vpc-endpoint' }, OUTSIDE_VPC), { type: 'noDirectEdge', from: { anyOf: [SERVER, NAT, IGW] }, to: OUTSIDE_VPC }] },
      },
    ],
  },
  {
    group: '社内との接続',
    checks: [
      {
        id: 'site-link',
        label: '社内とAWSを、VPNか専用線でつないでいる',
        hint: '社内（ユーザーか社内のサーバー）とAWSの間に、VPNかDirect Connectを通る経路がありません',
        rule: {
          type: 'anyOf',
          rules: [
            path(OFFICE, SITE_LINK, { anyOf: [INSIDE, STORAGE, { role: 'data-transfer' }] }),
            // AWS の処理から、社内のサーバーを呼ぶ向き
            path(ENTRY, COMPUTE, SITE_LINK, ON_PREMISES),
          ],
        },
      },
      { id: 'site-link-only', label: '社内のVPNか専用線を通さずに、サーバーやDBへ届く経路が無い', hint: 'VPNやDirect Connectを通らずにサーバーやDBへ届く経路があるか、VPNやDirect Connectからの経路がありません', rule: only(OFFICE, SITE_LINK, INSIDE) },
      {
        id: 'transit',
        label: '社内やほかのVPCとの接続を、Transit Gatewayにまとめている',
        hint: 'VPNやDirect Connect（または別のVPCの処理）→Transit Gateway→サーバーやDBの経路がないか、Transit Gatewayを通らない接続があります',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'anyOf', rules: [path(OFFICE, SITE_LINK, { role: 'transit-gateway' }, INSIDE), path(START, COMPUTE, { role: 'transit-gateway' }, INSIDE)] },
            { type: 'noDirectEdge', from: SITE_LINK, to: INSIDE },
            { type: 'noBypass', from: { anyOf: [COMPUTE, { role: 'load-balancer' }] }, to: INSIDE, through: { role: 'transit-gateway' } },
          ],
        },
      },
      { id: 'data-transfer', label: '社内のファイルを、DataSyncでAWSへ移している', hint: '社内のサーバー→DataSync→オブジェクトストレージ（S3）の経路がありません', rule: path(ON_PREMISES, { role: 'data-transfer' }, STORAGE) },
    ],
  },
  {
    group: '鍵とパスワード',
    checks: [
      { id: 'secrets', label: 'DBのパスワードなどを、Secrets Managerから受け取っている', hint: '入口から処理（LambdaやEC2など）を経由してSecrets Managerへ届く経路がありません', rule: path(START, { anyOf: [COMPUTE, ETL] }, { role: 'secret-store' }) },
      {
        id: 'encryption-key',
        label: 'データの暗号化に、KMSの鍵を使っている',
        hint: 'データの置き場所（S3やDBなど）か処理（LambdaやEC2など）から、KMSへの経路がありません。入口からもつなぎましょう',
        rule: path(START, { anyOf: [DATA_STORE, COMPUTE, { role: 'secret-store' }, { role: 'queue' }, STREAMS] }, { role: 'encryption-key' }),
      },
    ],
  },
  {
    group: 'データの分析',
    checks: [
      {
        id: 'etl',
        label: 'データをGlueで変換して保存している',
        hint: 'Glueへの矢印（元のデータや起動のきっかけから）と、Glueから保存先（S3やRedshiftなど）への矢印の、両方が必要です',
        // 1つのS3から読んで同じS3に書く図も認める
        rule: { type: 'joined', target: ETL, links: [{ from: { anyOf: [START, DATA_STORE, STREAMS] } }, { to: DATA_STORE }] },
      },
      {
        id: 'query',
        label: 'S3のデータを、Athenaで検索している',
        hint: '使う人（または処理の入口）とAthena、AthenaとS3を、それぞれ矢印でつなぎましょう',
        // 頼む向き（ユーザー→Athena→S3）でも、データの流れる向き（S3→Athena→ユーザー）でもよい
        rule: { type: 'joined', target: QUERY, links: [{ from: STORAGE, to: STORAGE }, { from: START, to: CLIENT }] },
      },
      {
        id: 'warehouse',
        label: '分析するデータを、Redshiftに集めている',
        hint: 'データの元（S3・DB・ストリームなど）か、データを入れる処理（GlueやLambdaなど）から、Redshiftへの経路がありません',
        rule: { type: 'anyOf', rules: [path({ anyOf: [STORAGE, { role: 'database' }, STREAMS] }, WAREHOUSE), path(START, { anyOf: [ETL, COMPUTE] }, WAREHOUSE)] },
      },
    ],
  },
];

const ALL_CHECKS = CUSTOM_CHECKS.flatMap((g) => g.checks);

/** 選んだサービスだけで満たせる項目か。満たせない項目を選んで、満点が取れないお題になるのを防ぐ */
export function canCheck(rule: CheckRule, palette: string[]): boolean {
  const services = SERVICES.filter((s) => palette.includes(s.id));
  const nodes = buildDiagram(services.map((s) => [s.id, s.id, 0, 0]), []).nodes;
  const has = (...sels: NodeSelector[]) => sels.every((sel) => nodes.some((n) => matches(n, sel)));
  switch (rule.type) {
    case 'exists':
      return has(rule.target);
    case 'option':
      return has(rule.from) && services.some((s, i) => matches(nodes[i], rule.target) && s.options.some((o) => o.id === rule.option));
    case 'path':
      return has(rule.from, rule.to, ...(rule.via ?? []));
    case 'mustPass':
      return has(rule.from, rule.to, rule.through);
    case 'reachableCount':
      return has(rule.from, rule.target);
    // 禁止する矢印の始点は、無くてもよい（描けないだけで、守れるため）
    case 'noDirectEdge':
      return has(rule.to);
    case 'noBypass':
      return has(rule.to, rule.through);
    case 'sameVpc':
      return has(VPC, rule.from, rule.target, ...rule.with);
    case 'joined':
      return has(rule.target) && rule.links.every(({ from, to }) => (from !== undefined && has(from)) || (to !== undefined && has(to)));
    case 'placed':
      return has(rule.target, ...(rule.in === 'outside' ? [] : [rule.in]), ...(rule.from ? [rule.from] : []));
    case 'anyOf':
      return rule.rules.some((r) => canCheck(r, palette));
    case 'allOf':
      return rule.rules.every((r) => canCheck(r, palette));
  }
}

/** 採点項目が1つも出ないときに勧めるサービス。「ユーザー」と一緒に選べば、どれか1つを足すだけで項目が出る。出る項目が多い順に、分類ごとに1つ */
export function servicesToAdd(palette: string[]): ServiceDef[] {
  const base = [...palette, 'user'];
  const count = (id: string) => ALL_CHECKS.filter((c) => canCheck(c.rule, [...base, id])).length;
  return SERVICES.filter((s) => !base.includes(s.id))
    .map((service) => ({ service, n: count(service.id) }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n)
    .map((x) => x.service)
    .filter((s, i, all) => all.findIndex((o) => o.category === s.category) === i);
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** 1行に1つ書いた要件を分ける。貼り付けた箇条書きの「・」や「- 」は落とす */
export const splitRequirements = (text: string): string[] => [
  ...new Set(text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[・•]|[-*]\s)\s*/, '').trim()).filter(Boolean)),
];

/** 自分のお題の id。用意されたお題と重ならない形にする */
const ID = /^my-[a-z0-9]{1,40}$/;
export const isCustomId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

/** 保存されていた（または書き終えた）お題を検証して整える。練習できる形にならなければ null */
export function parseCustomProblem(input: unknown): CustomProblem | null {
  if (typeof input !== 'object' || input === null) return null;
  const v = input as Record<string, unknown>;
  if (!isCustomId(v.id)) return null;
  const title = str(v.title, CUSTOM_LIMITS.title);
  const requirements = [...new Set(list(v.requirements).map((r) => str(r, CUSTOM_LIMITS.requirementsText)).filter(Boolean))].slice(0, CUSTOM_LIMITS.requirements);
  const chosen = list(v.palette);
  const palette = SERVICES.filter((s) => chosen.includes(s.id)).map((s) => s.id);
  const wanted = list(v.checks);
  const checks = ALL_CHECKS.filter((c) => wanted.includes(c.id) && canCheck(c.rule, palette)).map((c) => c.id);
  if (!title || requirements.length === 0 || checks.length === 0) return null;
  return { id: v.id, title, scenario: str(v.scenario, CUSTOM_LIMITS.scenario), requirements, palette, checks };
}

export function toPracticeProblem(p: CustomProblem): PracticeProblem {
  return { ...p, checks: ALL_CHECKS.filter((c) => p.checks.includes(c.id)) };
}

import { buildDiagram as diagram } from './build';
import type { CheckRule, GivenNode, NodeSelector, Problem, Term } from './types';

/** Pub/Sub（SNS）でもイベントバス（EventBridge）でもよい */
const PUBLISHER = { anyOf: [{ role: 'pubsub' }, { role: 'event-bus' }] } as const satisfies NodeSelector;

/** ストレージまで届いていて、利用者から直接はつながっていない */
const NO_PUBLIC_STORAGE: CheckRule = {
  type: 'allOf',
  rules: [
    { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' } },
    { type: 'noDirectEdge', from: { role: 'client' }, to: { role: 'object-storage' } },
  ],
};

/** データの置き場所 */
const DATA = { anyOf: [{ role: 'database' }, { role: 'in-memory-cache' }] } as const satisfies NodeSelector;
/**
 * 処理より手前にあって、DBやキャッシュを自分では読み書きしないもの。
 * APIサービスは、処理を挟まずにDynamoDBを直接呼べるので入れない（処理を通す要件があるお題では、mustPass で見る）
 */
const BEFORE_APP = {
  anyOf: [{ role: 'client' }, { role: 'device' }, { role: 'dns' }, { role: 'cdn' }, { role: 'waf' }, { role: 'load-balancer' }, { role: 'auth' }],
} as const satisfies NodeSelector;

/** 利用者や入口から、データの置き場所へ直接つながっていない。白紙でも成立するので、allOf で path と組み合わせる */
const NO_DIRECT_DATA: CheckRule = { type: 'noDirectEdge', from: BEFORE_APP, to: DATA };

/** ロードバランサーで振り分ける相手。Lambdaは、S3のイベントやCloudFrontからも動くので含めない */
const SERVERS = { anyOf: [{ service: 'ec2' }, { role: 'container' }] } as const satisfies NodeSelector;

/** ロードバランサーを通らずに、サーバーへ直接つながっていない。白紙でも成立するので、allOf で path と組み合わせる */
const NO_LB_BYPASS: CheckRule = {
  type: 'noDirectEdge',
  from: { anyOf: [{ role: 'client' }, { role: 'dns' }, { role: 'cdn' }, { role: 'waf' }] },
  to: SERVERS,
};

/**
 * EC2へつながる矢印が1本も無い（EC2を動かしていない）。どことも矢印でつながっていないEC2は見ない。
 * 白紙でも成立するので、allOf で path と組み合わせる
 */
const NO_EC2: CheckRule = {
  type: 'noDirectEdge',
  from: { anyOf: [BEFORE_APP, DATA, { role: 'api' }, { role: 'compute' }, { role: 'queue' }, { role: 'pubsub' }, { role: 'event-bus' }, { role: 'stream' }, { role: 'stream-delivery' }, { role: 'monitoring' }] },
  to: { service: 'ec2' },
};

/** 「なぜ？」の練習で使う用語。同じ言葉は、どのお題でも同じ説明を出す */
const TERMS = {
  SPA: '画面を最初に1回だけ読み込み、あとはJavaScriptが中身を入れ替えていくWebアプリ（Single Page Application）',
  テナント: '1つのサービスを共同で使う、契約者（会社など）の単位',
  バケット: 'S3でファイルを入れる、いちばん大きな入れ物',
  OAC: 'S3のファイルを、CloudFrontからだけ読めるようにする設定（Origin Access Control）',
  WAF: 'Webに届くリクエストを調べて、攻撃らしいものを止めるしくみ',
  バージョニング: 'S3が、上書きや削除をする前のファイルも残しておく機能',
  ライフサイクルルール: 'S3のファイルを、日数がたったら安い保管先へ移したり消したりする決まり',
  署名付きURL: '決めた時間だけ、特定のファイルを読み書きできるURL',
  デッドレターキュー: '何度やっても処理できなかったメッセージを、よけて残しておくキュー',
  べき等: '同じ処理を2回しても、1回だけのときと結果が変わらないこと',
  スロットリング: '決めた量を超えたリクエストを断る、流量の制限',
  サブネット: 'VPC（AWSの中の自分専用のネットワーク）を区切った範囲',
  セキュリティグループ: 'サーバーやDBごとに、どこからの通信を通すかを決める設定',
  フェイルオーバー: '動いているものが止まったとき、待機しているものへ切り替えること',
  SQLインジェクション: '入力欄にSQLの命令を混ぜて、DBを勝手に操作する攻撃',
  プレースホルダー: 'SQL文と入力された値を分けてDBに渡し、値が命令として動かないようにする書き方',
  'Secrets Manager': 'パスワードなどを暗号化して預かり、必要なときだけアプリに渡すAWSのサービス',
  IAMロール: 'サーバーや関数に持たせる、AWSを操作する権限のまとまり',
  TTL: 'キャッシュを使い続けてよい時間。過ぎると新しい中身を取りに行く',
  リードレプリカ: 'DBの読み込み専用の複製。書き込みは元のDBが受ける',
  セッション: 'ログイン中かどうかなど、利用者ごとに覚えておく情報',
  Fargate: 'サーバーを用意せずにコンテナを動かせる、AWSの実行環境',
  EKS: 'AWSが管理を手伝うKubernetes。Kubernetesは、たくさんのコンテナをまとめて動かす道具',
  シャード: 'ストリームを分けた1本1本。1本で受けられる量に上限がある',
  パーティションキー: 'データをどの区画に入れるかを決める値',
  最長30分: 'Lambdaを1回に動かせる時間の上限。2026年11月に15分から延びたので、15分と覚えている人も多い',
  型: '値が文字か数字かなどの決まり。TypeScriptは、合わない所を動かす前に教えてくれる',
  'DynamoDB Streams': 'DynamoDBに入った変更を、順番に取り出せる機能。24時間残る',
  CORS: '違うドメインのAPIの結果を、画面に渡してよいかをブラウザが確かめるしくみ',
  VPCオリジン: '外に出していないALBやサーバーへ、CloudFrontからだけつなげる機能',
  'Spring Boot': 'Javaでよく使われる、WebアプリやAPIを作るためのフレームワーク',
  WebSocket: '画面とサーバーをつないだままにして、どちらからでも送れる通信の方式',
  一時的な権限: '短い時間だけ使える、範囲を絞ったAWSの権限。AWS STSというサービスが発行する',
  リージョン: 'AWSの設備がある地域のまとまり。東京と大阪は別のリージョン',
  ヘルスチェック: '相手が動いているかを、決まった間隔で確かめること',
  RTO: '止まってから元に戻すまでに、かけてよい時間の目標（目標復旧時間）',
  ルートテーブル: 'サブネットから出る通信を、行き先ごとにどこへ送るかを決めた表',
  インターネットゲートウェイ: 'VPCとインターネットをつなぐ出入口',
  NATゲートウェイ: '外から直接つながらないサーバーが、自分からインターネットへ通信するための中継役',
  VPCエンドポイント: 'VPCの中から、インターネットを通らずにS3などのサービスへつなぐ入口',
  アベイラビリティーゾーン: 'リージョンの中で、電源や建物を分けた設備のまとまり',
  トンネル: '暗号化した通信を通す、1本の仮想の通り道',
  RPO: 'どのくらい前までのデータなら失ってもよいかの目標（目標復旧時点）',
  クローラー: 'S3などに置いたファイルを読んで、列の名前や型を自動で調べるGlueの機能',
  データカタログ: 'ファイルの場所と、列の名前や型（テーブルの定義）をまとめて記録しておく所',
  Parquet: '列ごとにまとめて保存するファイルの形式。集計に使う列だけを読める',
  パーティション: 'データを日付などで分けて置くこと。条件に合う所だけを読めば済む',
  スポットインスタンス: 'AWSで余っているEC2を、通常より大幅に安く借りる使い方。AWSの都合で止められることがある',
  可視性タイムアウト: 'SQSで、取り出したメッセージをほかから見えなくしておく時間。過ぎても削除されていなければ、キューに戻る',
} as const satisfies Record<string, string>;

const terms = (...names: (keyof typeof TERMS)[]): Term[] => names.map((name) => ({ name, note: TERMS[name] }));

/**
 * 前提として示すVPC（図の下に敷く）。左の2列は、VPCの外に置くもの（ユーザー、CloudFrontなど）のために空けてある。
 * パブリックサブネットにアイコン1列、プライベートサブネットに2列が入る
 */
const WEB_VPC: GivenNode[] = diagram(
  [
    ['vpc', 'vpc', 320, 20, [], [572, 370]],
    ['public', 'public-subnet', 372, 56, [], [156, 322]],
    ['private', 'private-subnet', 540, 56, [], [340, 322]],
  ],
  [],
).nodes;

/** 枠に付ける名前を、サービス名から変える */
const named = (nodes: GivenNode[], labels: Record<string, string>): GivenNode[] =>
  nodes.map((n) => (labels[n.id] ? { ...n, label: labels[n.id]! } : n));

const SITE_LINK = { role: 'site-link' } as const satisfies NodeSelector;
const TO_INTERNET = { anyOf: [{ role: 'internet-gateway' }, { role: 'nat' }] } as const satisfies NodeSelector;

export const PROBLEMS: Problem[] = [
  {
    id: 'static-site',
    title: '企業の静的Webサイト',
    difficulty: 1,
    field: 'web',
    focus: 'サーバーを置かない配信、誤削除からの復旧',
    scenario: '中小企業のコーポレートサイトをAWSでホスティングしたい。中身はHTML・CSS・画像だけの静的サイトで、更新は月に数回。',
    requirements: [
      '独自ドメイン（www.example.co.jp）で公開する',
      '海外からのアクセスも速く表示したい',
      'サーバーの運用はしたくない、コストは最小限に',
      '誤ってファイルを上書き・削除しても元に戻せるようにしたい',
      'ファイルの置き場所は、インターネットに直接公開したくない',
    ],
    palette: ['user', 'route53', 'cloudfront', 'waf', 's3', 'alb', 'ec2', 'elasticache'],
    checks: [
      { id: 'dns', label: 'DNSで独自ドメインを名前解決している', hint: 'ユーザーからDNSサービスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'dns' } } },
      { id: 'hosting', label: '静的ファイルをサーバーレスに配信している', hint: '静的ホスティングできるストレージまで経路がつながっていません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'static-hosting' } } },
      { id: 'cdn', label: 'CDNを経由して配信している（海外からも高速）', hint: 'ユーザーとストレージの間にCDNがありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'static-hosting' }, via: [{ role: 'cdn' }] } },
      { id: 'no-direct', label: 'ストレージを直接公開していない', hint: 'ユーザーからストレージへ直接つながっているか、ストレージまでまだつながっていません。CDN経由でつなぎましょう', rule: NO_PUBLIC_STORAGE },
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
    reasons: [
      {
        id: 'delivery',
        question: 'サイトのファイルをどこに置き、どうやって利用者に届けますか。その形を選んだ理由は何ですか',
        answer:
          'S3に置いて、CloudFrontから配信します。中身がHTMLと画像だけなら、動かし続けるサーバーは要らないからです。OSの更新や故障の対応がなくなり、費用も使った分だけで済みます。CloudFrontは利用者に近い拠点から返すので、海外でも速く表示できます。',
        points: ['サーバーを置くか置かないかを、運用の手間と費用から説明する', '海外からも速く見せる方法'],
        terms: [],
      },
      {
        id: 'private-origin',
        question: 'ファイルの置き場所に、利用者が直接アクセスできないようにするのはなぜですか。どうやって防ぎますか',
        answer:
          '入口を1つにするためです。直接開けると、CloudFrontに付けたWAFやアクセスの制限を素通りされます。S3は非公開のままにして、OACで、このCloudFrontからの読み取りだけを許可します。',
        points: ['入口が2つあると、何を素通りされるか', '許可する相手を絞る、具体的な方法'],
        terms: terms('WAF', 'OAC'),
      },
      {
        id: 'restore',
        question: '担当者がファイルを消してしまったら、どうやって元に戻しますか。その方法で気をつけることは何ですか',
        answer:
          'S3のバージョニングで戻します。消しても前の版は残っていて、削除の印を取り除けば元どおりです。ただ、残った版にも保管料がかかります。古い版は、一定の日数で消すようにライフサイクルルールを付けます。',
        points: ['どこまで前の状態に戻せるか', '残しておくものにも費用がかかること'],
        terms: terms('バージョニング', 'ライフサイクルルール'),
      },
    ],
  },
  {
    id: 'ec-three-tier',
    title: 'ECサイトの3層構成',
    difficulty: 2,
    field: 'web',
    focus: '負荷分散、台数の増減、DBの切り替え',
    scenario: 'アパレルのECサイトをオンプレからAWSへ移行する。セール時はアクセスが平常時の10倍になる。',
    requirements: [
      'Webサーバーは複数台で負荷分散し、アクセス増に合わせて自動で台数を増減したい',
      'AZ障害が起きてもサービスを継続したい',
      '注文データはリレーショナルDBで管理し、DB障害時も自動で切り替えたい',
      '商品一覧ページの応答を速くしたい',
      'DBはインターネットから直接触れないようにしたい',
      '前提：VPCは1つです。ロードバランサーはパブリックサブネット（インターネットと直接つながる範囲）に、WebサーバーとDBはプライベートサブネット（インターネットから直接つながらない範囲）に置きます。サブネットは、どちらも2つのアベイラビリティーゾーンに1つずつあり、図では1つの枠にまとめています。',
    ],
    network: {
      nodes: WEB_VPC,
    },
    palette: ['user', 'route53', 'cloudfront', 'alb', 'ec2', 'ecs', 'lambda', 'rds', 'aurora', 'dynamodb', 'elasticache', 's3'],
    checks: [
      { id: 'lb', label: 'ロードバランサー経由でWebサーバーへ振り分けている', hint: 'ユーザー→ロードバランサー→Webサーバー（EC2など）の経路がないか、ロードバランサーを通らずにWebサーバーへ直接つながっています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'load-balancer' }] }, NO_LB_BYPASS] } },
      { id: 'autoscaling', label: 'アクセス増に合わせて自動スケールする', hint: 'Webサーバー（EC2など）にAuto Scalingが設定されていません。要件は複数台のWebサーバーなので、この設定が無いLambdaではなく、EC2かECSで描きましょう', rule: { type: 'option', target: { role: 'compute' }, option: 'autoScaling', from: { role: 'client' } } },
      { id: 'compute-az', label: 'Webサーバーを複数AZに配置している', hint: 'Webサーバー（EC2など）がマルチAZ配置になっていません。Lambdaで描いているときは、EC2かECSに替えると設定できます', rule: { type: 'option', target: { role: 'compute' }, option: 'multiAz', from: { role: 'client' } } },
      { id: 'rdb', label: 'アプリからリレーショナルDBへ接続している', hint: 'ユーザーからアプリ（EC2など）を経由してRDBへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'compute' }] } },
      { id: 'db-az', label: 'DB障害時に自動フェイルオーバーできる', hint: 'RDBのマルチAZが有効になっていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'multiAz', from: { role: 'client' } } },
      {
        id: 'cache',
        label: 'キャッシュ層で応答を速くしている',
        hint: 'キャッシュ層が経路上にないか（ユーザーとアプリの間のCDN、またはアプリから使うインメモリキャッシュ）、アプリを通らずにインメモリキャッシュへ直接つながっています',
        rule: {
          type: 'allOf',
          rules: [
            {
              type: 'anyOf',
              rules: [
                { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'cache' }] },
                { type: 'path', from: { role: 'client' }, to: { role: 'in-memory-cache' }, via: [{ role: 'compute' }] },
              ],
            },
            // DBへの直接の矢印は、下の db-private で見ている
            { type: 'noDirectEdge', from: BEFORE_APP, to: { role: 'in-memory-cache' } },
          ],
        },
      },
      { id: 'db-private', label: 'DBにはアプリを通してしかアクセスできない', hint: 'アプリ（EC2など）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 170, 40],
        ['alb', 'alb', 390, 180, ['multiAz']],
        ['ec2', 'ec2', 554, 180, ['autoScaling', 'multiAz']],
        ['cache', 'elasticache', 746, 90, ['multiAz']],
        ['db', 'aurora', 746, 250, ['multiAz', 'readReplica']],
      ],
      [['u', 'dns'], ['u', 'alb'], ['alb', 'ec2'], ['ec2', 'cache'], ['ec2', 'db']],
    ),
    modelAnswerNote: 'ElastiCacheの代わりにCloudFrontで商品一覧をキャッシュしてもOK。CloudFrontは、VPCの外（ユーザーとロードバランサーの間）に置きます。',
    reasons: [
      {
        id: 'network',
        question: 'ロードバランサーだけをパブリックサブネットに置き、WebサーバーとDBをプライベートサブネットに置くのはなぜですか',
        answer:
          'インターネットから直接つながる所を、できるだけ減らすためです。外に出すのは、入口のロードバランサーだけにします。さらにセキュリティグループで、WebサーバーはALBから、DBはWebサーバーからの通信だけを通します。1か所を破られても、すぐDBには届きません。',
        points: ['外に出すものを、できるだけ少なくする理由', '層ごとに、通信を許す相手を決めること'],
        terms: terms('サブネット', 'セキュリティグループ'),
      },
      {
        id: 'sale-peak',
        question: 'セールの日は、アクセスがふだんの10倍になります。台数を自動で増やすだけで足りますか',
        answer:
          '足りないと考えます。新しいサーバーが動き出すまでには時間がかかるので、日時の分かっているセールでは、始まる前に台数を増やす予定を入れておきます。DBはWebサーバーほど簡単に増やせないので、商品一覧はキャッシュから返して、DBへの読み込みを減らします。',
        points: ['増え終わるまでの時間を、どう埋めるか', 'サーバーの次に詰まりそうな所'],
        terms: [],
      },
      {
        id: 'db-failover',
        question: 'DBが止まったとき、利用者からはどう見えますか',
        answer:
          '切り替わるまでの短い間、注文がエラーになります。フェイルオーバーにかかる時間は、Auroraで複製を用意しておけばふつう30秒ほど、RDSのマルチAZなら60〜120秒が目安です。確定した注文は失われません。アプリには、DBへの接続をやり直す処理を入れておきます。',
        points: ['止まっている時間の目安', 'アプリの側でしておくこと'],
        terms: terms('フェイルオーバー'),
      },
    ],
  },
  {
    id: 'vpc-web-tier',
    title: '求人サイトのネットワーク設計',
    difficulty: 2,
    field: 'network',
    focus: 'サブネットの分け方、外へ出る通信',
    scenario:
      '求人サイトをAWSで動かしている。WebサーバーもDBも、インターネットから直接つながる場所に置いていたところ、DBへの不審な接続が増えた。VPCを新しく作り、ネットワークから設計し直す。',
    requirements: [
      'VPCの中を、インターネットと直接つながるサブネットと、直接つながらないサブネットに分けたい',
      '利用者からのアクセスは、ロードバランサーだけで受けたい',
      'WebサーバーとDBは、インターネットから直接つながらない場所に置きたい',
      'Webサーバーから、OSの更新とメール配信サービスの呼び出しのために、インターネットへ通信したい',
      'DBには、Webサーバーからだけつなぎたい',
      '図では、同じ役割のサブネットを1つの枠にまとめてよい（実際には、複数のアベイラビリティーゾーンに1つずつ作る）',
    ],
    palette: ['vpc', 'public-subnet', 'private-subnet', 'user', 'igw', 'nat', 'vpce', 'alb', 'ec2', 'rds'],
    checks: [
      {
        id: 'subnets',
        label: 'VPCの中を、パブリックとプライベートのサブネットに分けている',
        hint: 'VPCの枠の中に、パブリックサブネットとプライベートサブネットの両方の枠が必要です。ユーザーからWebサーバーまで、矢印もつなぎましょう',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' } },
            { type: 'placed', target: { role: 'public-subnet' }, in: { role: 'vpc' } },
            { type: 'placed', target: { role: 'private-subnet' }, in: { role: 'vpc' } },
          ],
        },
      },
      {
        id: 'entry',
        label: 'インターネットゲートウェイとロードバランサーを通して、Webサーバーに届けている',
        hint: 'ユーザー→インターネットゲートウェイ→ロードバランサー→Webサーバーの順につなぎ、ほかの道を無くしましょう',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'internet-gateway' }, { role: 'load-balancer' }] },
            { type: 'mustPass', from: { role: 'client' }, to: { role: 'load-balancer' }, through: { role: 'internet-gateway' } },
            { type: 'mustPass', from: { role: 'client' }, to: { role: 'compute' }, through: { role: 'load-balancer' } },
          ],
        },
      },
      {
        id: 'lb-public',
        label: 'ロードバランサーをパブリックサブネットに置いている',
        hint: 'ロードバランサーが、パブリックサブネットの枠の中にありません',
        rule: { type: 'placed', target: { role: 'load-balancer' }, in: { role: 'public-subnet' }, from: { role: 'client' } },
      },
      {
        id: 'web-private',
        label: 'Webサーバーをプライベートサブネットに置いている',
        hint: 'プライベートサブネットの枠の外に、Webサーバー（EC2）があります',
        rule: { type: 'placed', target: { role: 'compute' }, in: { role: 'private-subnet' }, from: { role: 'client' } },
      },
      {
        id: 'db-private',
        label: 'DBをプライベートサブネットに置いている',
        hint: 'プライベートサブネットの枠の外に、DBがあります',
        rule: { type: 'placed', target: { role: 'database' }, in: { role: 'private-subnet' }, from: { role: 'client' } },
      },
      {
        id: 'db-only',
        label: 'DBにはWebサーバーを通してしかつながらない',
        hint: 'Webサーバー（EC2）を通らずにDBへ届く経路があります',
        rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } },
      },
      {
        id: 'outbound',
        label: 'Webサーバーから外への通信を、NATゲートウェイに通している',
        hint: 'Webサーバー→NATゲートウェイ→インターネットゲートウェイの順につなぎましょう。プライベートサブネットから、インターネットゲートウェイへ直接は出られません',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'internet-gateway' }, via: [{ role: 'compute' }, { role: 'nat' }] },
            { type: 'noDirectEdge', from: { anyOf: [{ role: 'compute' }, { role: 'database' }] }, to: { role: 'internet-gateway' } },
          ],
        },
      },
      {
        id: 'nat-place',
        label: 'NATゲートウェイを、インターネットに出られる場所に置いている',
        hint: 'NATゲートウェイは、パブリックサブネットの中に置きましょう。プライベートサブネットやVPCの外からは、インターネットへ中継できません',
        // サブネットに置かないリージョナルNATゲートウェイは、VPCの枠のすぐ中に描く
        rule: { type: 'placed', target: { role: 'nat' }, in: { anyOf: [{ role: 'public-subnet' }, { role: 'vpc' }] }, from: { role: 'client' } },
      },
    ],
    modelAnswer: diagram(
      [
        ['vpc', 'vpc', 170, 20, [], [688, 370]],
        ['public', 'public-subnet', 322, 56, [], [160, 322]],
        ['privateWeb', 'private-subnet', 494, 56, [], [170, 322]],
        ['privateDb', 'private-subnet', 676, 56, [], [170, 322]],
        ['u', 'user', 20, 170],
        ['igw', 'igw', 186, 170],
        ['alb', 'alb', 342, 110, ['multiAz']],
        ['nat', 'nat', 342, 270],
        ['ec2', 'ec2', 519, 110, ['autoScaling', 'multiAz']],
        ['db', 'rds', 701, 110, ['multiAz', 'backup']],
      ],
      [['u', 'igw'], ['igw', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'nat'], ['nat', 'igw']],
    ),
    modelAnswerNote:
      'Webサーバー用とDB用で、プライベートサブネットを分けています。1つの枠にまとめても満点ですが、分けておくと、通信の決まりを別々にかけられます。NATゲートウェイには、サブネットに置かずにVPCに1つ作る方式（リージョナル）もあります。その場合は、VPCの中で、サブネットの外に描きます。',
    reasons: [
      {
        id: 'subnet-kind',
        question: 'パブリックサブネットとプライベートサブネットは、何が違いますか',
        answer:
          'インターネットゲートウェイへ直接向かう道が、ルートテーブルにあるかどうかです。あるものがパブリックサブネットです。プライベートサブネットには無いので、インターネットから直接つながりません。サブネットに種類を選ぶ設定があるのではなく、通信の送り先の決め方で役割が決まります。',
        points: ['名前や設定ではなく、道の有無で決まること', 'それぞれに、何を置くか'],
        terms: terms('サブネット', 'ルートテーブル', 'インターネットゲートウェイ'),
      },
      {
        id: 'nat-zone',
        question: 'NATゲートウェイを置いたアベイラビリティーゾーンが止まると、何が起こりますか。どう備えますか',
        answer:
          'そのNATゲートウェイを使うWebサーバーは、別のゾーンにあっても外へ通信できなくなります。利用者からのアクセスは、ここを通らないので続きます。備えるには、ゾーンごとに1つずつ置き、同じゾーンのものを使わせます。複数のゾーンに自動で広がるリージョナルの方式もあります。',
        points: ['止まる通信と、止まらない通信の区別', '費用と、止まりにくさのどちらを取るか'],
        terms: terms('NATゲートウェイ', 'アベイラビリティーゾーン'),
      },
      {
        id: 'db-guard',
        question: 'プライベートサブネットに置けば、DBの守りは十分ですか',
        answer:
          '十分ではありません。同じVPCの中からは、つながるからです。DBのセキュリティグループで、Webサーバーからの通信だけを許可します。相手をIPアドレスではなく、Webサーバーのセキュリティグループで指定すると、台数が増えても設定を直さずに済みます。',
        points: ['置き場所のほかに、通信を許す相手も絞ること', 'サーバーの数が変わっても崩れない決め方'],
        terms: terms('セキュリティグループ'),
      },
    ],
  },
  {
    id: 'serverless-image-api',
    title: 'スマホアプリの画像投稿API',
    difficulty: 2,
    field: 'async',
    focus: '重い処理の切り離し',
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
      { id: 'api', label: 'APIの入口をマネージドなAPIサービスにし、処理をサーバーレスで動かしている', hint: 'ユーザー→APIサービス→サーバーレスの経路がないか、管理の要るEC2を使っています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'serverless' }, via: [{ role: 'api' }] }, NO_EC2] } },
      { id: 'storage', label: '画像をオブジェクトストレージに保存している', hint: 'ユーザーからオブジェクトストレージへ、画像が届く経路がありません。APIの処理から保存するか、署名付きURLを使ってユーザーから直接アップロードしましょう', rule: { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' } } },
      {
        id: 'async',
        label: 'キューを挟んで非同期処理している',
        hint: 'APIの処理か、画像を保存したストレージから、キューを経由して別の処理に渡す経路がありません。APIの処理とサムネイルを作る処理は、別のアイコンに分けましょう',
        rule: {
          type: 'anyOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'compute' }, { role: 'queue' }] },
            // 署名付きURLで直接アップロードし、S3のイベント通知から始める形。APIの処理へ戻すだけでは、切り離したことにならない
            {
              type: 'allOf',
              rules: [
                { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'object-storage' }, { role: 'queue' }] },
                { type: 'reachableCount', from: { role: 'client' }, target: { role: 'compute' }, min: 1, notReachableFrom: { from: { role: 'client' }, avoiding: { role: 'queue' } } },
              ],
            },
          ],
        },
      },
      { id: 'dlq', label: '失敗したメッセージを退避している', hint: 'キューにデッドレターキューがありません。設定で付けるか、専用のキューを別のアイコンで描いてつなぎましょう', rule: { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'client' }, asIcon: true } },
      { id: 'nosql', label: '処理を通して、メタデータをスケールしやすいNoSQLに保存している', hint: 'ユーザーから処理（LambdaやEC2など）を経由してNoSQLデータベースへ届く経路がないか、処理を通らずにDBへ直接つながっています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'nosql' }, via: [{ role: 'compute' }] }, NO_DIRECT_DATA] } },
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
    modelAnswerNote: 'S3のイベント通知→SQS→Lambda でも同じ非同期構成になります。その場合、画像は、APIが署名付きURLを渡して、スマホからS3へ直接アップロードする形でも構いません。API GatewayのオーソライザーにCognitoを設定します。デッドレターキューは、別のSQSとして描いても構いません。',
    reasons: [
      {
        id: 'upload',
        question: 'スマホからの画像を、どうやって受け取りますか。APIでそのまま受け取ると、困ることはありますか',
        answer:
          '画像はAPIを通さず、署名付きURLでS3へ直接送ってもらいます。1回に受け取れるのは、API Gatewayで10MB、Lambdaでは6MBまでで、大きな写真が入らないからです。Lambdaは本人を確かめてURLを出すだけなので、時間も費用も減ります。小さな画像だけなら、APIで受け取る形でも足ります。',
        points: ['1回に受け取れる大きさに上限があること', '誰でも送れる状態にしない工夫'],
        terms: terms('署名付きURL'),
      },
      {
        id: 'async',
        question: 'サムネイル作りを、投稿への応答と切り離すのはなぜですか。失敗したらどうなりますか',
        answer:
          '投稿した人を待たせないためです。APIはすぐに応答を返し、サムネイル作りはSQSに預けて、別のLambdaが進めます。失敗しても自動でやり直します。それでもだめならデッドレターキューに残るので、あとから原因を調べられます。',
        points: ['利用者が待つ処理と、待たなくてよい処理の区別', '失敗した分が消えずに残ること'],
        terms: terms('デッドレターキュー'),
      },
      {
        id: 'tenant',
        question: '会社ごとに契約するサービスに広げるとします。S3の画像を、ほかの会社（テナント）から見えないようにするには、どうしますか',
        answer:
          '置き場所を会社ごとに分けたうえで、権限でも分けます。1つのバケットの中を、会社IDで始まる名前で分け、その会社の範囲だけを読める一時的な権限を使います。会社IDは画面から受け取らず、ログインの情報から決めます。完全に分けてほしいという契約の会社だけ、バケットごと分けます。',
        points: ['名前で分けるだけで終わらせず、権限でも止めること', 'どの会社の人かを、書き換えられない情報から決めること'],
        terms: terms('テナント', 'バケット'),
      },
    ],
  },
  {
    id: 'spa-serverless',
    title: 'SPAのToDoアプリをサーバーレスで',
    difficulty: 1,
    field: 'web',
    focus: '画面とAPIの分け方',
    scenario: '個人開発のToDoアプリ（React製のSPA）を公開したい。利用者は少ないが、たまにSNSでバズることがある。',
    requirements: [
      '画面（HTML/JS/CSS）は速く配信したい',
      '画面からAPIを呼んでToDoを保存・取得する',
      'サーバーの管理はしたくない、使った分だけ払いたい',
      'ストレージやDBをインターネットに直接さらしたくない',
    ],
    palette: ['user', 'cloudfront', 's3', 'apigw', 'lambda', 'alb', 'ec2', 'dynamodb', 'rds'],
    checks: [
      { id: 'spa', label: '画面をCDN経由で配信している', hint: 'ユーザー→CDN→静的ホスティングの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'static-hosting' }, via: [{ role: 'cdn' }] } },
      { id: 'api', label: 'APIサービス経由でサーバーレスの処理を呼んでいる', hint: 'ユーザー→APIサービス→サーバーレスの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'serverless' }, via: [{ role: 'api' }] } },
      { id: 'data', label: 'サーバーレスに使えるNoSQLにデータを保存している', hint: 'ユーザーからサーバーレスの処理を経由してNoSQLデータベースへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'nosql' }, via: [{ role: 'serverless' }] } },
      { id: 'no-direct-s3', label: 'ストレージを直接公開していない', hint: 'ユーザーからストレージへ直接つながっているか、ストレージまでまだつながっていません。CDN経由でつなぎましょう', rule: NO_PUBLIC_STORAGE },
      { id: 'no-direct-db', label: 'DBにはAPIの処理を通してしかアクセスできない', hint: '処理（LambdaやEC2など）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 160],
        ['cf', 'cloudfront', 220, 60],
        ['s3', 's3', 420, 60, ['versioning']],
        ['api', 'apigw', 220, 260],
        ['fn', 'lambda', 420, 260],
        ['ddb', 'dynamodb', 620, 260, ['pitr']],
      ],
      [['u', 'cf'], ['cf', 's3'], ['u', 'api'], ['api', 'fn'], ['fn', 'ddb']],
    ),
    modelAnswerNote: 'CloudFrontのビヘイビアで /api/* をAPI Gatewayに振り分け、入口を1つにまとめる構成もよく使われます。',
    reasons: [
      {
        id: 'split',
        question: '画面をSPAにして、画面の配信とAPIを分けると、何がよくなりますか',
        answer:
          '画面とデータを、それぞれに合った形で届けられます。SPAの画面は誰に対しても同じファイルなので、S3とCloudFrontで安く速く配れます。人によって違うToDoだけを、APIが返します。どちらか片方だけを直して公開することもできます。',
        points: ['全員に同じものと、人によって違うものの区別', 'SPAの弱い所（最初の読み込みが重くなりやすい、など）'],
        terms: terms('SPA'),
      },
      {
        id: 'language',
        question: '画面とAPIを作る言語やフレームワークは、何を選びますか。その理由は何ですか',
        answer:
          '画面はReact、APIもTypeScriptにします。1人で作るので、同じ言語にすれば覚えることが減り、データの型も共有できるからです。Reactは画面を部品に分けて作れるので、操作のたびに表示が変わるToDoに向いています。チームで作るなら、みんなが慣れている言語を優先します。',
        points: ['作るものや、作る人に合わせた理由', '選ばなかったものと比べて、何がよいか'],
        terms: terms('型'),
      },
      {
        id: 'buzz',
        question: 'SNSで急に広まって、アクセスが集中しました。最初に困るのはどこで、どう備えますか',
        answer:
          '気にするのは、APIと請求額です。画面はCloudFrontが返すので、増えても耐えやすいです。Lambdaも自動で増えますが、同時に動かせる数には上限があります。標準で1,000、新しいアカウントではもっと少ないです。API Gatewayのスロットリングで超えた分を断り、予算の通知も付けておきます。',
        points: ['自動で増えるものにも、上限があること', '使った分だけ払うしくみで、費用をどう抑えるか'],
        terms: terms('スロットリング'),
      },
    ],
  },
  {
    id: 'nightly-batch-alert',
    title: '夜間バッチと失敗通知',
    difficulty: 1,
    field: 'async',
    focus: '時刻での起動、監視と通知',
    scenario: '毎晩2時に前日の売上を集計してレポートを作るバッチを、オンプレのcronからAWSへ移したい。',
    requirements: [
      '毎日決まった時刻に自動で実行したい',
      '処理は数分で終わる。サーバーは常時動かしたくない',
      '集計元の売上データはDynamoDBにある',
      '作ったレポート（CSV）はファイルとして保存する',
      '処理のエラーを監視サービスで見張り、エラーが出たらアラームが鳴るようにしたい',
      'アラームが鳴ったら、担当者にメールで知らせたい',
    ],
    palette: ['user', 'eventbridge', 'lambda', 'ecs', 'ec2', 'dynamodb', 's3', 'cloudwatch', 'sns', 'sqs'],
    checks: [
      {
        id: 'schedule',
        label: 'スケジュールで処理を起動している（常時起動のサーバーなし）',
        hint: 'スケジューラー（イベントサービス）からサーバーレスやコンテナの処理への経路がありません',
        rule: { type: 'path', from: { role: 'event-bus' }, to: { anyOf: [{ role: 'serverless' }, { role: 'container' }] } },
      },
      { id: 'source', label: '処理から売上データを読み込んでいる', hint: 'スケジュールで起動した処理からNoSQLデータベースへの経路がないか、担当者がDBへ直接つながっています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'event-bus' }, to: { role: 'nosql' }, via: [{ role: 'compute' }] }, NO_DIRECT_DATA] } },
      { id: 'report', label: 'レポートをオブジェクトストレージに保存している', hint: 'スケジュールで起動した処理からオブジェクトストレージへの経路がありません', rule: { type: 'path', from: { role: 'event-bus' }, to: { role: 'object-storage' }, via: [{ role: 'compute' }] } },
      { id: 'monitor', label: '処理のエラーを監視している', hint: 'スケジュールで起動した処理から監視サービスへの経路がありません', rule: { type: 'path', from: { role: 'event-bus' }, to: { role: 'monitoring' }, via: [{ role: 'compute' }] } },
      { id: 'alarm', label: 'エラー時にアラームが鳴る', hint: '監視サービスにアラームが設定されていません', rule: { type: 'option', target: { role: 'monitoring' }, option: 'alarm', from: { role: 'event-bus' } } },
      { id: 'notify', label: 'アラームから担当者へ通知している', hint: '処理→監視→通知サービス→担当者の経路がありません', rule: { type: 'path', from: { role: 'event-bus' }, to: { role: 'client' }, via: [{ role: 'compute' }, { role: 'monitoring' }, { role: 'pubsub' }] } },
    ],
    modelAnswer: diagram(
      [
        ['eb', 'eventbridge', 20, 160],
        ['fn', 'lambda', 220, 160],
        ['ddb', 'dynamodb', 420, 40],
        ['s3', 's3', 420, 160, ['versioning']],
        ['cw', 'cloudwatch', 220, 300, ['alarm']],
        ['sns', 'sns', 420, 300],
        ['ops', 'user', 620, 300],
      ],
      [['eb', 'fn'], ['fn', 'ddb'], ['fn', 's3'], ['fn', 'cw'], ['cw', 'sns'], ['sns', 'ops']],
    ),
    modelAnswerNote: '30分（Lambdaを1回に動かせる上限）を超えそうな処理なら、EventBridgeからLambdaではなくECS（Fargate）のタスクを起動する構成にします。Lambdaには、失敗したことをSNSへ直接送る設定もあります。ただし、それだけでは監視サービスで見張る要件を満たせないので、CloudWatchのアラームから知らせます。',
    reasons: [
      {
        id: 'runtime',
        question: '集計の処理を、どこで動かしますか。ほかの選択肢ではなく、それを選ぶ理由は何ですか',
        answer:
          'Lambdaで動かします。1日1回、数分で終わる処理なので、動いた時間だけ払う形が合うからです。サーバーの管理も要りません。ただ、1回に動かせるのは最長30分です。データが増えて近づいてきたら、もっと長く動かせるECSのタスクに移します。',
        points: ['動かす回数と長さに合っていること', 'データが増えたときに、どこで限界が来るか'],
        terms: terms('最長30分'),
      },
      {
        id: 'twice',
        question: '同じ日の集計が2回動いてしまったら、困ることはありますか。どう防ぎますか',
        answer:
          '2回動いても、同じ結果になるように作ります。EventBridgeはまれに2回起動することがあり、Lambdaも失敗すると自動でやり直すからです。レポートの名前を日付で決めて上書きすれば、2つできることはありません。つまり、処理をべき等にします。',
        points: ['同じ処理が2回動く場合があること', '2回目が動いても困らない工夫'],
        terms: terms('べき等'),
      },
      {
        id: 'silent-failure',
        question: '失敗の通知は来ていません。それで、成功したと言えますか',
        answer:
          '言えません。処理がそもそも動かなかったときは、エラーも出ないからです。エラーのアラームに加えて、時刻を過ぎても成功の記録がなければ知らせるアラームを付けます。CloudWatchのアラームには、データが届かないことを異常とみなす設定があります。',
        points: ['動かなかったときは、エラーも出ないこと', '成功したことを、何で確かめるか'],
        terms: [],
      },
    ],
  },
  {
    id: 'order-fanout',
    title: '注文確定後の処理を分ける',
    difficulty: 2,
    field: 'async',
    focus: '1つの出来事を複数の処理に配る',
    scenario: 'ECサイトで注文が確定したら「確認メール送信」「在庫の引き当て」「分析用データの保存」の3つを行っている。今は1つの処理で順番に実行していて、どれかが遅いと注文画面まで遅くなる。',
    requirements: [
      '注文APIは注文を保存したらすぐ応答を返したい',
      '3つの後続処理はそれぞれ独立して動かし、1つが止まっても他に影響させたくない',
      '後続処理を今後増やすときも、注文APIを修正せずに追加したい',
      '処理に失敗したメッセージは捨てずに残したい',
    ],
    palette: ['user', 'apigw', 'lambda', 'ec2', 'dynamodb', 'rds', 'sns', 'eventbridge', 'sqs', 's3', 'cloudwatch'],
    checks: [
      { id: 'save', label: '注文の処理からデータベースに保存している', hint: 'ユーザーから注文の処理（LambdaやEC2など）を経由してデータベースへ届く経路がないか、処理を通らずにDBへ直接つながっています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'database' }, via: [{ role: 'compute' }] }, NO_DIRECT_DATA] } },
      { id: 'publish', label: '注文確定をイベントとして発行している', hint: '注文の処理から通知（Pub/Sub）サービスやイベントバスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: PUBLISHER, via: [{ role: 'compute' }] } },
      {
        id: 'fanout',
        label: 'イベントを3つのキューに配り、3つの後続処理を分けて動かしている',
        hint: '通知サービス（イベントバス）から3つのキューへ分けて配り、それぞれの先に別々の処理を置きましょう。後続処理から次のキューへつなぐと、1つが止まったときに後ろも止まります',
        rule: {
          type: 'allOf',
          rules: [
            // ユーザーから、通知サービスを通ってだけ届くキューを数える。注文とつながっていない飾りは数えない
            { type: 'reachableCount', from: { role: 'client' }, target: { role: 'queue' }, min: 3, notReachableFrom: { from: { role: 'client' }, avoiding: PUBLISHER } },
            // 別のキューの先にあるキュー（後続処理を数珠つなぎにしたもの）は数えない。キューの手前でデータの形を変える処理は、挟んでもよい。デッドレターキューから元のキューへ戻す矢印と、後続処理から自分のキューへ送り直す矢印もよい
            { type: 'reachableCount', from: { role: 'client' }, target: { role: 'queue' }, min: 3, notReachableFrom: { from: { role: 'queue' }, avoiding: PUBLISHER, ownIcons: true } },
            {
              type: 'anyOf',
              rules: [
                // キューの先に処理が1つも無い図は、下の consume で見ている
                { type: 'noDirectEdge', from: { role: 'queue' }, to: { role: 'compute' } },
                {
                  type: 'allOf',
                  rules: [
                    { type: 'reachableCount', from: { role: 'client' }, target: { role: 'queue' }, min: 3, reaches: [{ role: 'compute' }] },
                    { type: 'reachableCount', from: { role: 'client' }, target: { role: 'compute' }, min: 3, notReachableFrom: { from: { role: 'client' }, avoiding: { role: 'queue' } } },
                  ],
                },
              ],
            },
          ],
        },
      },
      { id: 'consume', label: 'キューから後続処理を動かしている', hint: '通知サービス→キュー→処理（LambdaやEC2など）の経路がありません', rule: { type: 'path', from: PUBLISHER, to: { role: 'compute' }, via: [{ role: 'queue' }] } },
      { id: 'decouple', label: '処理同士を直接呼び出していない', hint: '処理から別の処理へ直接つながっているか、後続処理までまだつながっていません。間にキューなどを挟んでつなぎましょう', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'compute' }] }, { type: 'noDirectEdge', from: { role: 'compute' }, to: { role: 'compute' } }] } },
      { id: 'dlq', label: 'どの後続処理でも、失敗したメッセージを退避している', hint: 'デッドレターキューの無いキューがあります。すべてのキューに、設定で付けるか、専用のキューを別のアイコンで描いてつなぎましょう', rule: { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'client' }, all: true, asIcon: true } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['api', 'apigw', 180, 180],
        ['order', 'lambda', 340, 180],
        ['ddb', 'dynamodb', 340, 40, ['pitr']],
        ['sns', 'sns', 500, 180],
        ['q1', 'sqs', 660, 60, ['dlq']],
        ['q2', 'sqs', 660, 180, ['dlq']],
        ['q3', 'sqs', 660, 300, ['dlq']],
        ['mail', 'lambda', 840, 60],
        ['stock', 'lambda', 840, 180],
        ['analytics', 'lambda', 840, 300],
        ['s3', 's3', 840, 420],
      ],
      [
        ['u', 'api'], ['api', 'order'], ['order', 'ddb'], ['order', 'sns'],
        ['sns', 'q1'], ['sns', 'q2'], ['sns', 'q3'],
        ['q1', 'mail'], ['q2', 'stock'], ['q3', 'analytics'], ['stock', 'ddb'], ['analytics', 's3'],
      ],
    ),
    modelAnswerNote: 'SNS→SQSの「ファンアウト」構成です。EventBridgeのルールで各キューに振り分けても同じ効果が得られます。デッドレターキューは、別のSQSとして描いても構いません。',
    reasons: [
      {
        id: 'separate',
        question: '注文のあとの3つの処理を、1つにまとめずに分けるのはなぜですか',
        answer:
          '1つが止まっても、ほかを巻き込まないためです。処理ごとにキューを持たせると、メールが止まっても在庫の引き当ては進みます。メールの分はキューにたまり、直したあとに送れます。処理が増えるときも、キューを1つ足すだけで、注文APIは直しません。',
        points: ['1つが止まったとき、ほかがどうなるか', '処理を増やすときに、直す所が少ないこと'],
        terms: [],
      },
      {
        id: 'duplicate',
        question: '同じ注文のメッセージが2回届いたら、在庫はどうなりますか。どう防ぎますか',
        answer:
          '何もしなければ、2回引き当ててしまいます。SQSの標準キューでは、同じメッセージがまれに2回届くことがあります。そこで、処理した注文番号を記録しておき、もう済んでいれば何もしないようにします。つまり、処理をべき等にします。',
        points: ['同じメッセージが2回届く場合があること', '処理が済んだかどうかを、何で見分けるか'],
        terms: terms('べき等'),
      },
      {
        id: 'publish-fail',
        question: '注文の保存はできたのに、あとの処理への連絡だけが失敗しました。どう防ぎますか',
        answer:
          '保存できた注文を、連絡のきっかけにします。DynamoDBなら、DynamoDB Streamsで保存された注文を取り出して連絡します。連絡に失敗しても、記録が残っている間はやり直せます。アプリが保存と連絡を別々に行うと、片方だけ成功することがあるからです。',
        points: ['保存と連絡の、片方だけが成功する場合があること', 'リレーショナルDBなら、連絡する予定も注文と一緒に保存しておく方法があること'],
        terms: terms('DynamoDB Streams'),
      },
    ],
  },
  {
    id: 'secure-member-site',
    title: '攻撃から守る会員制サイト',
    difficulty: 2,
    field: 'security',
    focus: '抜け道のない防御',
    scenario: '会員制の情報サイトを運営している。最近、SQLインジェクションや不審なアクセスが増えていると指摘された。',
    requirements: [
      'SQLインジェクションなどの一般的なWeb攻撃をアプリに届く前に防ぎたい',
      'Webサーバーは複数台・複数AZで動かし、アクセスに合わせて台数を自動で増減したい',
      'Webサーバーには、インターネットから直接アクセスさせない',
      '会員情報はリレーショナルDBに保存し、DB障害時も自動で切り替えたい',
      'DBにはアプリからしかアクセスさせない',
      '前提：VPCは1つです。ロードバランサーはパブリックサブネット（インターネットと直接つながる範囲）に、WebサーバーとDBはプライベートサブネット（インターネットから直接つながらない範囲）に置きます。サブネットは、どちらも2つのアベイラビリティーゾーンに1つずつあり、図では1つの枠にまとめています。',
    ],
    network: {
      nodes: WEB_VPC,
    },
    palette: ['user', 'route53', 'cloudfront', 'waf', 'alb', 'ec2', 'rds', 'aurora', 's3', 'cognito'],
    checks: [
      { id: 'waf', label: 'WAFを通してからアプリへ届けている', hint: 'ユーザー→WAF→Webサーバー（EC2など）の経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'waf' }] } },
      { id: 'waf-only', label: 'WAFを迂回してアプリに届く経路が無い', hint: 'WAFを通らずにWebサーバー（EC2など）へ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'compute' }, through: { role: 'waf' } } },
      { id: 'lb', label: 'ロードバランサーで複数台に振り分けている', hint: 'ユーザー→ロードバランサー→Webサーバー（EC2など）の経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'load-balancer' }] } },
      { id: 'no-direct-web', label: 'Webサーバーへはロードバランサー経由でしか届かない', hint: 'ロードバランサーを通らずにWebサーバー（EC2など）へ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'compute' }, through: { role: 'load-balancer' } } },
      { id: 'autoscaling', label: 'Webサーバーの台数を自動で増減する', hint: 'Webサーバー（EC2など）にAuto Scalingが設定されていません', rule: { type: 'option', target: { role: 'compute' }, option: 'autoScaling', from: { role: 'client' } } },
      { id: 'web-az', label: 'Webサーバーを複数AZに配置している', hint: 'Webサーバー（EC2など）がマルチAZ配置になっていません', rule: { type: 'option', target: { role: 'compute' }, option: 'multiAz', from: { role: 'client' } } },
      { id: 'rdb', label: 'アプリからリレーショナルDBへ接続している', hint: 'ユーザーからアプリ（EC2など）を経由してRDBへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'compute' }] } },
      { id: 'db-az', label: 'DB障害時に自動フェイルオーバーできる', hint: 'RDBのマルチAZが有効になっていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'multiAz', from: { role: 'client' } } },
      { id: 'db-private', label: 'DBにはアプリを通してしかアクセスできない', hint: 'アプリ（EC2など）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 170, 40],
        ['waf', 'waf', 170, 180],
        ['alb', 'alb', 390, 180, ['multiAz']],
        ['ec2', 'ec2', 554, 180, ['autoScaling', 'multiAz']],
        ['db', 'rds', 746, 180, ['multiAz', 'backup']],
      ],
      [['u', 'dns'], ['u', 'waf'], ['waf', 'alb'], ['alb', 'ec2'], ['ec2', 'db']],
    ),
    modelAnswerNote: '実際のWAFはALBやCloudFrontに「関連付け」て使います。図では通り道として表しています。CloudFront＋WAFを前段に置くのもアリ。',
    reasons: [
      {
        id: 'waf-enough',
        question: 'WAFを入れれば、SQLインジェクションの対策は十分ですか',
        answer:
          '十分ではありません。WAFは攻撃らしい形を入口で止めますが、すり抜けるものもあります。根本の対策はアプリの側で、プレースホルダーを使ってSQLを組み立てます。アプリが使うDBのユーザーにも必要な権限だけを与えて、入られたときの被害を小さくします。',
        points: ['WAFで止められないものがあること', 'アプリの側でする対策'],
        terms: terms('WAF', 'SQLインジェクション', 'プレースホルダー'),
      },
      {
        id: 'waf-place',
        question: 'WAFを、どこに付けますか。その場所にした理由は何ですか',
        answer:
          'ALBに付けます。この構成では、アプリへの通信が必ずALBを通るので、そこで調べれば漏れがないからです。CloudFrontを前に置くなら、CloudFrontに付けて、利用者に近い所で止めます。そのときは、CloudFrontを通らずにALBへ直接来る通信を断る設定も要ります。',
        points: ['WAFを通らない道を残さないこと', '利用者に近い所で止めるよさ'],
        terms: terms('WAF'),
      },
      {
        id: 'db-password',
        question: 'アプリがDBにつなぐためのパスワードを、どこに置きますか',
        answer:
          'Secrets Managerに置きます。プログラムの中に書くと、コードを見られる人すべてに知られてしまうからです。WebサーバーにはIAMロールで、このパスワードを読む権限だけを渡します。パスワードを定期的に自動で変えることもできます。',
        points: ['プログラムの中に書かない理由', '誰が、どうやって読めるようにするか'],
        terms: terms('Secrets Manager', 'IAMロール'),
      },
    ],
  },
  {
    id: 'news-read-heavy',
    title: '読み取り中心のニュースサイト',
    difficulty: 2,
    field: 'web',
    focus: 'キャッシュと読み込みの分散',
    scenario: 'ニュースサイトを運営している。アクセスの9割以上が記事の閲覧で、大きな事件があると数分でアクセスが急増する。',
    requirements: [
      '記事の画像は大量にあり、表示を速くしたい',
      'アクセス急増に合わせてWebサーバーを自動で増やしたい',
      '記事DB（リレーショナルDB）への読み込み負荷を減らしたい',
      '読み込みはDBの複製でも処理できるようにしたい',
      '前提：VPCは1つです。ロードバランサーはパブリックサブネット（インターネットと直接つながる範囲）に、WebサーバーとDBはプライベートサブネット（インターネットから直接つながらない範囲）に置きます。サブネットは、どちらも2つのアベイラビリティーゾーンに1つずつあり、図では1つの枠にまとめています。',
    ],
    network: {
      nodes: WEB_VPC,
    },
    palette: ['user', 'route53', 'cloudfront', 'alb', 'ec2', 'lambda', 'rds', 'dynamodb', 'elasticache', 's3'],
    checks: [
      { id: 'images', label: '画像をCDN経由で配信している', hint: 'ユーザー→CDN→オブジェクトストレージの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ role: 'cdn' }] } },
      { id: 'lb', label: 'ロードバランサーで振り分けている', hint: 'ユーザー→ロードバランサー→Webサーバー（EC2など）の経路がないか、ロードバランサーを通らずにWebサーバーへ直接つながっています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'load-balancer' }] }, NO_LB_BYPASS] } },
      { id: 'autoscaling', label: 'アクセス急増に合わせて自動スケールする', hint: 'Webサーバー（EC2など）にAuto Scalingが設定されていません。要件はWebサーバーの台数を増やすことなので、この設定が無いLambdaではなく、EC2で描きましょう', rule: { type: 'option', target: { role: 'compute' }, option: 'autoScaling', from: { role: 'client' } } },
      {
        id: 'cache',
        label: 'キャッシュでDBへの読み込みを減らしている',
        hint: 'アプリから使うインメモリキャッシュ、またはアプリの前でページをキャッシュするCDNがありません',
        rule: {
          type: 'anyOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'in-memory-cache' }, via: [{ role: 'compute' }] },
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'cache' }] },
          ],
        },
      },
      { id: 'rdb', label: 'アプリを通して、記事をリレーショナルDBから読んでいる', hint: 'ユーザーからアプリ（EC2など）を経由してRDBへ届く経路がないか、アプリを通らずにDBやキャッシュへ届く経路があります', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'compute' }] }, { type: 'mustPass', from: { role: 'client' }, to: DATA, through: { role: 'compute' } }] } },
      { id: 'replica', label: '読み込みをDBの複製に逃がしている', hint: 'RDBにリードレプリカが設定されていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'readReplica', from: { role: 'client' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 20, 40],
        ['cf', 'cloudfront', 170, 180],
        ['s3', 's3', 170, 40],
        ['alb', 'alb', 390, 180],
        ['ec2', 'ec2', 554, 180, ['autoScaling', 'multiAz']],
        ['cache', 'elasticache', 746, 90],
        ['db', 'rds', 746, 250, ['multiAz', 'readReplica']],
      ],
      [['u', 'dns'], ['u', 'cf'], ['cf', 's3'], ['cf', 'alb'], ['alb', 'ec2'], ['ec2', 'cache'], ['ec2', 'db']],
    ),
    modelAnswerNote: 'CloudFrontで記事ページ自体を短時間キャッシュすると、急増時のサーバー負荷をさらに下げられます。',
    reasons: [
      {
        id: 'stale-cache',
        question: 'キャッシュを使うと、訂正した記事が古いまま表示されることがあります。どう扱いますか',
        answer:
          '古くてもよい時間を、種類ごとに決めます。画像はほとんど変わらないので長く、記事は1分ほどの短いTTLにします。急いで訂正するときは、その記事のキャッシュだけを消します。何分までなら古くてよいかは、記事の担当者と相談して決めます。',
        points: ['どのくらい古くてもよいかを、種類ごとに決めること', 'すぐに直したいときの方法'],
        terms: terms('TTL'),
      },
      {
        id: 'replica-lag',
        question: '読み込みを、DBの複製（リードレプリカ）に任せます。任せないほうがよい読み込みはありますか',
        answer:
          'あります。書いた直後に読む処理です。複製には少し遅れて反映されるので、編集者が保存した直後の画面は、元のDBから読みます。読者が記事を見る分は、少し遅れても困らないので、複製に任せます。',
        points: ['複製には、少し遅れて反映されること', '遅れて困る読み込みと、困らない読み込みの区別'],
        terms: terms('リードレプリカ'),
      },
      {
        id: 'sudden-peak',
        question: '大きな事件で、数分のうちにアクセスが急増します。どこで受け止めますか',
        answer:
          'まず、CloudFrontで受け止めます。事件のときは同じ記事に集中するので、短い時間でもキャッシュすれば、サーバーに届く数が大きく減るからです。サーバーは増え終わるまでに時間がかかるので、ふだんから台数に余裕を持たせ、早めに増え始めるようにします。',
        points: ['同じ記事に集中する、という特徴を生かすこと', 'サーバーが増えるまでの時間を、どう埋めるか'],
        terms: [],
      },
    ],
  },
  {
    id: 'container-members',
    title: 'コンテナアプリの会員サービス移行',
    difficulty: 3,
    field: 'web',
    focus: 'コンテナの運用、ログイン状態の共有',
    scenario: 'Dockerで動いている会員向けWebアプリを、オンプレのサーバーからAWSへ移したい。',
    requirements: [
      'コンテナはそのまま使いたい。サーバーのOS管理はしたくない',
      'アクセス量に合わせてコンテナ数を自動で増減し、AZ障害でも止めたくない',
      'ログインの仕組みは自前で作らず、マネージドサービスに任せたい',
      'ログイン状態（セッション）は複数のコンテナで共有したい',
      '会員データはリレーショナルDBに保存し、DB障害時も自動で切り替えたい',
      '前提：VPCは1つです。ロードバランサーはパブリックサブネット（インターネットと直接つながる範囲）に、コンテナとDBはプライベートサブネット（インターネットから直接つながらない範囲）に置きます。サブネットは、どちらも2つのアベイラビリティーゾーンに1つずつあり、図では1つの枠にまとめています。',
    ],
    network: {
      nodes: WEB_VPC,
    },
    palette: ['user', 'route53', 'alb', 'ec2', 'ecs', 'lambda', 'aurora', 'rds', 'dynamodb', 'elasticache', 'cognito'],
    checks: [
      { id: 'lb', label: 'ロードバランサーからコンテナへ振り分けている', hint: 'ユーザー→ロードバランサー→コンテナの経路がないか、ロードバランサーを通らずにコンテナへ直接つながっています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'container' }, via: [{ role: 'load-balancer' }] }, NO_LB_BYPASS] } },
      { id: 'autoscaling', label: 'コンテナ数を自動で増減する', hint: 'コンテナにAuto Scalingが設定されていません', rule: { type: 'option', target: { role: 'container' }, option: 'autoScaling', from: { role: 'client' } } },
      { id: 'az', label: 'コンテナを複数AZに配置している', hint: 'コンテナがマルチAZ配置になっていません', rule: { type: 'option', target: { role: 'container' }, option: 'multiAz', from: { role: 'client' } } },
      { id: 'auth', label: '認証をマネージドサービスに任せている', hint: 'ユーザーから認証サービスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'auth' } } },
      {
        id: 'session',
        label: 'セッションを共有ストアに置いている',
        hint: 'コンテナからセッションストア（インメモリキャッシュやNoSQL）への経路がありません',
        rule: { type: 'path', from: { role: 'client' }, to: { anyOf: [{ role: 'in-memory-cache' }, { role: 'nosql' }] }, via: [{ role: 'container' }] },
      },
      { id: 'rdb', label: 'コンテナから会員データをリレーショナルDBに保存している', hint: 'ユーザーからコンテナを経由してRDBへ届く経路がないか、コンテナを通らずにDBやセッションの置き場所へ届く経路があります', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'container' }] }, { type: 'mustPass', from: { role: 'client' }, to: DATA, through: { role: 'compute' } }] } },
      { id: 'db-az', label: 'DB障害時に自動フェイルオーバーできる', hint: 'RDBのマルチAZが有効になっていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'multiAz', from: { role: 'client' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 170, 40],
        ['auth', 'cognito', 150, 320, ['mfa']],
        ['alb', 'alb', 390, 180, ['multiAz']],
        ['ecs', 'ecs', 554, 180, ['autoScaling', 'multiAz']],
        ['cache', 'elasticache', 746, 90, ['multiAz']],
        ['db', 'aurora', 746, 250, ['multiAz', 'backup']],
      ],
      [['u', 'dns'], ['u', 'auth'], ['u', 'alb'], ['alb', 'ecs'], ['ecs', 'cache'], ['ecs', 'db']],
    ),
    modelAnswerNote: 'ALBにCognito認証を組み込む方法もあります。セッションはDynamoDBに置いても共有できます。',
    reasons: [
      {
        id: 'platform',
        question: 'コンテナを動かす場所を、どう選びますか。Kubernetesを使いますか',
        answer:
          'ECSを選び、Fargateで動かします。サーバーのOS管理をなくせて、1つのアプリを動かすには十分だからです。Kubernetesの設定や道具をすでに使っているなら、EKSにします。ただ、覚えることと更新の手間が増えるので、AWSへ移すだけなら選びません。',
        points: ['サーバーのOS管理を、誰がするか', 'チームが今使っているものと、これから覚えること'],
        terms: terms('Fargate', 'EKS'),
      },
      {
        id: 'session',
        question: 'ログインの状態（セッション）を、コンテナの中に置かないのはなぜですか',
        answer:
          'コンテナは、いつでも入れ替わるからです。中に置くと、台数が減ったり壊れたりしたときに、その人はログインし直しになります。ElastiCacheに出しておけば、どのコンテナが応答しても続きから使えます。DynamoDBに置いても、同じように共有できます。',
        points: ['コンテナが減ったり壊れたりしたとき、どうなるか', 'どのコンテナが応答しても同じに見えること'],
        terms: terms('セッション'),
      },
      {
        id: 'auth',
        question: 'ログインのしくみを自分で作らず、サービスに任せるのはなぜですか。任せて困ることはありますか',
        answer:
          'パスワードの保管や多要素認証を、自分で安全に保ち続けるのは大変だからです。Cognitoに任せれば、会員向けの機能に集中できます。困るのは移行です。今のパスワードは一括では取り込めないので、最初のログインのときに移すか、再設定してもらいます。',
        points: ['自分で作ったときに、背負い続けるもの', '今の会員のパスワードを、どう移すか'],
        terms: [],
      },
    ],
  },
  {
    id: 'internal-only-system',
    title: '社内だけで使う見積もりシステム',
    difficulty: 3,
    field: 'network',
    focus: '社内とAWSの接続、インターネットに出ない通信',
    scenario:
      '社員だけが使う見積もりシステムを、社内のサーバーからAWSへ移す。会社の決まりで、システムをインターネットに公開することも、システムからインターネットへ通信することもできない。',
    requirements: [
      '社内のネットワークとAWSを、VPNか専用線でつなぎ、社員はその接続を通してだけ使えるようにしたい',
      '社員からのアクセスは、ロードバランサーで複数のサーバーに振り分けたい',
      'ロードバランサー・サーバー・DBは、インターネットから直接つながらない場所に置きたい',
      '見積もりのデータはリレーショナルDBに保存し、DBにはサーバーからだけつなぎたい',
      '見積書のファイルはS3に保存する。S3への通信も、インターネットに出さずに行いたい',
      '図では、同じ役割のサブネットを1つの枠にまとめてよい（実際には、複数のアベイラビリティーゾーンに1つずつ作る）',
    ],
    palette: ['vpc', 'public-subnet', 'private-subnet', 'user', 'vpn', 'dx', 'igw', 'nat', 'vpce', 'alb', 'ec2', 'rds', 's3'],
    checks: [
      {
        id: 'link',
        label: '社員は、VPNか専用線を通してだけサーバーに届く',
        hint: 'VPNか専用線を通らずにサーバー（EC2）へ届く経路があります',
        rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'compute' }, through: SITE_LINK },
      },
      {
        id: 'lb',
        label: 'ロードバランサーでサーバーに振り分けている',
        hint: '社員（ユーザー）→ロードバランサー→サーバー（EC2）の経路がないか、VPNや専用線からサーバーへ直接つながっています',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'load-balancer' }] },
            // 社員からの直接の矢印は、上の link で見ている
            { type: 'noDirectEdge', from: SITE_LINK, to: SERVERS },
          ],
        },
      },
      {
        id: 'subnet',
        label: 'VPCの中に、プライベートサブネットを作っている',
        hint: 'VPCの枠の中に、プライベートサブネットの枠が必要です。社員（ユーザー）からサーバーまで、矢印もつなぎましょう',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' } },
            { type: 'placed', target: { role: 'private-subnet' }, in: { role: 'vpc' } },
          ],
        },
      },
      {
        id: 'private',
        label: 'ロードバランサー・サーバー・DBを、プライベートサブネットに置いている',
        hint: 'プライベートサブネットの枠の外に、ロードバランサー・サーバー（EC2）・DBのどれかがあります',
        rule: {
          type: 'placed',
          target: { anyOf: [{ role: 'load-balancer' }, { role: 'compute' }, { role: 'database' }] },
          in: { role: 'private-subnet' },
          from: { role: 'client' },
        },
      },
      {
        id: 'db',
        label: 'DBにはサーバーを通してしかつながらない',
        hint: 'サーバー（EC2）を通らずにDBへ届く経路があります',
        rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'rdb' }, through: { role: 'compute' } },
      },
      {
        id: 'endpoint',
        label: 'サーバーからS3への通信を、VPCエンドポイントだけに通している',
        hint: 'サーバー（EC2）→VPCエンドポイント→S3の順につなぎ、ほかの道を無くしましょう',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ role: 'compute' }, { role: 'vpc-endpoint' }] },
            { type: 'mustPass', from: { role: 'client' }, to: { role: 'object-storage' }, through: { role: 'vpc-endpoint' } },
          ],
        },
      },
      {
        id: 's3-place',
        label: 'S3を、VPCの外に置いている',
        hint: 'S3は、VPCの中には作れないサービスです。VPCの枠の外に置きましょう',
        rule: { type: 'placed', target: { role: 'object-storage' }, in: 'outside', from: { role: 'client' } },
      },
      {
        id: 'no-internet',
        label: 'インターネットへの出入口につないでいない',
        hint: 'インターネットゲートウェイかNATゲートウェイにつながっているか、サーバーまでまだ矢印がつながっていません',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' } },
            { type: 'noDirectEdge', from: { anyOf: [{ role: 'client' }, SITE_LINK, { role: 'load-balancer' }, { role: 'compute' }, { role: 'database' }, { role: 'vpc-endpoint' }] }, to: TO_INTERNET },
          ],
        },
      },
    ],
    modelAnswer: diagram(
      [
        ['vpc', 'vpc', 320, 20, [], [510, 370]],
        ['private', 'private-subnet', 332, 56, [], [486, 200]],
        ['u', 'user', 20, 120],
        ['vpn', 'vpn', 170, 120],
        ['alb', 'alb', 350, 120, ['multiAz']],
        ['ec2', 'ec2', 514, 120, ['autoScaling', 'multiAz']],
        ['db', 'rds', 680, 120, ['multiAz', 'backup']],
        ['vpce', 'vpce', 514, 296],
        ['s3', 's3', 860, 296, ['versioning']],
      ],
      [['u', 'vpn'], ['vpn', 'alb'], ['alb', 'ec2'], ['ec2', 'db'], ['ec2', 'vpce'], ['vpce', 's3']],
    ),
    modelAnswerNote:
      'S3へは、ゲートウェイ型のVPCエンドポイントを使う例です。サブネットの中には置かず、ルートテーブルにS3への道を足して使うので、サブネットの外に描いています。インターフェイス型を使うときは、サブネットの中に描きます。VPNの代わりに、専用線（Direct Connect）でつないでも満点です。',
    reasons: [
      {
        id: 'vpn-or-dx',
        question: '社内とAWSをつなぐ方法には、VPNと専用線（Direct Connect）があります。どう選びますか',
        answer:
          'まずVPNを選びます。今あるインターネットの回線の上に、暗号化した通信の道を短い期間で作れるからです。通信の量が多いときや、速さを安定させたいときは、専用線にします。ただし、回線の準備に時間がかかります。専用線をおもに使い、VPNを予備にする形もあります。',
        points: ['始めるまでの時間と、費用', '通信の量と、速さの安定'],
        terms: [],
      },
      {
        id: 'endpoint-or-nat',
        question: 'S3への通信を、NATゲートウェイではなくVPCエンドポイントに通すと、何がよくなりますか',
        answer:
          'インターネットに出る道を作らずに、S3へつなげます。S3用のゲートウェイ型なら、追加の料金もかかりません。NATゲートウェイは、通したデータの量にも料金がかかります。さらに、エンドポイントに付けるポリシーで、使えるバケットを会社のものだけに絞れます。',
        points: ['外へ出る道を作らずに済むこと', '料金の違い'],
        terms: terms('NATゲートウェイ', 'VPCエンドポイント', 'バケット'),
      },
      {
        id: 'link-down',
        question: '社内とAWSの接続が切れると、社員はシステムを使えません。どう備えますか',
        answer:
          'つなぐ道を2つ以上にします。AWSのVPN接続は、1つに2本のトンネルがあるので、両方を使えるように設定します。社内のルーターが1台だけだと、その故障で止まります。ルーターとVPN接続を2組用意し、片方が切れたら、もう片方へ切り替わるようにします。',
        points: ['AWSの側と、社内の側の両方で考えること', '切り替わることを、前もって試しておくこと'],
        terms: terms('トンネル'),
      },
    ],
  },
  {
    id: 'iot-sensor-pipeline',
    title: '工場センサーデータの収集',
    difficulty: 3,
    field: 'data',
    focus: '大量データの受け付けと保管',
    scenario: '工場にある1万台のセンサーが、1秒ごとに温度や振動のデータを送ってくる。',
    requirements: [
      '大量のデータを取りこぼさずに受け付けたい',
      '届いたデータをすぐ処理して、異常値なら担当者に通知したい',
      'センサーごとの最新値をダッシュボード用に保存したい（読み書きが非常に多い）',
      '生データはすべて長期保管したいが、古いものは安く置きたい',
      'サーバーは管理したくない',
    ],
    palette: ['device', 'user', 'apigw', 'kinesis', 'firehose', 'lambda', 'ec2', 'dynamodb', 'rds', 's3', 'sns', 'sqs'],
    checks: [
      { id: 'ingest', label: 'ストリーミングサービスでデータを受け付けている', hint: 'デバイスからストリーミングサービスへの経路がありません', rule: { type: 'path', from: { role: 'device' }, to: { role: 'stream' } } },
      { id: 'process', label: 'サーバーを管理せずに、ストリームのデータをすぐ処理している', hint: 'ストリーミングサービスからサーバーレスの処理（Lambda）への経路がないか、保管などの処理に、管理の要るEC2を使っています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'stream' }, to: { role: 'serverless' } }, NO_EC2] } },
      { id: 'latest', label: '処理を通して、最新値をNoSQLに保存している', hint: 'ストリーム→処理→NoSQLデータベースの経路がないか、デバイスかユーザーがDBへ直接つながっています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'stream' }, to: { role: 'nosql' }, via: [{ role: 'compute' }] }, NO_DIRECT_DATA] } },
      { id: 'alert', label: '異常値を担当者へ通知している', hint: 'ストリーム→処理→通知サービス→担当者の経路がありません', rule: { type: 'path', from: { role: 'stream' }, to: { role: 'client' }, via: [{ role: 'compute' }, { role: 'pubsub' }] } },
      { id: 'archive', label: '生データをオブジェクトストレージに保管している', hint: 'ストリーミングサービスからオブジェクトストレージへの経路がありません', rule: { type: 'path', from: { role: 'stream' }, to: { role: 'object-storage' } } },
      { id: 'lifecycle', label: '古いデータを安いストレージに移している', hint: 'オブジェクトストレージにライフサイクルルールが設定されていません', rule: { type: 'option', target: { role: 'object-storage' }, option: 'lifecycle', from: { role: 'device' } } },
    ],
    modelAnswer: diagram(
      [
        ['dev', 'device', 20, 180],
        ['ks', 'kinesis', 200, 180],
        ['fn', 'lambda', 400, 100],
        ['ddb', 'dynamodb', 600, 40],
        ['sns', 'sns', 600, 160],
        ['ops', 'user', 780, 160],
        ['fh', 'firehose', 400, 300],
        ['s3', 's3', 600, 300, ['lifecycle', 'encryption']],
      ],
      [['dev', 'ks'], ['ks', 'fn'], ['fn', 'ddb'], ['fn', 'sns'], ['sns', 'ops'], ['ks', 'fh'], ['fh', 's3']],
    ),
    modelAnswerNote: '実際にはデバイスの接続管理にAWS IoT Coreを前段に置くことが多いです。保管データはAthenaで分析できます。',
    reasons: [
      {
        id: 'stream',
        question: 'センサーのデータを、受け取ってそのままDBに書かないのはなぜですか',
        answer:
          '受け取る速さと、処理する速さを切り離すためです。毎秒1万件が届き続けるので、そのまま書くと、DBが少し遅れただけで取りこぼします。Kinesisに入れておけば、処理が止まっても標準で24時間は残るので、あとから追いつけます。同じデータを、通知と保管の両方に使えるのも利点です。',
        points: ['処理が遅れたり止まったりしたとき、データがどうなるか', '同じデータを、いくつもの処理で使えること'],
        terms: [],
      },
      {
        id: 'capacity',
        question: '毎秒1万件を受けるのに、ストリームの容量をどう決めますか',
        answer:
          '件数とデータの量の、両方で計算します。1本のシャードで受けられるのは、毎秒1,000件か1MBまでです。1万件なら最低10本、余裕を見て少し多めにします。パーティションキーは、センサーのIDにします。1万台に散らばって偏りにくく、同じセンサーのデータを順番に処理できるからです。',
        points: ['件数と量の、どちらが先に上限に届くか', '量が読めないなら、自動で増える方式（オンデマンド）もあること'],
        terms: terms('シャード', 'パーティションキー'),
      },
      {
        id: 'two-stores',
        question: '最新の値と生データを、別の場所に保存するのはなぜですか',
        answer:
          '使い方が違うからです。最新の値は、センサーごとに何度も読み書きするので、DynamoDBが向いています。生データは、あまり読まないのに増え続けるので、安いS3に置きます。さらに古いものは、ライフサイクルルールで、もっと安い保管先へ移します。',
        points: ['読み書きの回数と、データの量の違い', '長く保管する費用を、どう抑えるか'],
        terms: terms('ライフサイクルルール'),
      },
    ],
  },
  {
    id: 'csv-auto-import',
    title: '取引先から届くCSVの自動取り込み',
    difficulty: 1,
    field: 'async',
    focus: 'ファイルの到着をきっかけにした処理',
    scenario: '全国の取扱店から、売上のCSVが1日に数十回届く。届く時刻は決まっていない。今は担当者が1つずつ開いて、手作業でシステムに入力している。',
    requirements: [
      '取扱店がファイル置き場にCSVを置いたら、人が操作しなくても、すぐ取り込みを始めたい',
      '処理は1件あたり数秒で終わる。待っているだけのサーバーは動かしたくない',
      '売上はデータベースに保存し、店と日付で検索できるようにしたい',
      '取り込みに失敗した分は捨てずにキューに残し、直してからやり直したい',
      '元のCSVは1年保管し、そのあとは自動で消したい',
    ],
    palette: ['user', 'apigw', 's3', 'eventbridge', 'sqs', 'sns', 'lambda', 'ecs', 'ec2', 'dynamodb', 'rds'],
    checks: [
      { id: 'receive', label: 'CSVをオブジェクトストレージで受け取っている', hint: 'ユーザー（取扱店）からオブジェクトストレージへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' } } },
      {
        id: 'trigger',
        label: 'ファイルが置かれたことをきっかけに、サーバーレスかコンテナの処理を動かしている',
        hint: 'オブジェクトストレージからサーバーレスやコンテナの処理への経路がありません。矢印は、きっかけを送る側から処理へ向けます',
        rule: { type: 'path', from: { role: 'client' }, to: { anyOf: [{ role: 'serverless' }, { role: 'container' }] }, via: [{ role: 'object-storage' }] },
      },
      { id: 'save', label: '取り込みの処理から、売上をデータベースに保存している', hint: 'オブジェクトストレージ→処理（LambdaやEC2など）→データベースの経路がないか、処理を通らずにDBへ直接つながっています', rule: { type: 'allOf', rules: [{ type: 'path', from: { role: 'client' }, to: { role: 'database' }, via: [{ role: 'object-storage' }, { role: 'compute' }] }, NO_DIRECT_DATA] } },
      {
        id: 'failed',
        label: '取り込みに失敗した分をキューに残している',
        hint: 'ファイルの到着を受けるキューのデッドレターキューか、処理から失敗した分を送る別のキューがありません',
        rule: {
          type: 'anyOf',
          rules: [
            { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'object-storage' } },
            // 到着を受けるキューの先に、別のキューがある（デッドレターキューを別のアイコンで描いた図も含む）
            { type: 'path', from: { role: 'client' }, to: { role: 'queue' }, via: [{ role: 'object-storage' }, { role: 'queue' }] },
            {
              type: 'allOf',
              rules: [
                { type: 'path', from: { role: 'client' }, to: { role: 'queue' }, via: [{ role: 'object-storage' }, { role: 'compute' }] },
                // ファイルの到着を受けるキュー（処理の手前にあるもの）へ戻すだけでは、失敗した分を分けて残せない
                { type: 'reachableCount', from: { role: 'object-storage' }, target: { role: 'queue' }, min: 1, notReachableFrom: { from: { role: 'object-storage' }, avoiding: { role: 'compute' } } },
              ],
            },
          ],
        },
      },
      { id: 'expire', label: '古いCSVを自動で消している', hint: 'オブジェクトストレージにライフサイクルルールが設定されていません', rule: { type: 'option', target: { role: 'object-storage' }, option: 'lifecycle', from: { role: 'client' } } },
    ],
    modelAnswer: diagram(
      [
        ['shop', 'user', 20, 160],
        ['s3', 's3', 200, 160, ['lifecycle']],
        ['q', 'sqs', 380, 160, ['dlq']],
        ['fn', 'lambda', 560, 160],
        ['ddb', 'dynamodb', 740, 160, ['pitr']],
      ],
      [['shop', 's3'], ['s3', 'q'], ['q', 'fn'], ['fn', 'ddb']],
    ),
    modelAnswerNote:
      'S3からLambdaを直接動かしても作れます。そのときは、失敗した分を別のキューへ送る設定をLambdaに付けます。1件に30分（Lambdaを1回に動かせる上限）を超えそうなら、EventBridgeを通してECS（Fargate）のタスクを動かします。',
    reasons: [
      {
        id: 'trigger',
        question: 'ファイルが届いたことを、どうやって知りますか。決まった時刻に見に行く方法と比べて、何がよいですか',
        answer:
          'ファイルが置かれたときにS3が出す通知で、処理を始めます。見に行く方法だと、間隔を空ければ取り込みが遅れ、短くすればファイルがないのに動く回数が増えます。通知はふつう数秒で届きます。ただ、1分以上かかることもあるので、秒単位の約束はしません。',
        points: ['取り込みが始まるまでの時間と、無駄に動く回数の比較', '通知も、いつも同じ速さで届くとは限らないこと'],
        terms: [],
      },
      {
        id: 'loop',
        question: '処理の結果も、ファイルとして同じ置き場所に書き出すと、何が起こりますか',
        answer:
          '書き出したファイルがまた通知を出し、処理が自分を呼び続けるおそれがあります。Lambdaには繰り返しを見つけて止めるしくみもありますが、頼りきりにはしません。受け取り用と結果用でバケットを分けます。1つで済ませるなら、受け取り用のフォルダだけを通知の対象にします。',
        points: ['自分の出力が、自分を動かすきっかけになること', '受け取る場所と書き出す場所の分け方'],
        terms: terms('バケット'),
      },
      {
        id: 'bad-file',
        question: '届いたCSVに、形式の間違った行が混じっていました。どう扱いますか',
        answer:
          '先に全部の行を調べ、間違いがあれば1行も取り込みません。途中まで入ると、どこから続ければよいか分からなくなるからです。形式の間違いは、やり直しても直りません。理由を付けてよけておき、取扱店に直してもらいます。自動でやり直すのは、通信の失敗などだけにします。',
        points: ['途中まで取り込んだ状態を残さないこと', 'やり直せば直る失敗と、直らない失敗の区別'],
        terms: [],
      },
    ],
  },
  {
    id: 'spa-container-api',
    title: '画面とAPIを1つの入口にまとめる',
    difficulty: 2,
    field: 'web',
    focus: 'URLでの振り分け、外に出す範囲の絞り方',
    scenario:
      '貸し会議室の予約サービスを作る。画面はReactで作ったSPA、APIはコンテナで動かす。試作では画面とAPIのドメインが別々で、ブラウザがAPIの呼び出しを止めるエラー（CORSのエラー）に悩まされた。',
    requirements: [
      '画面もAPIも、同じ入口（同じドメイン）から届けたい',
      '画面のファイルは、サーバーを置かずに速く配信したい',
      'APIは動かし続けるコンテナで作り、サーバーのOS管理はしたくない',
      'コンテナは複数台に振り分け、アクセスに合わせて自動で増減したい',
      '予約はリレーショナルDBに保存し、DBにはAPIからだけつなぎたい',
      '入口を通らずに、画面のファイルやAPIへ直接アクセスされないようにしたい',
      '前提：VPCは1つです。ロードバランサーはパブリックサブネット（インターネットと直接つながる範囲）に、コンテナとDBはプライベートサブネット（インターネットから直接つながらない範囲）に置きます。サブネットは、どちらも2つのアベイラビリティーゾーンに1つずつあり、図では1つの枠にまとめています。',
    ],
    network: {
      nodes: WEB_VPC,
    },
    palette: ['user', 'route53', 'cloudfront', 'waf', 's3', 'alb', 'apigw', 'ecs', 'ec2', 'lambda', 'aurora', 'rds'],
    checks: [
      { id: 'spa', label: '画面をCDN経由で配信している', hint: 'ユーザー→CDN→静的ホスティングの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'static-hosting' }, via: [{ role: 'cdn' }] } },
      {
        id: 'api',
        label: '画面と同じCDNを通して、APIも届けている',
        hint: 'ユーザー→CDN→コンテナの経路が無いか、画面とは別のCDNになっています。画面を配るCDNから、APIへも振り分けましょう',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'container' }, via: [{ role: 'cdn' }] },
            {
              type: 'anyOf',
              rules: [
                { type: 'reachableCount', from: { role: 'client' }, target: { role: 'cdn' }, min: 1, reaches: [{ role: 'static-hosting' }, { role: 'container' }] },
                // CDNから画面をまだ配っていない図は spa で不合格にするので、ここでは重ねて減点しない
                { type: 'noDirectEdge', from: { role: 'cdn' }, to: { role: 'static-hosting' } },
              ],
            },
          ],
        },
      },
      {
        id: 'balance',
        label: 'コンテナへ振り分ける役を置いている',
        hint: 'コンテナの手前にロードバランサー（またはAPIサービス）がないか、CDNからコンテナへ直接つながっています',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'container' }, via: [{ anyOf: [{ role: 'load-balancer' }, { role: 'api' }] }] },
            // ユーザーやDNSからの直接の矢印は、下の one-entrance で見ている
            { type: 'noDirectEdge', from: { role: 'cdn' }, to: SERVERS },
          ],
        },
      },
      { id: 'autoscaling', label: 'コンテナ数を自動で増減する', hint: 'コンテナにAuto Scalingが設定されていません', rule: { type: 'option', target: { role: 'container' }, option: 'autoScaling', from: { role: 'client' } } },
      {
        id: 'one-entrance',
        label: 'CDNを通らずに、画面のファイルやAPIへ届く経路が無い',
        hint: 'CDNを通らずに、画面のファイルの置き場所かAPIの処理へ届く経路があります',
        rule: { type: 'mustPass', from: { role: 'client' }, to: { anyOf: [{ role: 'static-hosting' }, { role: 'compute' }] }, through: { role: 'cdn' } },
      },
      { id: 'rdb', label: '予約をリレーショナルDBに保存している', hint: 'ユーザーからコンテナを経由してRDBへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'container' }] } },
      { id: 'db-private', label: 'DBにはAPIを通してしかアクセスできない', hint: 'APIの処理（ECSなど）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 20, 40],
        ['cf', 'cloudfront', 170, 180],
        ['s3', 's3', 170, 40],
        ['alb', 'alb', 390, 180, ['multiAz']],
        ['ecs', 'ecs', 554, 180, ['autoScaling', 'multiAz']],
        ['db', 'aurora', 746, 180, ['multiAz', 'backup']],
      ],
      [['u', 'dns'], ['u', 'cf'], ['cf', 's3'], ['cf', 'alb'], ['alb', 'ecs'], ['ecs', 'db']],
    ),
    modelAnswerNote:
      'CloudFrontで、/api/ で始まるURLだけをALBへ振り分けます。VPCオリジンという機能を使うと、ALBをインターネットに出さずに、CloudFrontからだけ届くようにできます。ALBの代わりにAPI Gatewayを置く形や、WAFを前段に置く形もあります。',
    reasons: [
      {
        id: 'one-domain',
        question: '画面とAPIを別々のドメインで公開すると、何に困りますか。同じドメインにすると、どう変わりますか',
        answer:
          '別々だと、CORSの許可をAPIに設定しないと、ブラウザが画面に結果を渡しません。許可を広げすぎると、知らないサイトの画面からも結果を読まれるおそれがあります。CloudFrontでURLごとに画面とAPIへ振り分ければ、同じドメインになり、この許可は要らなくなります。',
        points: ['ブラウザが、違うドメインへの呼び出しを確かめること', '1つの入口から、画面とAPIへ振り分ける方法'],
        terms: terms('CORS'),
      },
      {
        id: 'network',
        question: 'APIのコンテナとDBを、プライベートサブネットに置くのはなぜですか。入口を通らない通信は、どう防ぎますか',
        answer:
          'インターネットから直接つながらないようにするためです。ALBも、VPCオリジンを使えば外に出さずに済みます。そのうえで、セキュリティグループを使って、コンテナはALBから、DBはコンテナからの通信だけを通します。外に開く入口は、CloudFrontだけになります。',
        points: ['外に開く所を、1か所に絞ること', '層ごとに、通信を許す相手を決めること'],
        terms: terms('サブネット', 'VPCオリジン', 'セキュリティグループ'),
      },
      {
        id: 'language',
        question: 'APIを作る言語やフレームワークを、どう選びますか。コンテナで動かすことは、選び方に関係しますか',
        answer:
          '作る人たちが慣れていて、長く直していけるものを選びます。Javaの経験者が多ければ、JavaとSpring Bootにします。コンテナは、どの言語でも同じように動かせます。動かし続けるので、起動に時間のかかるフレームワークでも困りにくいです。Lambdaなら、起動の速さも気にします。',
        points: ['作る人と、これから直していく人に合うこと', '動かす場所によって、起動の速さの大切さが変わること'],
        terms: terms('Spring Boot'),
      },
    ],
  },
  {
    id: 'support-chat',
    title: 'すぐ届くサポートチャット',
    difficulty: 2,
    field: 'web',
    focus: 'サーバーから画面への送信',
    scenario:
      '通販サイトに、利用者とサポート担当者がやり取りするチャットを付けたい。試作では、画面が10秒ごとに新着を確認していた。返事が遅れて見えるうえ、新着がないときのアクセスがほとんどだった。',
    requirements: [
      '新しいメッセージは、画面からの確認を待たずに、サーバーから相手の画面へすぐ送りたい',
      'ログインした人だけが使えるようにしたい',
      'やり取りの履歴を保存し、あとから読み返せるようにしたい。DBはインターネットから直接触れないようにしたい',
      '新しい問い合わせが来たら、画面を開いていない担当者にもメールで知らせたい',
      'サーバーのOS管理はしたくない',
    ],
    palette: ['user', 'cognito', 'apigw', 'alb', 'lambda', 'ecs', 'ec2', 'dynamodb', 'rds', 'elasticache', 'sns', 'sqs'],
    checks: [
      {
        id: 'entrance',
        label: '入口を通して、OS管理の要らない処理を動かしている',
        hint: 'ユーザー→APIサービス（またはロードバランサー）→サーバーレスやコンテナの経路がありません',
        rule: { type: 'path', from: { role: 'client' }, to: { anyOf: [{ role: 'serverless' }, { role: 'container' }] }, via: [{ anyOf: [{ role: 'api' }, { role: 'load-balancer' }] }] },
      },
      {
        id: 'push',
        label: 'サーバーから相手の画面へ、新着を送っている',
        hint: '処理→入口（APIサービスやロードバランサー）→ユーザーの矢印がありません。送り返す向きの矢印も描きましょう',
        rule: { type: 'path', from: { role: 'compute' }, to: { role: 'client' }, via: [{ anyOf: [{ role: 'api' }, { role: 'load-balancer' }] }] },
      },
      { id: 'auth', label: '認証サービスでログインしている', hint: 'ユーザーから認証サービスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'auth' } } },
      { id: 'history', label: 'やり取りの履歴をデータベースに保存している', hint: 'ユーザーから処理（LambdaやEC2など）を経由してデータベースへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'database' }, via: [{ role: 'compute' }] } },
      { id: 'db-private', label: 'DBやキャッシュには処理を通してしかアクセスできない', hint: '処理（LambdaやEC2など）を通らずに、DBやキャッシュへ届く経路があります', rule: { type: 'allOf', rules: [{ type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } }, NO_DIRECT_DATA] } },
      { id: 'mail', label: '新しい問い合わせを担当者へ通知している', hint: '処理→通知サービス→担当者（ユーザー）の経路がありません', rule: { type: 'path', from: { role: 'compute' }, to: { role: 'client' }, via: [{ role: 'pubsub' }] } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['auth', 'cognito', 200, 40],
        ['ws', 'apigw', 260, 180, ['throttling']],
        ['fn', 'lambda', 500, 180],
        ['ddb', 'dynamodb', 720, 180, ['pitr']],
        ['sns', 'sns', 500, 340],
        ['staff', 'user', 260, 340],
      ],
      [['u', 'auth'], ['u', 'ws'], ['ws', 'fn'], ['fn', 'ws'], ['ws', 'staff'], ['fn', 'ddb'], ['fn', 'sns'], ['sns', 'staff']],
    ),
    modelAnswerNote:
      'API GatewayのWebSocket APIを使う例で、担当者からの返信も同じ道を逆にたどります。ALBとECSでも作れます。その場合は、相手が別のコンテナにつながっていることがあるので、ElastiCacheなどを通してコンテナ同士で新着を伝えます。',
    reasons: [
      {
        id: 'websocket',
        question: '画面が何度も新着を確認しに行く方法と、つないだままにしてサーバーから送る方法を、どう使い分けますか',
        answer:
          'すぐ届けたいチャットでは、つないだままにするWebSocketを選びます。確認しに行く方法は、間隔の分だけ遅れ、新着がなくてもアクセスが増えるからです。ただ、作りは簡単で、接続の管理も要りません。数分遅れても困らないお知らせなら、確認しに行く方法で足ります。',
        points: ['どのくらい早く届いてほしいか', 'つないだままにすると増える手間'],
        terms: terms('WebSocket'),
      },
      {
        id: 'find-connection',
        question: 'たくさんの人が同時につないでいます。担当者の返信を、どうやってその利用者の画面へ届けますか',
        answer:
          'つながったときに、利用者と接続の番号の組をDynamoDBに記録しておきます。返信が来たら、その人の番号を調べて送ります。スマホとPCで同時に開く人もいるので、番号は何個でも持てるようにします。もう切れた番号に送ると失敗するので、そのときは記録から消します。',
        points: ['誰がどの接続を使っているかを、覚えておく場所', '切れた接続が、記録に残ること'],
        terms: [],
      },
      {
        id: 'disconnected',
        question: '電波が悪くて接続が切れている間に、返信が届きました。その返信はどうなりますか',
        answer:
          'なくなりません。相手に送る前に、必ず履歴へ保存するからです。画面は、切れたら自動でつなぎ直し、最後に受け取ったものより新しい履歴を読み込みます。API Gatewayの接続は、長くても2時間、何も流れなければ10分で切れるので、つなぎ直しは必ず作っておきます。',
        points: ['送ることと、保存することの順番', 'つなぎ直したあとに、抜けた分をどう埋めるか'],
        terms: [],
      },
    ],
  },
  {
    id: 'tenant-documents',
    title: '会社ごとに分ける書類の共有サービス',
    difficulty: 3,
    field: 'security',
    focus: '契約者（テナント）ごとのデータの分け方',
    scenario:
      'たくさんの会社が契約して使う、請求書や契約書の共有サービスを作る。画面はSPAで、どの会社も同じ画面を使う。ほかの会社の書類が一度でも見えたら、信用を失ってしまう。',
    requirements: [
      '画面は、サーバーを置かずに速く配信したい',
      'ログインした人だけが使えて、どの会社の人かもログインの情報から決めたい',
      '書類は、APIがその人の会社を確かめてから渡したい',
      '画面のファイルと、お客さまの書類は、置き場所（バケット）を分けたい',
      '書類を誤って上書きしても、前の版に戻せるようにしたい',
      '誰がいつどの書類を開いたかをデータベースに記録したい。DBはインターネットから直接触れないようにしたい',
    ],
    palette: ['user', 'cognito', 'cloudfront', 'waf', 's3', 'apigw', 'alb', 'lambda', 'ecs', 'ec2', 'dynamodb', 'rds'],
    checks: [
      { id: 'spa', label: '画面をCDN経由で配信している', hint: 'ユーザー→CDN→静的ホスティングの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'static-hosting' }, via: [{ role: 'cdn' }] } },
      { id: 'auth', label: '認証サービスでログインしている', hint: 'ユーザーから認証サービスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'auth' } } },
      {
        id: 'api',
        label: 'APIの入口を通して処理を呼んでいる',
        hint: 'ユーザー→APIサービス（またはロードバランサー）→処理（LambdaやEC2など）の経路がありません',
        rule: { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ anyOf: [{ role: 'api' }, { role: 'load-balancer' }] }] },
      },
      { id: 'documents', label: '会社を確かめるAPIの処理から、書類を扱っている', hint: 'ユーザーからAPIの処理（LambdaやEC2など）を経由してオブジェクトストレージへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ role: 'compute' }] } },
      {
        id: 'separate',
        label: '画面のファイルと書類の置き場所を分けている',
        hint: '画面用と書類用の、2つのオブジェクトストレージに分かれていません。画面用には、書類を扱う処理からつながないようにしましょう',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'reachableCount', from: { role: 'client' }, target: { role: 'object-storage' }, min: 2 },
            // 画面用 = 書類を扱う処理からは届かないもの。処理からCDNやユーザーへ戻る矢印の先は、処理が扱う先とみなさない
            {
              type: 'reachableCount',
              from: { role: 'client' },
              target: { role: 'object-storage' },
              min: 1,
              notReachableFrom: { from: { role: 'compute' }, avoiding: { anyOf: [{ role: 'cdn' }, { role: 'client' }] } },
            },
          ],
        },
      },
      { id: 'versioning', label: '書類を前の版に戻せる', hint: 'APIの処理からつながる、書類用のストレージのバージョニングが有効になっていません', rule: { type: 'option', target: { role: 'object-storage' }, option: 'versioning', from: { role: 'compute' } } },
      { id: 'audit', label: '書類を開いた記録をデータベースに残している', hint: 'ユーザーからAPIの処理（LambdaやEC2など）を経由してデータベースへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'database' }, via: [{ role: 'compute' }] } },
      { id: 'db-private', label: 'DBにはAPIの処理を通してしかアクセスできない', hint: '処理（LambdaやEC2など）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['auth', 'cognito', 200, 320, ['mfa']],
        ['cf', 'cloudfront', 200, 40],
        ['web', 's3', 400, 40],
        ['api', 'apigw', 200, 180, ['throttling']],
        ['fn', 'lambda', 400, 180],
        ['docs', 's3', 600, 120, ['versioning', 'encryption']],
        ['ddb', 'dynamodb', 600, 260, ['pitr']],
      ],
      [['u', 'auth'], ['u', 'cf'], ['cf', 'web'], ['u', 'api'], ['api', 'fn'], ['fn', 'docs'], ['fn', 'ddb']],
    ),
    modelAnswerNote:
      '大きな書類は、APIが会社を確かめてから署名付きURLを渡し、S3と直接やり取りする形にもできます（ユーザーから書類用S3への矢印を足しても満点です）。会社ごとにバケットを分ける方法もあります。',
    reasons: [
      {
        id: 'share-or-split',
        question: '会社ごとの分け方には、置き場所やDBを丸ごと分ける方法と、共有して中で分ける方法があります。どう選びますか',
        answer:
          '基本は共有して、会社IDで分けます。会社が増えても作るものが増えず、費用も運用も軽いからです。弱点は、絞り込みを1か所忘れただけで、ほかの会社の分が見えることです。そこで、権限でも止めます。契約や決まりで完全な分離が要る会社だけ、丸ごと分けます。',
        points: ['会社が増えたときの、費用と運用の手間', '共有する方法の弱い所と、その補い方'],
        terms: [],
      },
      {
        id: 'code-mistake',
        question: 'プログラムの書き間違いで、ほかの会社の書類を渡してしまうことを、どう防ぎますか',
        answer:
          '書き間違えても渡せないように、権限の側でも止めます。処理のたびに、その会社の範囲だけを使える一時的な権限に切り替えます。S3は会社IDで始まる名前、DynamoDBは会社IDの付いたデータだけに絞れます。ほかの会社の書類を開けないことを確かめるテストも、自動で動かします。',
        points: ['プログラムと権限の、2か所で止めること', '開けないことを、くり返し確かめる方法'],
        terms: terms('一時的な権限'),
      },
      {
        id: 'forwarded-url',
        question: '書類を開くためのURLが、社外の人に転送されました。中身を見られてしまいますか。どう備えますか',
        answer:
          '署名付きURLなら、期限の中では、URLを知っている人は誰でも開けます。そこで期限を数分にして、開くたびに会社を確かめ、新しく作ります。特に大事な書類は、URLを渡さず、ログインを確かめるAPIから返します。誰にいつ渡したかも記録し、あとから調べられるようにします。',
        points: ['URLを知っているだけで開けるかどうか', '見られる時間を短くし、記録を残すこと'],
        terms: terms('署名付きURL'),
      },
    ],
  },
  {
    id: 'multi-region-dr',
    title: '東京が止まっても使える安否確認',
    difficulty: 3,
    field: 'resilience',
    focus: '2つのリージョンでの災害対策',
    scenario:
      '会社向けの安否確認サービスを運営している。大きな地震のときにこそ使われるのに、システムは東京リージョンにしかない。東京リージョンが丸ごと止まっても、大阪リージョンで続けられるようにしたい。',
    requirements: [
      '利用者が開くURLは変えずに、DNSで行き先を切り替えて、数分以内に大阪へ移りたい',
      '大阪にも、東京と同じように動く入口と処理を用意したい',
      '回答は社員番号で1件ずつ読み書きするだけ。災害の直後は大量に届くので、それに耐えるデータベースにしたい',
      '切り替えた直後から、それまでの回答が見えて、新しい回答も登録できるようにしたい',
      '処理は、使った分だけ払う形にしたい。ふだんはほとんど使われない',
      'DBはインターネットから直接触れないようにしたい',
      '前提：東京と大阪の2つのリージョンを使います。入口・処理・DBは、どちらかのリージョンの中に置きます。DNSは、リージョンに属さないサービスなので、枠の外に置きます。リージョンの中のVPCは、図では省いています。',
    ],
    network: {
      nodes: named(
        diagram(
          [
            ['tokyo', 'region', 384, 20, [], [512, 120]],
            ['osaka', 'region', 384, 260, [], [512, 120]],
          ],
          [],
        ).nodes,
        { tokyo: '東京リージョン', osaka: '大阪リージョン' },
      ),
    },
    palette: ['user', 'route53', 'cloudfront', 'apigw', 'alb', 'lambda', 'ec2', 'dynamodb', 'rds', 's3', 'sqs'],
    checks: [
      { id: 'dns', label: '利用者がDNSで行き先を調べている', hint: 'ユーザーからDNSサービスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'dns' } } },
      {
        id: 'two-entrances',
        label: 'DNSから、2つのリージョンの入口へ案内している',
        hint: 'DNSサービスから矢印をたどって届く入口（APIサービスやロードバランサー）が2つ以上ありません。DNSから、東京用と大阪用の入口へ矢印を引きましょう',
        rule: { type: 'reachableCount', from: { role: 'dns' }, target: { anyOf: [{ role: 'api' }, { role: 'load-balancer' }] }, min: 2 },
      },
      {
        id: 'two-computes',
        label: '処理を2つのリージョンに用意している',
        hint: 'ユーザーから届く処理（LambdaやEC2など）が2つ以上無いか、片方がデータベースにつながっていません。東京用と大阪用を、どちらもデータベースまで描きましょう',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'reachableCount', from: { role: 'client' }, target: { role: 'compute' }, min: 2 },
            {
              type: 'anyOf',
              rules: [
                { type: 'reachableCount', from: { role: 'client' }, target: { role: 'compute' }, min: 2, reaches: [{ role: 'nosql' }] },
                // どの処理もNoSQLにつないでいない図は data で不合格にするので、ここでは重ねて減点しない
                { type: 'noDirectEdge', from: { role: 'compute' }, to: { role: 'nosql' } },
              ],
            },
          ],
        },
      },
      {
        id: 'pay-per-use',
        label: '使った分だけ払う処理を、入口から呼んでいる',
        hint: 'ユーザー→入口（APIサービスやロードバランサー）→サーバーレスの経路がありません',
        rule: { type: 'path', from: { role: 'client' }, to: { role: 'serverless' }, via: [{ anyOf: [{ role: 'api' }, { role: 'load-balancer' }] }] },
      },
      { id: 'data', label: '回答をスケールしやすいNoSQLに保存している', hint: 'ユーザーから処理（LambdaやEC2など）を経由してNoSQLデータベースへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'nosql' }, via: [{ role: 'compute' }] } },
      { id: 'replicate', label: '回答を両方のリージョンで読み書きできる', hint: 'NoSQLデータベースのグローバルテーブルが有効になっていません', rule: { type: 'option', target: { role: 'nosql' }, option: 'globalTables', from: { role: 'client' } } },
      { id: 'db-private', label: 'DBには処理を通してしかアクセスできない', hint: '処理（LambdaやEC2など）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 200, 180],
        ['apiT', 'apigw', 400, 60, ['throttling']],
        ['fnT', 'lambda', 580, 60],
        ['ddbT', 'dynamodb', 760, 60, ['globalTables', 'pitr']],
        ['apiO', 'apigw', 400, 300, ['throttling']],
        ['fnO', 'lambda', 580, 300],
        ['ddbO', 'dynamodb', 760, 300, ['globalTables', 'pitr']],
      ],
      [['u', 'dns'], ['dns', 'apiT'], ['apiT', 'fnT'], ['fnT', 'ddbT'], ['dns', 'apiO'], ['apiO', 'fnO'], ['fnO', 'ddbO']],
    ),
    modelAnswerNote:
      'Route 53が東京の入口を見張り、応答がなくなると大阪へ案内します。どちらの枠に置いたかは採点せず、入口と処理が2組あるかを見ます。グローバルテーブルは、1つのアイコンにまとめて描いても構いません。CloudFrontを前に置く形もありますが、CloudFrontだけの自動切り替えは回答の登録（POST）に効かないので、Route 53での切り替えと組み合わせます。',
    reasons: [
      {
        id: 'switch-time',
        question: '東京が止まってから、利用者が大阪につながるまで、どのくらいかかりますか。それは何で決まりますか',
        answer:
          '3分ほどを見込みます。Route 53のヘルスチェックは、標準では30秒ごとに調べ、3回続けて失敗すると切り替えます。ここまでで約90秒です。さらに、前の行き先を端末が覚えている時間（TTL）が加わり、60秒なら合わせて約2分半です。急ぐなら、10秒ごとの確認にします。',
        points: ['止まったと判断するまでの時間', '端末が、前の行き先を覚えている時間'],
        terms: terms('ヘルスチェック'),
      },
      {
        id: 'last-second',
        question: '東京が止まる直前に登録された回答は、大阪で必ず見られますか',
        answer:
          '必ずとは言えません。回答はふつう1秒以内に大阪へ写りますが、写る前に止まると、しばらく見えません。安否確認なら、もう一度答えてもらえば済むので、これで足ります。1件も欠かせないなら、別のリージョンにも書き終えてから応答する方式にします。その分、登録は遅くなります。',
        points: ['写し終わる前に止まる場合があること', '欠けたときの困り方と、登録の速さの釣り合い'],
        terms: terms('リージョン'),
      },
      {
        id: 'how-much',
        question: 'どのくらい手厚く備えるかを、どう決めますか。別のリージョンへのバックアップだけでは、足りませんか',
        answer:
          '止まってよい時間（RTO）と、失ってよいデータの量（RPO）で決めます。バックアップから作り直す方法は安いですが、戻るまで1日近くかかることもあり、地震の直後には間に合いません。そこで大阪でも動かしておきます。サーバーレスなら、待っている間の費用はわずかです。',
        points: ['止まってよい時間と、失ってよい量を先に決めること', '誤って消したデータは大阪からも消えるので、バックアップも別に要ること'],
        terms: terms('RTO', 'RPO'),
      },
    ],
  },
  {
    id: 'server-log-archive',
    title: 'サーバーのログを集めて残す',
    difficulty: 1,
    field: 'resilience',
    focus: 'ログの集め方、エラーの通知、長期の保管',
    scenario: '社内の業務システムをEC2数台で動かしている。ログは各サーバーの中にしかなく、調べるときは1台ずつ入って探している。先月はサーバーが壊れ、原因を調べるためのログも一緒になくなった。',
    requirements: [
      'サーバーが壊れても残るように、ログを監視サービスに集めて、まとめて検索したい',
      '「ERROR」と書かれた行が急に増えたら、担当者にメールで知らせたい',
      'ログは社内の決まりで5年残す。古いものはめったに見ないので、自動で安い保管先へ移したい',
      '集めたログは、監視サービスから保管先へ自動で流し続けたい。運ぶプログラムは作りたくない',
      '前提：VPCは1つです。EC2はプライベートサブネット（インターネットから直接つながらない範囲）にあります。監視サービスや保管先はVPCの外にあります。EC2から監視サービスへは通信できるものとします。サブネットは、どちらも2つのアベイラビリティーゾーンに1つずつあり、図では1つの枠にまとめています。',
    ],
    network: {
      nodes: diagram(
        [
          ['vpc', 'vpc', 20, 20, [], [360, 370]],
          ['private', 'private-subnet', 32, 56, [], [168, 322]],
          ['public', 'public-subnet', 212, 56, [], [156, 322]],
        ],
        [],
      ).nodes,
    },
    palette: ['user', 'ec2', 'cloudwatch', 'sns', 'firehose', 'kinesis', 'lambda', 's3', 'dynamodb', 'rds'],
    checks: [
      // 始点は、ログを出すサーバーそのもの。役割（compute）にすると、飾りのLambdaから始まる図でも合格してしまう
      { id: 'collect', label: 'サーバーのログを、外の監視サービスに集めている', hint: 'サーバー（EC2）から監視サービスへの経路がありません', rule: { type: 'path', from: { service: 'ec2' }, to: { role: 'monitoring' } } },
      { id: 'alarm', label: 'エラーが増えたらアラームが鳴る', hint: '監視サービスにアラームが設定されていません', rule: { type: 'option', target: { role: 'monitoring' }, option: 'alarm', from: { service: 'ec2' } } },
      { id: 'notify', label: 'アラームから担当者へ通知している', hint: '監視サービス→通知サービス→担当者の経路がありません', rule: { type: 'path', from: { service: 'ec2' }, to: { role: 'client' }, via: [{ role: 'monitoring' }, { role: 'pubsub' }] } },
      {
        id: 'archive',
        label: '集めたログを、長く残す保管先へ送っている',
        hint: '監視サービスからオブジェクトストレージへ、ログが届く経路がありません。通知サービスや担当者の先につなぐと、残るのは通知だけです',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { service: 'ec2' }, to: { role: 'object-storage' }, via: [{ role: 'monitoring' }] },
            { type: 'noDirectEdge', from: { anyOf: [{ role: 'pubsub' }, { role: 'client' }] }, to: { anyOf: [{ role: 'object-storage' }, { role: 'stream-delivery' }, { role: 'stream' }] } },
          ],
        },
      },
      {
        id: 'no-program',
        label: '保管先へは、運ぶプログラムを作らずに流している',
        hint: '配信サービス（Firehose）を通らずに保管先へ届く経路があるか、Lambdaがログを運んでいます。監視サービスからの書き出しは、続けて残す使い方には向きません',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'mustPass', from: { service: 'ec2' }, to: { role: 'object-storage' }, through: { role: 'stream-delivery' } },
            { type: 'noDirectEdge', from: { role: 'serverless' }, to: { anyOf: [{ role: 'object-storage' }, { role: 'stream-delivery' }, { role: 'stream' }] } },
          ],
        },
      },
      { id: 'lifecycle', label: '古いログを自動で安い保管先へ移している', hint: 'オブジェクトストレージにライフサイクルルールが設定されていません', rule: { type: 'option', target: { role: 'object-storage' }, option: 'lifecycle', from: { service: 'ec2' } } },
    ],
    modelAnswer: diagram(
      [
        ['ec2', 'ec2', 56, 180],
        ['cw', 'cloudwatch', 440, 180, ['alarm']],
        ['sns', 'sns', 580, 60],
        ['ops', 'user', 730, 60],
        ['fh', 'firehose', 580, 300],
        ['s3', 's3', 730, 300, ['lifecycle']],
      ],
      [['ec2', 'cw'], ['cw', 'sns'], ['sns', 'ops'], ['cw', 'fh'], ['fh', 's3']],
    ),
    modelAnswerNote:
      'サーバーには、ログを送るソフト（CloudWatchエージェント）を入れます。「ERROR」の行は、CloudWatchの設定（メトリクスフィルター）で数えて、アラームにします。集めたログは、届いたそばからFirehoseへ渡す設定ができ、FirehoseがS3へ書き込みます。CloudWatchからS3へ書き出す機能もありますが、1回ずつの作業で、続けて残す使い方はAWSもすすめていません。ログを分析にも使うなら、CloudWatchとFirehoseの間にKinesis Data Streamsを挟む形もあります。',
    reasons: [
      {
        id: 'outside',
        question: 'ログを、サーバーの中に置いたままにしないのはなぜですか',
        answer:
          'サーバーと一緒になくなるからです。故障や台数の入れ替えでサーバーが消えると、原因を調べる手がかりも消えます。外に集めておけば、何台分でもまとめて検索できます。もし誰かに侵入されても、送り終えたログは、そのサーバーからは消せないようにしておけます。',
        points: ['ログがいちばん要るのは、サーバーに何かあったときだということ', 'サーバーが複数あるときの探しやすさ'],
        terms: [],
      },
      {
        id: 'two-places',
        question: '5年分のログを、検索に使う場所にすべて置いておかないのはなぜですか。残す期間はどう決めますか',
        answer:
          '長く置くほど、保管の費用が増えるからです。よく調べる直近の分だけを検索できる所に置き、たとえば30日で消します。古い分はS3に残し、日数がたったら安い保管先へ移します。いちばん安い所は、取り出すのに半日ほどかかることがあるので、急いで見たい期間の分は移しません。',
        points: ['よく見る期間と、残す決まりの期間を分けて考えること', '安い保管先ほど、取り出すのに時間がかかること'],
        terms: [],
      },
      {
        id: 'too-many-alerts',
        question: 'エラーの通知が多すぎて、だれも見なくなりました。どう直しますか',
        answer:
          'すぐに人が動く必要があるものだけを知らせます。1行出るたびではなく、「5分間に10件以上」のように、数と時間で決めます。急がないものは、翌朝にまとめて見ます。何もしなくてよかった通知は、そのつど条件を直します。ログが途絶えたときも、知らせるようにします。',
        points: ['知らせるものと、あとで見ればよいものの区別', '何も届かないのは、正常とは限らないこと'],
        terms: [],
      },
    ],
  },
  {
    id: 'lottery-entry-buffer',
    title: '花火大会の抽選の申し込み',
    difficulty: 2,
    field: 'async',
    focus: '集中する書き込みを、キューでならす',
    scenario: '人気の花火大会で、有料席の抽選の申し込みをWebで受け付ける。受付を始めた直後に、ふだんの数百倍の申し込みが集中する。先着順ではないので、その場で当落を返す必要はない。',
    requirements: [
      '申し込みが集中しても、取りこぼさずに受け付けたい',
      '申し込んだ人には、DBへの記録が終わるのを待たせずに「受け付けました」と返したい',
      '申し込みは、抽選システムが使っているリレーショナルDBに記録する。DBの性能は急に上げられないので、書き込みが集中しないようにならしたい',
      '記録に失敗した申し込みは、消さずに残して、あとから調べたい',
      '機械で大量に送ってくる申し込みは、入口で止めたい',
      'DBはインターネットから直接触れないようにしたい',
      '前提：抽選システムのVPCが1つあります。DBは、その中のプライベートサブネット（インターネットから直接つながらない範囲）にあり、DBに記録する処理も、同じプライベートサブネットにつなぎます。サブネットは、どちらも2つのアベイラビリティーゾーンに1つずつあり、図では1つの枠にまとめています。ロードバランサーを使うときは、パブリックサブネットに置きます。',
    ],
    network: {
      nodes: diagram(
        [
          ['vpc', 'vpc', 160, 150, [], [582, 240]],
          ['public', 'public-subnet', 212, 186, [], [156, 192]],
          ['private', 'private-subnet', 380, 186, [], [350, 192]],
        ],
        [],
      ).nodes,
    },
    palette: ['user', 'cloudfront', 'waf', 'apigw', 'alb', 'lambda', 'ecs', 'ec2', 'sqs', 'sns', 'elasticache', 'rds', 'aurora'],
    checks: [
      {
        id: 'waf',
        label: '機械で送られる大量の申し込みを、入口で止めている',
        hint: 'WAFを通らずに、APIや処理へ届く経路があります。WAFは、ユーザーと入口の間の通り道として置きます',
        // キューが無い図を重ねて減点しないよう、キューまでではなく処理かキューのどちらかまでを見る
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { anyOf: [{ role: 'compute' }, { role: 'queue' }] }, via: [{ role: 'waf' }] },
            { type: 'mustPass', from: { role: 'client' }, to: { anyOf: [{ role: 'compute' }, { role: 'queue' }] }, through: { role: 'waf' } },
          ],
        },
      },
      {
        id: 'buffer',
        label: '受け付けた申し込みを、いったんキューにためている',
        hint: 'ユーザーからAPIや処理を経由してキューへ届く経路がありません',
        rule: { type: 'path', from: { role: 'client' }, to: { role: 'queue' }, via: [{ anyOf: [{ role: 'api' }, { role: 'compute' }] }] },
      },
      {
        id: 'record',
        label: '処理が、申し込みをリレーショナルDBに記録している',
        hint: 'キューの次には、申し込みを取り出してリレーショナルDBに記録する処理（LambdaやECSなど）を置きましょう。矢印は、キューから処理へ、処理からDBへ向けます',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'compute' }] },
            // キューは自分から送り出さない。取り出せるのは処理だけ
            {
              type: 'noDirectEdge',
              from: { role: 'queue' },
              to: { anyOf: [{ role: 'database' }, { role: 'load-balancer' }, { role: 'api' }, { role: 'pubsub' }, { role: 'in-memory-cache' }] },
            },
          ],
        },
      },
      { id: 'smooth', label: '集中した申し込みが、そのままDBに押し寄せない', hint: 'キューを通らずにリレーショナルDBへ届く経路があります。受け付ける処理と記録する処理は、別のアイコンに分けましょう。記録を見に行くだけの処理は、描かなくて構いません', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'rdb' }, through: { role: 'queue' } } },
      {
        id: 'dlq',
        label: '記録に失敗した申し込みを残している',
        hint: 'キューにデッドレターキューが設定されていません',
        rule: {
          type: 'anyOf',
          rules: [
            { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'client' } },
            // デッドレターキューを別のアイコンで描いた図と、処理から失敗した分を別のキューへ送る図
            { type: 'path', from: { role: 'client' }, to: { role: 'queue' }, via: [{ role: 'queue' }] },
          ],
        },
      },
      {
        id: 'db-private',
        label: 'DBが入口から直接つながっていない',
        hint: 'ユーザーや入口から、処理もキューも通らずにDBへ届く経路があります',
        // キューからDBへ直接つないだ抜けは record で見るので、ここでは重ねて減点しない
        rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { anyOf: [{ role: 'compute' }, { role: 'queue' }] } },
      },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 30],
        ['waf', 'waf', 170, 30],
        ['api', 'apigw', 320, 30],
        ['q', 'sqs', 470, 30, ['dlq']],
        ['fn', 'lambda', 400, 250],
        ['db', 'rds', 594, 250, ['multiAz', 'backup']],
      ],
      [['u', 'waf'], ['waf', 'api'], ['api', 'q'], ['q', 'fn'], ['fn', 'db']],
    ),
    modelAnswerNote:
      'API Gatewayは、Lambdaを挟まずにSQSへ直接メッセージを入れられます。入力の中身を確かめてから入れたいときは、間にLambdaを挟みます。デッドレターキューは、別のSQSとして描いても構いません。そこに残るのも最長14日なので、その前に調べるか、別の場所へ移します。実際のWAFはAPI Gatewayなどに「関連付け」て使うもので、図では通り道として表しています。',
    reasons: [
      {
        id: 'accept-first',
        question: '記録が終わる前に「受け付けました」と返して、問題はありませんか',
        answer:
          'キューに入ったのを確かめてから返せば、問題ありません。SQSは、処理が終わるまで申し込みを預かります。ただし預かる期間は初期設定で4日、長くても14日なので、その間に記録を終えます。画面には受付番号を出し、本当に記録されたかをあとで確かめられるようにします。',
        points: ['何を確かめてから「受け付けました」と返すか', '返したあとで記録に失敗したとき、どう気づき、どう直すか'],
        terms: [],
      },
      {
        id: 'protect-db',
        question: 'たまった申し込みを、DBに負荷をかけすぎずに記録するには、どうしますか',
        answer:
          '同時に動かす処理の数に上限を付けます。Lambdaは、たまった量に合わせて自動で増えるので、そのままだとDBへの接続が足りなくなります。そこで、SQSから動かす数を、DBが耐えられる数に絞ります。待ち時間は延びますが、抽選の日までに終わるかを先に計算しておきます。',
        points: ['取り出す側が増えすぎると、キューを置いてもDBに集中すること', '上限を下げたときに、全部終わるまでの時間'],
        terms: [],
      },
      {
        id: 'double-entry',
        question: '同じ申し込みが2件記録されてしまうのは、どんなときですか。どう防ぎますか',
        answer:
          '送信ボタンを2回押したときと、キューが同じメッセージを2回届けたときです。申し込みの画面を開いたときに番号を1つ決め、DBには同じ番号を1件しか入れられないようにします。2回目は「記録済み」として終わらせます。こうして、処理をべき等にします。',
        points: ['利用者の操作と、しくみの側の、両方で起こること', '同じ申し込みかどうかを、何で見分けるか'],
        terms: terms('べき等'),
      },
    ],
  },
  {
    id: 'sales-log-sql',
    title: 'たまった購入履歴をSQLで集計',
    difficulty: 1,
    field: 'data',
    focus: 'たまったファイルを、そのまま集計するしくみ',
    scenario: 'ネットショップの購入履歴が、毎日1つのCSVファイルとしてS3にたまっている。マーケティングの担当者が、月に数回、SQLで売上を集計したい。',
    requirements: [
      '購入履歴は、DBやデータウェアハウスに取り込まず、S3に置いたファイルのまま集計したい',
      '集計はときどきなので、ずっと動かしておくサーバーやDB、データウェアハウスは用意せず、集計で調べたデータの量の分だけ払いたい',
      'ファイルの列の名前や型（テーブルの定義）は、手で書かずに自動で読み取り、集計するときはその定義を使いたい',
      '担当者（ユーザー）が、SQLを書いて集計する',
    ],
    palette: ['user', 's3', 'glue', 'athena', 'redshift', 'rds', 'lambda', 'ec2'],
    checks: [
      {
        id: 'query',
        label: 'S3のファイルを、置いたままSQLで調べている',
        hint: 'ユーザーから、SQLで集計するサービス（Athenaなど）を通ってS3へ届く経路がありません。矢印は、ユーザー→集計サービス→S3の向きに引きます',
        rule: { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ anyOf: [{ role: 'query' }, { role: 'data-warehouse' }] }] },
      },
      {
        id: 'no-server',
        label: 'サーバーやDB、データウェアハウスを用意していない',
        hint: 'RedshiftやRDS、EC2につながる矢印か、そこから出る矢印があります。ときどきの集計なら、S3のファイルにそのままSQLを実行でき、調べたデータの量の分だけ払う集計サービス（Athenaなど）を使いましょう',
        // 白紙で点にならないよう、S3まで届いていることと組み合わせる
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' } },
            {
              type: 'noDirectEdge',
              from: { anyOf: [{ role: 'client' }, { role: 'query' }, { role: 'etl' }, { role: 'compute' }, { role: 'object-storage' }, { role: 'data-warehouse' }, { role: 'database' }] },
              to: { anyOf: [{ role: 'data-warehouse' }, { role: 'database' }, { service: 'ec2' }] },
            },
            // RedshiftのCOPYのように、そこから読みに行く向きに描いた図も止める
            {
              type: 'noDirectEdge',
              from: { anyOf: [{ role: 'data-warehouse' }, { role: 'database' }, { service: 'ec2' }] },
              to: { anyOf: [{ role: 'client' }, { role: 'query' }, { role: 'etl' }, { role: 'compute' }, { role: 'object-storage' }, { role: 'data-warehouse' }, { role: 'database' }] },
            },
          ],
        },
      },
      {
        id: 'catalog',
        label: 'Glueが読み取ったテーブルの定義を、集計サービスが使っている',
        hint: 'SQLで集計するサービスから、Glueを通ってS3へ届く経路がありません。Glueのクローラーは、S3のファイルを読みに行って定義を作り、集計サービスは、その定義を聞きに行きます。矢印は、集計サービス→Glue→S3の向きに引きます',
        rule: { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ anyOf: [{ role: 'query' }, { role: 'data-warehouse' }] }, { role: 'etl' }] },
      },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 100],
        ['athena', 'athena', 200, 100],
        ['glue', 'glue', 380, 20],
        ['s3', 's3', 560, 100],
      ],
      [['u', 'athena'], ['athena', 'glue'], ['athena', 's3'], ['glue', 's3']],
    ),
    modelAnswerNote:
      'Glueのクローラーが、S3のファイルから列の名前や型を読み取って、データカタログに登録します。Athenaは、その定義を見て、S3のファイルにSQLを実行します。集計の結果も、S3に保存されます。CSVをParquetに変えてS3に置き直すGlueのジョブを足すと、調べる量が減り、安くなります。DBやデータウェアハウスに取り込むわけではないので、要件にも合います。',
    reasons: [
      {
        id: 'no-warehouse',
        question: 'ときどき集計するだけのデータを、DBやデータウェアハウスに入れずに済ませるのはなぜですか',
        answer:
          '用意も管理もいらず、使った分だけ払えばよいからです。Athenaなら、S3のファイルにそのままSQLを実行でき、料金は調べたデータの量で決まります。毎日たくさんの人が重い集計をするなら、Redshiftに入れたほうが速く、安くなることもあります。',
        points: ['集計する回数と、データの量で向き不向きが変わること', '動かしていない時間にも費用がかかるかどうか'],
        terms: [],
      },
      {
        id: 'scan-less',
        question: '集計の費用と時間を抑えるために、ファイルの置き方で工夫できることは何ですか',
        answer:
          '読む量を減らします。日付ごとにフォルダを分けて（パーティション）、条件に合う日だけを読むようにします。さらに、CSVを圧縮したParquetに変えると、集計に使う列だけを読めます。Athenaは調べた量で料金が決まるので、速く安くなります。',
        points: ['読まなくてよいデータを読まない工夫', '料金が、調べたデータの量で決まること'],
        terms: terms('パーティション', 'Parquet'),
      },
      {
        id: 'schema',
        question: 'ファイルの列の名前や型を、どうやって用意しますか。列が増えたらどうしますか',
        answer:
          'Glueのクローラーに、S3のファイルを読んで定義を作ってもらい、データカタログに登録します。Athenaは、その定義を見てSQLを実行します。新しい列が増えることもあるので、クローラーを定期的に動かして、定義を追いつかせます。',
        points: ['手で書かずに、ファイルから読み取れること', 'ファイルの形が変わったときに、定義をどう追いつかせるか'],
        terms: terms('クローラー', 'データカタログ'),
      },
    ],
  },
  {
    id: 'spot-video-convert',
    title: '急がない動画の変換を安く',
    difficulty: 1,
    field: 'cost',
    focus: '余っているサーバーを安く使う、途中で止まる前提の処理',
    scenario: '動画の教材サイトで、講師がアップロードした動画を、スマホで見やすい大きさに変換する。変換は翌朝までに終わればよいが、本数が多いので、できるだけ安く済ませたい。',
    requirements: [
      '講師（ユーザー）が元の動画をS3に置いたら、変換の依頼を自動で受け付けたい',
      '1本の変換には1時間以上かかることがある',
      '費用を抑えるため、AWSで余っているEC2を、大幅な割引で借りて変換したい',
      '変換の途中でサーバーが止められても、依頼をなくさずに、別のサーバーでやり直したい',
      '変換した動画は、S3に保存する',
      '前提：変換するサーバーは、今あるVPCのプライベートサブネット（インターネットから直接つながらない範囲）に置きます。S3などのAWSのサービスへはVPCエンドポイントでつながっているものとし、図には描きません。パブリックサブネットは、この処理では使いません。',
    ],
    network: { nodes: WEB_VPC },
    palette: ['user', 's3', 'sqs', 'sns', 'lambda', 'ec2', 'spot'],
    checks: [
      {
        id: 'queue',
        label: '動画が置かれたら、変換の依頼をキューに入れている',
        hint: '動画を置くS3から、キュー（SQS）へ依頼が届く経路がないか、S3を通らずにキューへ届く経路があります。S3のイベント通知で、SQSへ送れます。矢印は、ユーザー→S3→SQSの向きに引きます',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'queue' }, via: [{ role: 'object-storage' }] },
            // 変換後の動画を置いたS3から戻る道だけでは、動画が置かれたことにならない。キューへは、かならずS3を通って届く
            { type: 'mustPass', from: { role: 'client' }, to: { role: 'queue' }, through: { role: 'object-storage' } },
          ],
        },
      },
      {
        id: 'spot',
        label: 'キューの依頼を、スポットインスタンスが変換している',
        hint: 'キューからスポットインスタンスへ依頼が届く経路がないか、キューの依頼を、ほかのサービスが受け取っています。1時間かかる変換はLambdaでは終わらず、通常のEC2では割引になりません。スポットインスタンスが依頼を取り出しに行く形でも、矢印は依頼が流れる向き（SQS→スポットインスタンス）に引きます',
        rule: {
          type: 'allOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'spot' }, via: [{ role: 'queue' }] },
            // キューの依頼を受けたLambdaやSNSがスポットインスタンスを動かす形は、依頼を受けた時点でキューから消えるので、止められるとなくなる
            { type: 'noDirectEdge', from: { anyOf: [{ role: 'client' }, { role: 'serverless' }, { role: 'pubsub' }] }, to: { role: 'spot' } },
            // 変換を、スポットインスタンスのほかに任せない
            { type: 'noDirectEdge', from: { role: 'queue' }, to: { anyOf: [{ service: 'ec2' }, { role: 'serverless' }, { role: 'pubsub' }] } },
          ],
        },
      },
      {
        id: 'save',
        label: '変換した動画をS3に保存している',
        hint: '変換する処理（スポットインスタンスなど）から、S3へ届く経路がありません。変換した動画を保存する向きに、処理からS3へ矢印を引きます',
        // キューからS3へ直接つないだだけでは、変換していない
        rule: {
          type: 'anyOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ role: 'queue' }, { role: 'compute' }] },
            { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ role: 'spot' }] },
          ],
        },
      },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['in', 's3', 170, 40],
        ['q', 'sqs', 170, 180],
        ['out', 's3', 170, 320],
        ['spot', 'spot', 580, 180],
      ],
      [['u', 'in'], ['in', 'q'], ['q', 'spot'], ['spot', 'in'], ['spot', 'out']],
    ),
    modelAnswerNote:
      'S3のイベント通知でSQSに依頼を入れ、スポットインスタンスが取り出して変換します。変換が終わってから依頼を削除するので、途中で止められても、依頼はキューに戻ります。変換後の動画は別のバケットに置きます。同じバケットに置くなら、通知を受け付け用のフォルダ（プレフィックス）に絞ります。そうしないと、変換後の動画でまた変換が始まります。',
    reasons: [
      {
        id: 'why-spot',
        question: '急がない変換に、スポットインスタンスを使うのはなぜですか。向かない処理は何ですか',
        answer:
          '通常の料金より、最大90%安く借りられるからです。その代わり、AWSの都合で、2分前の通知のあとに止められることがあります。翌朝まででよく、やり直せる変換には向きますが、止まると困るWebサーバーやDBには向きません。',
        points: ['安さと引き換えに、止められることがあること', '止められても困らない処理かどうかで決めること'],
        terms: terms('スポットインスタンス'),
      },
      {
        id: 'interrupted',
        question: '変換の途中でサーバーが止められたら、その依頼はどうなりますか',
        answer:
          'SQSは、取り出した依頼を、削除されるまで残しています。可視性タイムアウトが過ぎるとキューに戻り、別のサーバーがやり直します。そのため、削除は変換が終わってからにし、タイムアウトは変換にかかる時間より長くします（最長12時間）。',
        points: ['依頼を消すのは、変換が終わってからにすること', '止められた依頼が、いつ、どうやってやり直されるか'],
        terms: terms('可視性タイムアウト'),
      },
      {
        id: 'capacity',
        question: '余っているEC2が少なくて借りられない時間が続いたら、どうしますか',
        answer:
          'いくつもの種類やアベイラビリティーゾーンから選べるようにして、借りられる見込みを上げます。それでも翌朝に間に合わなそうなら、通常の料金のEC2を足します。キューに残った依頼の数を見て、台数を決める目安にします。',
        points: ['借りる先の選択肢を広げること', '締め切りに間に合わないときの逃げ道'],
        terms: terms('アベイラビリティーゾーン'),
      },
    ],
  },
];

/** Map なので "constructor" / "__proto__" などには反応しない */
const PROBLEM_BY_ID = new Map(PROBLEMS.map((p) => [p.id, p]));

export function findProblem(id: unknown): Problem | undefined {
  return typeof id === 'string' ? PROBLEM_BY_ID.get(id) : undefined;
}

import { buildDiagram as diagram } from './build';
import type { NodeSelector, Problem, Term } from './types';

/** Pub/Sub（SNS）でもイベントバス（EventBridge）でもよい */
const PUBLISHER = { anyOf: [{ role: 'pubsub' }, { role: 'event-bus' }] } as const satisfies NodeSelector;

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
} as const satisfies Record<string, string>;

const terms = (...names: (keyof typeof TERMS)[]): Term[] => names.map((name) => ({ name, note: TERMS[name] }));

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
      { id: 'rdb', label: 'アプリからリレーショナルDBへ接続している', hint: 'ユーザーからアプリ（コンピュート）を経由してRDBへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'compute' }] } },
      { id: 'db-az', label: 'DB障害時に自動フェイルオーバーできる', hint: 'RDBのマルチAZが有効になっていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'multiAz', from: { role: 'client' } } },
      {
        id: 'cache',
        label: 'キャッシュ層で応答を速くしている',
        hint: 'キャッシュ層が経路上にありません（ユーザーとアプリの間のCDN、またはアプリから使うインメモリキャッシュ）',
        rule: {
          type: 'anyOf',
          rules: [
            { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'cache' }] },
            { type: 'path', from: { role: 'client' }, to: { role: 'in-memory-cache' }, via: [{ role: 'compute' }] },
          ],
        },
      },
      { id: 'db-private', label: 'DBにはアプリを通してしかアクセスできない', hint: 'アプリ（コンピュート）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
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
    reasons: [
      {
        id: 'network',
        question: 'ネットワークをどう分けますか。どこをインターネットに出し、どこを隠しますか',
        answer:
          '外に出すのは、入口のロードバランサーだけにします。WebサーバーとDBは、外から直接届かないサブネットに分けて置きます。さらにセキュリティグループで、WebサーバーはALBから、DBはWebサーバーからの通信だけを通します。1か所を破られても、すぐDBには届きません。',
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
      { id: 'storage', label: '画像をオブジェクトストレージに保存している', hint: 'ユーザーから処理（コンピュート）を経由してオブジェクトストレージへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ role: 'compute' }] } },
      { id: 'async', label: 'キューを挟んで非同期処理している', hint: 'APIの処理からキューを経由して別の処理に渡す経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'compute' }, { role: 'queue' }] } },
      { id: 'dlq', label: '失敗したメッセージを退避している', hint: 'キューにデッドレターキューが設定されていません', rule: { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'client' } } },
      { id: 'nosql', label: 'メタデータをスケールしやすいNoSQLに保存している', hint: 'ユーザーから処理（コンピュート）を経由してNoSQLデータベースへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'nosql' }, via: [{ role: 'compute' }] } },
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
      { id: 'no-direct-s3', label: 'ストレージを直接公開していない', hint: 'ユーザーからストレージへ直接矢印が引かれています', rule: { type: 'noDirectEdge', from: { role: 'client' }, to: { role: 'object-storage' } } },
      { id: 'no-direct-db', label: 'DBにはAPIの処理を通してしかアクセスできない', hint: '処理（コンピュート）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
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
    scenario: '毎晩2時に前日の売上を集計してレポートを作るバッチを、オンプレのcronからAWSへ移したい。',
    requirements: [
      '毎日決まった時刻に自動で実行したい',
      '処理は数分で終わる。サーバーは常時動かしたくない',
      '集計元の売上データはDynamoDBにある',
      '作ったレポート（CSV）はファイルとして保存する',
      '失敗したら担当者にメールで知らせたい',
    ],
    palette: ['user', 'eventbridge', 'lambda', 'ecs', 'ec2', 'dynamodb', 's3', 'cloudwatch', 'sns', 'sqs'],
    checks: [
      {
        id: 'schedule',
        label: 'スケジュールで処理を起動している（常時起動のサーバーなし）',
        hint: 'スケジューラー（イベントサービス）からサーバーレスやコンテナの処理への経路がありません',
        rule: { type: 'path', from: { role: 'event-bus' }, to: { anyOf: [{ role: 'serverless' }, { role: 'container' }] } },
      },
      { id: 'source', label: '売上データを読み込んでいる', hint: 'スケジュールで起動した処理からNoSQLデータベースへの経路がありません', rule: { type: 'path', from: { role: 'event-bus' }, to: { role: 'nosql' }, via: [{ role: 'compute' }] } },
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
    modelAnswerNote: '30分（Lambdaを1回に動かせる上限）を超えそうな処理なら、EventBridgeからLambdaではなくECS（Fargate）のタスクを起動する構成にします。',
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
    scenario: 'ECサイトで注文が確定したら「確認メール送信」「在庫の引き当て」「分析用データの保存」の3つを行っている。今は1つの処理で順番に実行していて、どれかが遅いと注文画面まで遅くなる。',
    requirements: [
      '注文APIは注文を保存したらすぐ応答を返したい',
      '3つの後続処理はそれぞれ独立して動かし、1つが止まっても他に影響させたくない',
      '後続処理を今後増やすときも、注文APIを修正せずに追加したい',
      '処理に失敗したメッセージは捨てずに残したい',
    ],
    palette: ['user', 'apigw', 'lambda', 'ec2', 'dynamodb', 'rds', 'sns', 'eventbridge', 'sqs', 's3', 'cloudwatch'],
    checks: [
      { id: 'save', label: '注文をデータベースに保存している', hint: 'ユーザーから注文の処理（コンピュート）を経由してデータベースへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'database' }, via: [{ role: 'compute' }] } },
      { id: 'publish', label: '注文確定をイベントとして発行している', hint: '注文の処理から通知（Pub/Sub）サービスやイベントバスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: PUBLISHER, via: [{ role: 'compute' }] } },
      { id: 'fanout', label: 'イベントを複数のキューに配っている', hint: '通知サービス（イベントバス）から届くキューが2つ以上ありません。後続処理ごとにキューを分けましょう', rule: { type: 'reachableCount', from: PUBLISHER, target: { role: 'queue' }, min: 2 } },
      { id: 'consume', label: 'キューから後続処理を動かしている', hint: '通知サービス→キュー→コンピュートの経路がありません', rule: { type: 'path', from: PUBLISHER, to: { role: 'compute' }, via: [{ role: 'queue' }] } },
      { id: 'decouple', label: '処理同士を直接呼び出していない', hint: 'コンピュートからコンピュートへ直接矢印が引かれています。間にキュー等を挟みましょう', rule: { type: 'noDirectEdge', from: { role: 'compute' }, to: { role: 'compute' } } },
      { id: 'dlq', label: 'どの後続処理でも、失敗したメッセージを退避している', hint: 'デッドレターキューが設定されていないキューがあります（すべてのキューに設定しましょう）', rule: { type: 'option', target: { role: 'queue' }, option: 'dlq', from: { role: 'client' }, all: true } },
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
    modelAnswerNote: 'SNS→SQSの「ファンアウト」構成です。EventBridgeのルールで各キューに振り分けても同じ効果が得られます。',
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
    scenario: '会員制の情報サイトを運営している。最近、SQLインジェクションや不審なアクセスが増えていると指摘された。',
    requirements: [
      'SQLインジェクションなどの一般的なWeb攻撃をアプリに届く前に防ぎたい',
      'Webサーバーは複数台・複数AZで動かし、インターネットから直接アクセスさせない',
      '会員情報はリレーショナルDBに保存し、DB障害時も自動で切り替えたい',
      'DBにはアプリからしかアクセスさせない',
    ],
    palette: ['user', 'route53', 'cloudfront', 'waf', 'alb', 'ec2', 'rds', 'aurora', 's3', 'cognito'],
    checks: [
      { id: 'waf', label: 'WAFを通してからアプリへ届けている', hint: 'ユーザー→WAF→コンピュートの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'waf' }] } },
      { id: 'waf-only', label: 'WAFを迂回してアプリに届く経路が無い', hint: 'WAFを通らずにコンピュートへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'compute' }, through: { role: 'waf' } } },
      { id: 'lb', label: 'ロードバランサーで複数台に振り分けている', hint: 'ユーザー→ロードバランサー→コンピュートの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'load-balancer' }] } },
      { id: 'no-direct-web', label: 'Webサーバーへはロードバランサー経由でしか届かない', hint: 'ロードバランサーを通らずにコンピュートへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'compute' }, through: { role: 'load-balancer' } } },
      { id: 'autoscaling', label: 'Webサーバーの台数を自動で増減する', hint: 'コンピュートにAuto Scalingが設定されていません', rule: { type: 'option', target: { role: 'compute' }, option: 'autoScaling', from: { role: 'client' } } },
      { id: 'web-az', label: 'Webサーバーを複数AZに配置している', hint: 'コンピュートがマルチAZ配置になっていません', rule: { type: 'option', target: { role: 'compute' }, option: 'multiAz', from: { role: 'client' } } },
      { id: 'rdb', label: 'アプリからリレーショナルDBへ接続している', hint: 'ユーザーからアプリ（コンピュート）を経由してRDBへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'compute' }] } },
      { id: 'db-az', label: 'DB障害時に自動フェイルオーバーできる', hint: 'RDBのマルチAZが有効になっていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'multiAz', from: { role: 'client' } } },
      { id: 'db-private', label: 'DBにはアプリを通してしかアクセスできない', hint: 'アプリ（コンピュート）を通らずにDBへ届く経路があります', rule: { type: 'mustPass', from: { role: 'client' }, to: { role: 'database' }, through: { role: 'compute' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 200, 40],
        ['waf', 'waf', 200, 180],
        ['alb', 'alb', 380, 180, ['multiAz']],
        ['ec2', 'ec2', 560, 180, ['autoScaling', 'multiAz']],
        ['db', 'rds', 740, 180, ['multiAz', 'backup']],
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
    scenario: 'ニュースサイトを運営している。アクセスの9割以上が記事の閲覧で、大きな事件があると数分でアクセスが急増する。',
    requirements: [
      '記事の画像は大量にあり、表示を速くしたい',
      'アクセス急増に合わせてWebサーバーを自動で増やしたい',
      '記事DB（リレーショナルDB）への読み込み負荷を減らしたい',
      '読み込みはDBの複製でも処理できるようにしたい',
    ],
    palette: ['user', 'route53', 'cloudfront', 'alb', 'ec2', 'lambda', 'rds', 'dynamodb', 'elasticache', 's3'],
    checks: [
      { id: 'images', label: '画像をCDN経由で配信している', hint: 'ユーザー→CDN→オブジェクトストレージの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'object-storage' }, via: [{ role: 'cdn' }] } },
      { id: 'lb', label: 'ロードバランサーで振り分けている', hint: 'ユーザー→ロードバランサー→コンピュートの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'compute' }, via: [{ role: 'load-balancer' }] } },
      { id: 'autoscaling', label: 'アクセス急増に合わせて自動スケールする', hint: 'コンピュートにAuto Scalingが設定されていません', rule: { type: 'option', target: { role: 'compute' }, option: 'autoScaling', from: { role: 'client' } } },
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
      { id: 'rdb', label: '記事をリレーショナルDBから読んでいる', hint: 'ユーザーからアプリ（コンピュート）を経由してRDBへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'compute' }] } },
      { id: 'replica', label: '読み込みをDBの複製に逃がしている', hint: 'RDBにリードレプリカが設定されていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'readReplica', from: { role: 'client' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 200, 40],
        ['cf', 'cloudfront', 200, 180],
        ['s3', 's3', 400, 40],
        ['alb', 'alb', 400, 180],
        ['ec2', 'ec2', 580, 180, ['autoScaling', 'multiAz']],
        ['cache', 'elasticache', 760, 80],
        ['db', 'rds', 760, 260, ['multiAz', 'readReplica']],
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
    scenario: 'Dockerで動いている会員向けWebアプリを、オンプレのサーバーからAWSへ移したい。',
    requirements: [
      'コンテナはそのまま使いたい。サーバーのOS管理はしたくない',
      'アクセス量に合わせてコンテナ数を自動で増減し、AZ障害でも止めたくない',
      'ログインの仕組みは自前で作らず、マネージドサービスに任せたい',
      'ログイン状態（セッション）は複数のコンテナで共有したい',
      '会員データはリレーショナルDBに保存し、DB障害時も自動で切り替えたい',
    ],
    palette: ['user', 'route53', 'alb', 'ec2', 'ecs', 'lambda', 'aurora', 'rds', 'dynamodb', 'elasticache', 'cognito'],
    checks: [
      { id: 'lb', label: 'ロードバランサーからコンテナへ振り分けている', hint: 'ユーザー→ロードバランサー→コンテナの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'container' }, via: [{ role: 'load-balancer' }] } },
      { id: 'autoscaling', label: 'コンテナ数を自動で増減する', hint: 'コンテナにAuto Scalingが設定されていません', rule: { type: 'option', target: { role: 'container' }, option: 'autoScaling', from: { role: 'client' } } },
      { id: 'az', label: 'コンテナを複数AZに配置している', hint: 'コンテナがマルチAZ配置になっていません', rule: { type: 'option', target: { role: 'container' }, option: 'multiAz', from: { role: 'client' } } },
      { id: 'auth', label: '認証をマネージドサービスに任せている', hint: 'ユーザーから認証サービスへの経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'auth' } } },
      {
        id: 'session',
        label: 'セッションを共有ストアに置いている',
        hint: 'コンテナからセッションストア（インメモリキャッシュやNoSQL）への経路がありません',
        rule: { type: 'path', from: { role: 'client' }, to: { anyOf: [{ role: 'in-memory-cache' }, { role: 'nosql' }] }, via: [{ role: 'container' }] },
      },
      { id: 'rdb', label: '会員データをリレーショナルDBに保存している', hint: 'ユーザーからコンテナを経由してRDBへ届く経路がありません', rule: { type: 'path', from: { role: 'client' }, to: { role: 'rdb' }, via: [{ role: 'container' }] } },
      { id: 'db-az', label: 'DB障害時に自動フェイルオーバーできる', hint: 'RDBのマルチAZが有効になっていません', rule: { type: 'option', target: { role: 'rdb' }, option: 'multiAz', from: { role: 'client' } } },
    ],
    modelAnswer: diagram(
      [
        ['u', 'user', 20, 180],
        ['dns', 'route53', 200, 40],
        ['auth', 'cognito', 200, 320, ['mfa']],
        ['alb', 'alb', 200, 180, ['multiAz']],
        ['ecs', 'ecs', 400, 180, ['autoScaling', 'multiAz']],
        ['cache', 'elasticache', 600, 80, ['multiAz']],
        ['db', 'aurora', 600, 260, ['multiAz', 'backup']],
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
    id: 'iot-sensor-pipeline',
    title: '工場センサーデータの収集',
    difficulty: 3,
    scenario: '工場にある1万台のセンサーが、1秒ごとに温度や振動のデータを送ってくる。',
    requirements: [
      '大量のデータを取りこぼさずに受け付けたい',
      '届いたデータをすぐ処理して、異常値なら担当者に通知したい',
      'センサーごとの最新値をダッシュボード用に保存したい（読み書きが非常に多い）',
      '生データはすべて長期保管したいが、古いものは安く置きたい',
    ],
    palette: ['device', 'user', 'apigw', 'kinesis', 'firehose', 'lambda', 'ec2', 'dynamodb', 'rds', 's3', 'sns', 'sqs'],
    checks: [
      { id: 'ingest', label: 'ストリーミングサービスでデータを受け付けている', hint: 'デバイスからストリーミングサービスへの経路がありません', rule: { type: 'path', from: { role: 'device' }, to: { role: 'stream' } } },
      { id: 'process', label: 'ストリームのデータをすぐ処理している', hint: 'ストリーミングサービスからサーバーレスの処理への経路がありません', rule: { type: 'path', from: { role: 'stream' }, to: { role: 'serverless' } } },
      { id: 'latest', label: '最新値をNoSQLに保存している', hint: 'ストリーム→処理→NoSQLデータベースの経路がありません', rule: { type: 'path', from: { role: 'stream' }, to: { role: 'nosql' }, via: [{ role: 'compute' }] } },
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
];

/** Map なので "constructor" / "__proto__" などには反応しない */
const PROBLEM_BY_ID = new Map(PROBLEMS.map((p) => [p.id, p]));

export function findProblem(id: unknown): Problem | undefined {
  return typeof id === 'string' ? PROBLEM_BY_ID.get(id) : undefined;
}

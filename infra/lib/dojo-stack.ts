import * as fs from 'node:fs';
import * as path from 'node:path';
import { Annotations, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SnsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as events from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { LambdaAction, SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as pricingplanmanager from 'aws-cdk-lib/aws-pricingplanmanager';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import type { Construct } from 'constructs';
import type { DeploySettings } from './settings.js';

const root = path.join(__dirname, '..', '..');
/** すべての Lambda の Node.js の版。上げるときは、.github/workflows の node-version と @types/node もそろえる */
const NODE = lambda.Runtime.NODEJS_26_X;

/**
 * AIレビューの1日の上限回数。変えるときはここだけ直す（画面の「あと○回」はAPIの返す値を出す）。採点には回数制限をかけない
 * - perUser: 1人が無料で使える回数
 * - total: アプリ全体。セルフサインアップで人数が増えても、費用がここで止まる
 */
const AI_REVIEW_DAILY_LIMITS = { perUser: 5, total: 200 };
/**
 * Bedrock で使うモデル。日本国内（東京・大阪）で処理される推論プロファイルを使う。
 * モデルを変えるときはここだけ直す（変えたモデルの料金と、下のリージョンで使えることを先に確かめる）
 */
const AI_REVIEW_MODEL = {
  profileId: 'jp.anthropic.claude-haiku-5-5',
  foundationModelId: 'anthropic.claude-haiku-5-5',
  regions: ['ap-northeast-1', 'ap-northeast-3'],
};

/**
 * 新規登録の1日の上限（アプリ全体）。登録コードのメールを送る数で、送り直しの分も含む。
 * Cognito のメールは AWSアカウント全体で1日50通までなので、パスワードの再設定に10通を残す。
 * 登録した人の数で決まる料金も、ここで止まる（毎日上限まで登録されても月に約1,240人。無料は月1万人まで）。
 * Amazon SES を設定してメールの上限を上げたら、1か月分が無料の範囲に収まる数まで増やせる
 */
const SIGNUP_DAILY_LIMIT = 40;
/** 新規登録の受付だけの流量の上限（1秒あたり）。ログインなしで呼べるので、ほかの API とは別に、低く抑える */
const SIGNUP_THROTTLE = { rateLimit: 1, burstLimit: 3 };

/** お題ごとの人数の受付だけの流量の上限（1秒あたり）。ログインなしで呼べるので、連打されても、保存などの分を使わせない */
const COUNTS_THROTTLE = { rateLimit: 1, burstLimit: 5 };

/** 退会だけの流量の上限（1秒あたり）。1回に最長5秒ほどかかるので、連打されても Lambda の同時実行（10のことがある）を使い切らせない */
const LEAVE_THROTTLE = { rateLimit: 1, burstLimit: 2 };

/**
 * API全体の流量の上限（1秒あたり。新規登録の受付、お題ごとの人数、退会は別枠）。誰でも登録できるので、乱用されても費用がここで頭打ちになる。
 * 利用者が増えて 429 が出るようになったら上げる
 */
const API_THROTTLE = { rateLimit: 5, burstLimit: 20 };
/**
 * DynamoDB の1秒あたりの上限（目安）。悪用されたときの費用は、ほぼこの値で決まる（docs/GUIDE.md の「請求の歯止め」）。
 * - 読み取り30: 1回の表示で使うのは、普通は1〜5。多い人でも、同じお題の履歴50件で10〜15、自分のお題50問で25ほど。
 *   お題50問をすべて文字数の上限まで書いた人だけは、一覧1回で75ほど使い、続けて開くと待たされることがある。
 *   お題の一覧の転送量も、ここで1秒約120KBまでに収まる
 * - 書き込み15: 普通の図の提出は1回で8ほど。3,000人が使っても、混む時間で平均1秒1未満の見込み
 */
const TABLE_MAX = { maxReadRequestUnits: 30, maxWriteRequestUnits: 15 };

/**
 * 失敗を知らせる条件。1回だけの失敗では送らない（押し直せば済むことが多く、メールが増えると見なくなるため）。
 * アラームは月10個、自分で作る指標も10個まで無料。増やすときは、管理アカウントの中の合計がこれに収まるか確かめる
 */
const ERROR_ALARM = { count: 3, period: Duration.minutes(15) };

/**
 * API を自動で止める通信量。流量の上限は回数しか見ないが、API の料金は通信量でも増えるため。
 * ほかの上限いっぱいに使われても5分で約60MB（お題の一覧 1秒約120KB、図の保存 1秒5回 × 16KB）なので、アプリの使い方では届かない。
 * API_THROTTLE・TABLE_MAX・DRAFT_MAX_BYTES を上げるときは、ここも計算し直す（docs/GUIDE.md の「API の自動停止」）
 */
const API_STOP = { bytes: 100_000_000, period: Duration.minutes(5) };

export interface DojoStackProps extends StackProps, DeploySettings {
  /** CloudFront に付ける WAF（us-east-1 の EdgeStack）。cloudFrontPlan が free のとき必須 */
  webAclArn?: string;
}

/** 利用者のデータは、スタックを消しても残す（最初のデプロイが失敗したときは消そうとするが、削除保護があるので残ることがある） */
const KEEP_DATA = RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE;

export class DojoStack extends Stack {
  constructor(
    scope: Construct,
    id: string,
    { aiReview, alertEmail, monthlyBudgetUsd, cloudFrontPlan, signUp, webAclArn, ...props }: DojoStackProps,
  ) {
    super(scope, id, props);

    // --- 請求の警告 ---
    if (alertEmail) {
      const subscribers = [{ subscriptionType: 'EMAIL', address: alertEmail }];
      const notify = (notificationType: 'ACTUAL' | 'FORECASTED', threshold: number) => ({
        notification: { notificationType, threshold, thresholdType: 'PERCENTAGE', comparisonOperator: 'GREATER_THAN' },
        subscribers,
      });
      new budgets.CfnBudget(this, 'MonthlyBudget', {
        budget: {
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: monthlyBudgetUsd, unit: 'USD' },
          // クレジットで相殺される前の金額で見る（クレジットが切れてから気づくのを防ぐ）
          costTypes: { includeCredit: false, includeRefund: false },
        },
        notificationsWithSubscribers: [notify('ACTUAL', 50), notify('ACTUAL', 100), notify('FORECASTED', 100)],
      });
    } else {
      Annotations.of(this).addWarning(
        '請求の警告メールの宛先（alertEmail）がないため、予算アラートと、失敗を知らせるメールを作りません。infra/deploy.local.json に設定してください',
      );
    }

    // --- 認証 ---
    const userPool = new cognito.UserPool(this, 'UserPool', {
      // Cognito に直接登録する道は、signUp が open でも閉じておく。回数を止められず、作られた人数だけ料金がかかるため。
      // 登録は下の SignUpFn が受け付ける。登録済みの人のログインとパスワードの再設定は、これに関係なく動く
      selfSignUpEnabled: false,
      // 使うのはメールとパスワードのログインだけなので、1万人を超えたあとの単価が安い Lite で足りる
      featurePlan: cognito.FeaturePlan.LITE,
      signInAliases: { email: true },
      autoVerify: { email: true },
      // パスワードの再設定で使われる
      userVerification: {
        emailSubject: '構成図ドリル for AWS の確認コード',
        emailBody: '構成図ドリル for AWS の確認コードは {####} です。心当たりがなければ、このメールは無視してください。',
        emailStyle: cognito.VerificationEmailStyle.CODE,
      },
      // 登録コード（仮のパスワード）を届けるメール。Cognito の決まりで {username} と {####} の両方が要る
      userInvitation: {
        emailSubject: '構成図ドリル for AWS の登録コード',
        emailBody: [
          '構成図ドリル for AWS の登録コードです。',
          '',
          '{####}',
          '',
          '登録の画面に戻り、このコードと、これから使うパスワードを入れてください。コードは1日使えます。',
          '画面を閉じてしまったときは、ログインの画面で、パスワードの代わりにこのコードを入れると続きから進めます。',
          '',
          '心当たりがなければ、このメールは無視してください。このままでは、だれもログインできません。',
          '（対象のアカウント: {username}）',
        ].join('<br>'),
      },
      passwordPolicy: {
        // 画面の案内（authErrors.ts / AuthDialog.tsx）と登録コードの作り方（signup.ts の newCode）を、これに揃えること
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
        // 登録コードの期限。メールの案内と揃えること
        tempPasswordValidity: Duration.days(1),
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      // ユーザープールにはバックアップがなく、消すと登録した人が全員失われる。消す操作そのものを断らせる
      deletionProtection: true,
      removalPolicy: KEEP_DATA,
    });
    const client = userPool.addClient('WebClient', { authFlows: { userSrp: true }, preventUserExistenceErrors: true });

    // --- データ ---
    const table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(TABLE_MAX),
      // 日ごとの回数（AIレビュー・新規登録）と退会の目印だけに付く。提出・最高点・お題には付かないので消えない
      timeToLiveAttribute: 'expiresAt',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: KEEP_DATA,
    });

    // --- 新規登録の予備の歯止め ---
    // Cognito の自己登録は閉じているので、普段は何も断らない（SignUpFn や AWS の画面から作るときは素通りする）。
    // コンソールで自己登録を開けてしまったときに、登録の数を止める
    const preSignUpFn = new NodejsFunction(this, 'PreSignUpFn', {
      entry: path.join(root, 'apps/api/src/preSignUp.ts'),
      runtime: NODE,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      // Cognito が待つのは5秒まで
      timeout: Duration.seconds(5),
      environment: { TABLE_NAME: table.tableName, SIGNUP_DAILY_LIMIT: String(SIGNUP_DAILY_LIMIT) },
      // ログを書く権限を付けない。登録を連打されたとき、断るたびに残るログのほうが、断る処理より高くつくため。
      // 断った理由は Cognito の返事（ブラウザの通信の記録）で、失敗の数は Lambda のメトリクスで見られる
      role: new iam.Role(this, 'PreSignUpRole', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') }),
      bundling: { format: OutputFormat.ESM, minify: true },
      depsLockFilePath: path.join(root, 'package-lock.json'),
    });
    table.grant(preSignUpFn, 'dynamodb:UpdateItem');
    userPool.addTrigger(cognito.UserPoolOperation.PRE_SIGN_UP, preSignUpFn);

    // --- API ---
    // 何も指定しないとログが無期限にたまるので、期限を付ける
    const logGroup = (name: string) =>
      new logs.LogGroup(this, name, { retention: logs.RetentionDays.THREE_MONTHS, removalPolicy: RemovalPolicy.DESTROY });
    const submissionsFn = new NodejsFunction(this, 'SubmissionsFn', {
      entry: path.join(root, 'apps/api/src/submissions.ts'),
      runtime: NODE,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      environment: { TABLE_NAME: table.tableName },
      logGroup: logGroup('SubmissionsLogs'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      depsLockFilePath: path.join(root, 'package-lock.json'),
    });
    // 使う操作だけに絞る。Scan（全員分の読み取り）を付けないので、コードに誤りがあっても、ほかの人のデータをまとめて読めない。
    // まとめ書き（TransactWriteItems）の権限は、中の1つずつの操作で判定される
    // ConditionCheckItem は、退会を始めた人の保存を断るために使う
    table.grant(submissionsFn, 'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:ConditionCheckItem');

    // --- 退会 ---
    const leaveFn = new NodejsFunction(this, 'LeaveFn', {
      entry: path.join(root, 'apps/api/src/leave.ts'),
      runtime: NODE,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      // 消し続けるのは5秒まで（leave.ts の WORK_MS）。混んでいて待たされる分の余裕を持たせる
      timeout: Duration.seconds(29),
      environment: { TABLE_NAME: table.tableName },
      logGroup: logGroup('LeaveLogs'),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      depsLockFilePath: path.join(root, 'package-lock.json'),
    });
    // Cognito の権限は付けない。アカウントは、本人のアクセストークンで消す（ほかの人は消せない）
    table.grant(leaveFn, 'dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:DeleteItem');

    // --- 新規登録の受付 ---
    const signUpLogs = logGroup('SignUpLogs');
    // 閉じているときも作っておき、中で断る。開け閉めが設定の変更だけで済み、公開のたびに作ったり消したりしない
    const signUpFn = new NodejsFunction(this, 'SignUpFn', {
      entry: path.join(root, 'apps/api/src/signup.ts'),
      runtime: NODE,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(15),
      environment: {
        TABLE_NAME: table.tableName,
        USER_POOL_ID: userPool.userPoolId,
        SIGN_UP: signUp,
        SIGNUP_DAILY_LIMIT: String(SIGNUP_DAILY_LIMIT),
      },
      logGroup: signUpLogs,
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      depsLockFilePath: path.join(root, 'package-lock.json'),
    });
    // ログインなしで呼べるので、できることは「回数を数える」と「利用者を作る」だけにする
    table.grant(signUpFn, 'dynamodb:UpdateItem');
    userPool.grant(signUpFn, 'cognito-idp:AdminCreateUser');

    const site = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: KEEP_DATA,
    });
    // 画面が読み込む・つなぐ先を限定する。外部の画像・フォント・APIを使うときはここに足す
    const csp = [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      // Vite は小さい画像を data: で埋め込む
      "img-src 'self' data:",
      "font-src 'self'",
      // API のIDまで絞ると API（CORSで配信ドメインを参照）と循環参照になるため、リージョンまでで絞る
      `connect-src 'self' https://*.execute-api.${this.region}.amazonaws.com https://cognito-idp.${this.region}.amazonaws.com`,
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join('; ');
    // 定額プランの Free では自作のレスポンスヘッダーポリシーが使えないため、CSP は CloudFront Functions で付ける。
    // それ以外（HSTS、nosniff など）は AWS が用意したポリシーに任せる
    const cspFunction = new cloudfront.Function(this, 'CspFunction', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        `function handler(event) {
  var response = event.response;
  response.headers['content-security-policy'] = { value: ${JSON.stringify(csp)} };
  return response;
}`,
      ),
    });
    // お題などのURL（/p/…）を、S3 に置いた HTML の名前に直す
    const pageUrlFunction = new cloudfront.Function(this, 'PageUrlFunction', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      // 日本語の説明は送らない
      code: cloudfront.FunctionCode.fromInline(fs.readFileSync(path.join(__dirname, 'page-url.js'), 'utf8').replace(/^\s*\/\/.*\n/gm, '')),
    });
    if (cloudFrontPlan === 'free' && !webAclArn) throw new Error('cloudFrontPlan=free には WAF（webAclArn）が必要です');
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(site, {
          // LIST が無いと、S3 は無いファイルにも 403 を返し、WAF が止めたときと区別できない。
          // CloudFront からバケットの一覧は読めない（「/」はいつも index.html を返し、「?」の後ろは S3 に渡さない）
          originAccessLevels: [cloudfront.AccessLevel.READ, cloudfront.AccessLevel.LIST],
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [
          { function: pageUrlFunction, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
          { function: cspFunction, eventType: cloudfront.FunctionEventType.VIEWER_RESPONSE },
        ],
      },
      defaultRootObject: 'index.html',
      errorResponses: [{ httpStatus: 404, responseHttpStatus: 404, responsePagePath: '/404.html' }],
      webAclId: cloudFrontPlan === 'free' ? webAclArn : undefined,
    });
    // 上のとおり、最初のページ（defaultRootObject）を決めてあるので、CDK の注意は消しておく
    Annotations.of(distribution).acknowledgeWarning('@aws-cdk/aws-cloudfront-origins:listBucketSecurityRisk');
    if (cloudFrontPlan === 'free' && webAclArn) {
      // 超過料金のない定額プラン（月0ドル）。CloudFront だけは流量の上限を付けられないので、これで請求を止める
      new pricingplanmanager.CfnSubscription(this, 'CloudFrontPlan', {
        planFamily: 'CloudFront',
        planTier: 'FREE',
        resourceArns: [distribution.distributionArn, webAclArn],
      });
    }

    const siteOrigin = `https://${distribution.distributionDomainName}`;
    const httpApi = new apigw.HttpApi(this, 'HttpApi', {
      // スロットリングを付けるため、既定ステージは自前で作る
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [siteOrigin, 'http://localhost:5173'],
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST, apigw.CorsHttpMethod.PUT, apigw.CorsHttpMethod.DELETE],
        allowHeaders: ['Authorization', 'Content-Type'],
      },
    });
    const stage = httpApi.addStage('DefaultStage', {
      stageName: '$default',
      autoDeploy: true,
      throttle: API_THROTTLE,
    });
    const authorizer = new HttpJwtAuthorizer('CognitoAuthorizer', userPool.userPoolProviderUrl, {
      jwtAudience: [client.userPoolClientId],
    });
    // ログインなしで呼べるのは、ここ（登録する前の人が使う）と、下の /counts だけ
    const [signUpRoute] = httpApi.addRoutes({
      path: '/signup',
      methods: [apigw.HttpMethod.POST],
      integration: new HttpLambdaIntegration('SignUpIntegration', signUpFn),
    });
    const submissionsIntegration = new HttpLambdaIntegration('SubmissionsIntegration', submissionsFn);
    httpApi.addRoutes({
      path: '/submissions',
      methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST],
      integration: submissionsIntegration,
      authorizer,
    });
    httpApi.addRoutes({
      path: '/best-scores',
      methods: [apigw.HttpMethod.GET],
      integration: submissionsIntegration,
      authorizer,
    });
    // 自分で作ったお題
    httpApi.addRoutes({
      path: '/custom-problems',
      methods: [apigw.HttpMethod.GET],
      integration: submissionsIntegration,
      authorizer,
    });
    httpApi.addRoutes({
      path: '/custom-problems/{id}',
      methods: [apigw.HttpMethod.PUT, apigw.HttpMethod.DELETE],
      integration: submissionsIntegration,
      authorizer,
    });
    // 描きかけの図
    httpApi.addRoutes({
      path: '/drafts/{id}',
      methods: [apigw.HttpMethod.GET, apigw.HttpMethod.PUT],
      integration: submissionsIntegration,
      authorizer,
    });
    const [leaveRoute] = httpApi.addRoutes({
      path: '/account',
      methods: [apigw.HttpMethod.DELETE],
      integration: new HttpLambdaIntegration('LeaveIntegration', leaveFn),
      authorizer,
    });
    // --- お題ごとの人数 ---
    // 触れるのは人数の行だけ。利用者のデータは、読むことも書くこともできない
    const onCounts = (action: string) =>
      new iam.PolicyStatement({
        actions: [action],
        resources: [table.tableArn],
        conditions: { 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['COUNTS'] } },
      });
    const countsFn = new NodejsFunction(this, 'CountsFn', {
      entry: path.join(root, 'apps/api/src/counts.ts'),
      runtime: NODE,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(5),
      environment: { TABLE_NAME: table.tableName, SITE_ORIGIN: siteOrigin },
      logGroup: logGroup('CountsLogs'),
      // 呼ばれるたびの記録は残さず、失敗だけを残す（ログの費用を抑えるため）
      loggingFormat: lambda.LoggingFormat.JSON,
      systemLogLevelV2: lambda.SystemLogLevel.WARN,
      applicationLogLevelV2: lambda.ApplicationLogLevel.WARN,
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      depsLockFilePath: path.join(root, 'package-lock.json'),
    });
    countsFn.addToRolePolicy(onCounts('dynamodb:UpdateItem'));
    const [countsRoute] = httpApi.addRoutes({
      path: '/counts',
      methods: [apigw.HttpMethod.POST],
      integration: new HttpLambdaIntegration('CountsIntegration', countsFn),
    });
    // 窓口ごとの上限は CDK の部品にないので、CloudFormation の項目に直接書く。先に窓口ができていないと失敗する
    const cfnStage = stage.node.defaultChild as apigw.CfnStage;
    cfnStage.routeSettings = {
      'POST /signup': { ThrottlingRateLimit: SIGNUP_THROTTLE.rateLimit, ThrottlingBurstLimit: SIGNUP_THROTTLE.burstLimit },
      'POST /counts': { ThrottlingRateLimit: COUNTS_THROTTLE.rateLimit, ThrottlingBurstLimit: COUNTS_THROTTLE.burstLimit },
      'DELETE /account': { ThrottlingRateLimit: LEAVE_THROTTLE.rateLimit, ThrottlingBurstLimit: LEAVE_THROTTLE.burstLimit },
    };
    stage.node.addDependency(signUpRoute, countsRoute, leaveRoute);

    // --- AIレビュー ---
    if (aiReview !== 'none') {
      // デプロイ先のリージョンを変えたとき、使えない場所なら synth の時点で止める
      if (aiReview === 'bedrock' && !AI_REVIEW_MODEL.regions.includes(this.region)) {
        throw new Error(
          `aiReview=bedrock は ${AI_REVIEW_MODEL.regions.join(' / ')} で使えます（今は ${this.region}）`,
        );
      }
      const reviewsFn = new NodejsFunction(this, 'ReviewsFn', {
        entry: path.join(root, 'apps/api/src/reviews.ts'),
        runtime: NODE,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        // API Gateway の上限が30秒。AIの待ち時間（REVIEW_TIMEOUT_MS）＋回数を戻す時間より長くする
        timeout: Duration.seconds(29),
        logGroup: logGroup('ReviewsLogs'),
        environment: {
          TABLE_NAME: table.tableName,
          AI_REVIEW_PROVIDER: aiReview,
          ...(aiReview === 'bedrock' ? { AI_REVIEW_MODEL_ID: AI_REVIEW_MODEL.profileId } : {}),
          REVIEW_USER_LIMIT: String(AI_REVIEW_DAILY_LIMITS.perUser),
          REVIEW_TOTAL_LIMIT: String(AI_REVIEW_DAILY_LIMITS.total),
        },
        bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
        depsLockFilePath: path.join(root, 'package-lock.json'),
      });
      // 使うのは回数の読み取りと加算だけ
      table.grant(reviewsFn, 'dynamodb:GetItem', 'dynamodb:UpdateItem');
      if (aiReview === 'bedrock') {
        // 指定した推論プロファイルを通したときだけ、そのモデルを呼べる
        const profileArn = this.formatArn({ service: 'bedrock', resource: 'inference-profile', resourceName: AI_REVIEW_MODEL.profileId });
        reviewsFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock:InvokeModel'], resources: [profileArn] }));
        reviewsFn.addToRolePolicy(
          new iam.PolicyStatement({
            actions: ['bedrock:InvokeModel'],
            resources: AI_REVIEW_MODEL.regions.map((region) =>
              this.formatArn({ service: 'bedrock', region, account: '', resource: 'foundation-model', resourceName: AI_REVIEW_MODEL.foundationModelId }),
            ),
            conditions: { StringEquals: { 'bedrock:InferenceProfileArn': profileArn } },
          }),
        );
      }
      httpApi.addRoutes({
        path: '/reviews',
        methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST],
        integration: new HttpLambdaIntegration('ReviewsIntegration', reviewsFn),
        authorizer,
      });
    }

    // --- 失敗を知らせるメール ---
    const topic = alertEmail ? new sns.Topic(this, 'AlertTopic', { displayName: 'DiagramDrill' }) : undefined;
    // EmailSubscription を使うと、部品の名前（公開の記録に出る）に宛先が入るので、名前を決めて作る
    if (topic && alertEmail) new sns.Subscription(this, 'AlertEmail', { topic, protocol: sns.SubscriptionProtocol.EMAIL, endpoint: alertEmail });

    /** 名前はメールの件名に入る。件名に日本語は使えないので、説明のほうに書く */
    const alarm = (name: string, metric: cloudwatch.IMetric, threshold: number, alarmDescription: string) => {
      const a = new cloudwatch.Alarm(this, `${name}Alarm`, {
        alarmName: `${this.stackName}-${name}`,
        alarmDescription,
        metric,
        threshold,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        // だれも使っていない間は記録がない。失敗とは数えない
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      if (topic) a.addAlarmAction(new SnsAction(topic));
      return a;
    };

    // --- API の自動停止 ---
    // メールの宛先が無くても、止めるほうは必ず動かす
    const stopApiFn = new NodejsFunction(this, 'StopApiFn', {
      entry: path.join(root, 'apps/api/src/stopApi.ts'),
      runtime: NODE,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(30),
      environment: { API_ID: httpApi.apiId },
      logGroup: logGroup('StopApiLogs'),
      // やり直しても止められなかったときは、別のメールで知らせる
      onFailure: topic && new SnsDestination(topic),
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      depsLockFilePath: path.join(root, 'package-lock.json'),
    });
    // できるのは、この API の設定を変えることだけ
    stopApiFn.addToRolePolicy(
      new iam.PolicyStatement({ actions: ['apigateway:PATCH'], resources: [this.formatArn({ service: 'apigateway', account: '', resource: '/apis', resourceName: httpApi.apiId })] }),
    );
    alarm(
      'ApiStopped',
      httpApi.metricDataProcessed({ statistic: 'Sum', period: API_STOP.period }),
      API_STOP.bytes,
      `API の通信量が${API_STOP.period.toMinutes()}分で${API_STOP.bytes / 1_000_000}MBを超えたので、請求を抑えるために API を自動で止めます。止まったかの確かめ方と戻し方は docs/GUIDE.md の「API の自動停止」にあります。`,
    ).addAlarmAction(new LambdaAction(stopApiFn));

    if (topic) {
      // API が返した 5xx。Lambda が落ちたとき、時間切れ、同時実行の不足も、ここに入る
      alarm(
        'ApiErrors',
        httpApi.metricServerError({ statistic: 'Sum', period: ERROR_ALARM.period }),
        ERROR_ALARM.count,
        `API の失敗が${ERROR_ALARM.period.toMinutes()}分で${ERROR_ALARM.count}回以上ありました。することは docs/SECURITY.md の「何か起きたとき」にあります。`,
      );
      // 1日の回数を使い切ったときと、Cognito のメールの上限に先に達したとき（画面には受け付けたと出るので、ここで気づく）。
      // Lambda のログは行の頭に時刻などが付き、JSON としては読めないので、言葉で探す
      const stopped = signUpLogs.addMetricFilter('SignUpStopped', {
        filterPattern: logs.FilterPattern.anyTerm('signup_daily_limit', 'LimitExceededException'),
        metricNamespace: this.stackName,
        metricName: 'SignUpStopped',
      });
      alarm(
        'SignUpStopped',
        // 連打されても、メールは多くて1時間に1通ほど
        stopped.metric({ statistic: 'Sum', period: Duration.hours(1) }),
        1,
        '新規登録の受付か、登録コードのメールが、1日の上限に達しました。日本時間の18時に戻ります。することは docs/SECURITY.md の「何か起きたとき」にあります。',
      );
    }

    // --- お題ごとの人数のメール ---
    if (topic) {
      const reportFn = new NodejsFunction(this, 'CountsReportFn', {
        entry: path.join(root, 'apps/api/src/countsReport.ts'),
        runtime: NODE,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        timeout: Duration.seconds(30),
        environment: { TABLE_NAME: table.tableName, TOPIC_ARN: topic.topicArn },
        logGroup: logGroup('CountsReportLogs'),
        onFailure: new SnsDestination(topic),
        bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
        depsLockFilePath: path.join(root, 'package-lock.json'),
      });
      reportFn.addToRolePolicy(onCounts('dynamodb:Query'));
      topic.grantPublish(reportFn);
      // 毎週月曜 9:00（日本時間）
      new events.Rule(this, 'CountsReportSchedule', { schedule: events.Schedule.cron({ minute: '0', hour: '0', weekDay: 'MON' }), targets: [new LambdaFunction(reportFn)] });
    }

    // --- 画面の配信 ---
    // `npm run build` 済みなら apps/web/dist と、接続先を書いた config.json を S3 に置く。
    // 接続先はビルド時に埋め込まず実行時に読むので、スタックの値が変わっても画面を作り直す必要がない
    const webDist = path.join(root, 'apps/web/dist');
    if (fs.existsSync(path.join(webDist, 'index.html'))) {
      // ファイル名に中身のハッシュが付くもの。中身が変われば名前も変わるので、長くキャッシュさせる。
      // 古い画面を開いたままの人が読めなくならないよう、前の版のファイルも消さない
      const assets = new s3deploy.BucketDeployment(this, 'DeployAssets', {
        destinationBucket: site,
        sources: [s3deploy.Source.asset(webDist)],
        exclude: ['*'],
        include: ['assets/*'],
        prune: false,
        cacheControl: [s3deploy.CacheControl.fromString('public, max-age=31536000, immutable')],
      });
      // index.html と config.json。毎回新しいものを確かめさせる（古い画面が残らないように）
      const web = new s3deploy.BucketDeployment(this, 'DeployWeb', {
        destinationBucket: site,
        sources: [
          s3deploy.Source.asset(webDist),
          s3deploy.Source.jsonData('config.json', {
            apiUrl: httpApi.apiEndpoint,
            userPoolId: userPool.userPoolId,
            userPoolClientId: client.userPoolClientId,
            aiReview: aiReview !== 'none',
            signUp: signUp === 'open',
          }),
        ],
        exclude: ['assets/*'],
        cacheControl: [s3deploy.CacheControl.noCache()],
        distribution,
        distributionPaths: ['/*'],
      });
      web.node.addDependency(assets);
    } else {
      // ビルド忘れで画面の配置が黙って抜けないよう、synth / deploy 時に警告を出す
      Annotations.of(this).addWarning(
        'apps/web/dist がないため画面（と config.json）を配置しません。先に `npm run build` を実行してください',
      );
    }

    new CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
    new CfnOutput(this, 'SiteBucketName', { value: site.bucketName });
    new CfnOutput(this, 'SiteUrl', { value: siteOrigin });
  }
}

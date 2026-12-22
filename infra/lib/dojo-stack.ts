import * as fs from 'node:fs';
import * as path from 'node:path';
import { Annotations, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import type { Construct } from 'constructs';

const root = path.join(__dirname, '..', '..');

/** AIレビューの提供元。none なら API も画面のボタンも作らない。mock はAIを呼ばず見本を返す（費用なし）。bedrock は本物のAI（従量課金） */
const AI_REVIEW_PROVIDERS = ['none', 'mock', 'bedrock'] as const;
type AiReviewProvider = (typeof AI_REVIEW_PROVIDERS)[number];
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

export interface DojoStackProps extends StackProps {
  aiReview?: AiReviewProvider;
}

/** `-c aiReview=...` の値を確かめる。打ち間違いを none 扱いにして黙って無効にしない */
export function parseAiReview(v: unknown): AiReviewProvider {
  if (v === undefined) return 'none';
  const found = AI_REVIEW_PROVIDERS.find((p) => p === v);
  if (!found) throw new Error(`aiReview は ${AI_REVIEW_PROVIDERS.join(' / ')} のどれかを指定してください: ${String(v)}`);
  return found;
}

export class DojoStack extends Stack {
  constructor(scope: Construct, id: string, { aiReview = 'none', ...props }: DojoStackProps = {}) {
    super(scope, id, props);

    // --- 認証 ---
    const userPool = new cognito.UserPool(this, 'UserPool', {
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      // 画面の案内（authErrors.ts / AuthDialog.tsx）と揃えること
      passwordPolicy: { minLength: 8, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const client = userPool.addClient('WebClient', { authFlows: { userSrp: true }, preventUserExistenceErrors: true });

    // --- データ ---
    const table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      // AIレビューの日ごとの回数だけに付く。提出・最高点には付かないので消えない
      timeToLiveAttribute: 'expiresAt',
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // --- API ---
    const submissionsFn = new NodejsFunction(this, 'SubmissionsFn', {
      entry: path.join(root, 'apps/api/src/submissions.ts'),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      environment: { TABLE_NAME: table.tableName },
      bundling: { format: OutputFormat.ESM, minify: true, sourceMap: true },
      depsLockFilePath: path.join(root, 'package-lock.json'),
    });
    table.grantReadWriteData(submissionsFn);

    const site = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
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
    const siteHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SiteHeaders', {
      securityHeadersBehavior: { contentSecurityPolicy: { contentSecurityPolicy: csp, override: true } },
    });
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: siteHeaders,
      },
      defaultRootObject: 'index.html',
    });

    const httpApi = new apigw.HttpApi(this, 'HttpApi', {
      // スロットリングを付けるため、既定ステージは自前で作る
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [`https://${distribution.distributionDomainName}`, 'http://localhost:5173'],
        allowMethods: [apigw.CorsHttpMethod.GET, apigw.CorsHttpMethod.POST],
        allowHeaders: ['Authorization', 'Content-Type'],
      },
    });
    // セルフサインアップ可能なので、乱用やコスト増を防ぐためAPI全体の流量を絞る（値は運用で調整）
    httpApi.addStage('DefaultStage', {
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: 20, burstLimit: 40 },
    });
    const authorizer = new HttpJwtAuthorizer('CognitoAuthorizer', userPool.userPoolProviderUrl, {
      jwtAudience: [client.userPoolClientId],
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

    // --- AIレビュー ---
    if (aiReview !== 'none') {
      // CLI の既定リージョンが優先されるので、使えない場所へのデプロイを synth の時点で止める
      if (aiReview === 'bedrock' && !AI_REVIEW_MODEL.regions.includes(this.region)) {
        throw new Error(
          `aiReview=bedrock は ${AI_REVIEW_MODEL.regions.join(' / ')} で使えます（今は ${this.region}）。AWS_REGION=ap-northeast-1 を付けて実行してください`,
        );
      }
      const reviewsFn = new NodejsFunction(this, 'ReviewsFn', {
        entry: path.join(root, 'apps/api/src/reviews.ts'),
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        // API Gateway の上限が30秒。AIの待ち時間（REVIEW_TIMEOUT_MS）＋回数を戻す時間より長くする
        timeout: Duration.seconds(29),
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

    // --- 画面の配信 ---
    // `npm run build` 済みなら apps/web/dist と、接続先を書いた config.json を S3 に置く。
    // 接続先はビルド時に埋め込まず実行時に読むので、スタックの値が変わっても画面を作り直す必要がない
    const webDist = path.join(root, 'apps/web/dist');
    if (fs.existsSync(path.join(webDist, 'index.html'))) {
      new s3deploy.BucketDeployment(this, 'DeployWeb', {
        destinationBucket: site,
        sources: [
          s3deploy.Source.asset(webDist),
          s3deploy.Source.jsonData('config.json', {
            apiUrl: httpApi.apiEndpoint,
            userPoolId: userPool.userPoolId,
            userPoolClientId: client.userPoolClientId,
            aiReview: aiReview !== 'none',
          }),
        ],
        distribution,
        distributionPaths: ['/*'],
      });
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
    new CfnOutput(this, 'SiteUrl', { value: `https://${distribution.distributionDomainName}` });
  }
}

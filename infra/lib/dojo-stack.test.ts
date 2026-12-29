import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { DojoStack } from './dojo-stack';
import { EdgeStack } from './edge-stack';
import { parseSettings } from './settings';

const WAF = 'arn:aws:wafv2:us-east-1:111122223333:global/webacl/test/id';

function synth(settings: Record<string, unknown> = {}, region = 'ap-northeast-1') {
  // Lambda のまとめ処理は時間がかかるうえ、ここで確かめることに関係しないので省く
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const s = parseSettings(settings);
  return Template.fromStack(
    new DojoStack(app, 'Test', { ...s, webAclArn: s.cloudFrontPlan === 'free' ? WAF : undefined, env: { account: '111122223333', region } }),
  );
}

describe('請求の歯止め', () => {
  it('CloudFront は超過料金のない定額プラン（Free）に入れ、WAF を付ける', () => {
    const t = synth();
    t.hasResourceProperties('AWS::PricingPlanManager::Subscription', { PlanFamily: 'CloudFront', PlanTier: 'FREE', ResourceArns: Match.arrayWith([WAF]) });
    t.hasResourceProperties('AWS::CloudFront::Distribution', { DistributionConfig: { WebACLId: WAF } });
    // Free では自作のレスポンスヘッダーポリシーとキャッシュポリシーを使えない
    t.resourceCountIs('AWS::CloudFront::ResponseHeadersPolicy', 0);
    t.resourceCountIs('AWS::CloudFront::CachePolicy', 0);
  });

  it('従量課金を選んだら、定額プランも WAF も付けない', () => {
    const t = synth({ cloudFrontPlan: 'payg' });
    t.resourceCountIs('AWS::PricingPlanManager::Subscription', 0);
    t.hasResourceProperties('AWS::CloudFront::Distribution', { DistributionConfig: { WebACLId: Match.absent() } });
  });

  it('API と DynamoDB に流量の上限がある', () => {
    const t = synth();
    t.hasResourceProperties('AWS::ApiGatewayV2::Stage', { DefaultRouteSettings: { ThrottlingRateLimit: 5, ThrottlingBurstLimit: 20 } });
    t.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
      WriteOnDemandThroughputSettings: { MaxWriteRequestUnits: 15 },
      Replicas: [Match.objectLike({ ReadOnDemandThroughputSettings: { MaxReadRequestUnits: 30 } })],
    });
  });

  /** Lambda の役割に付いている許可 */
  const statementsOf = (t: Template, fn: Record<string, any>) =>
    Object.values(t.findResources('AWS::IAM::Policy'))
      .filter((p) => p.Properties.Roles.some((r: { Ref: string }) => r.Ref === fn.Properties.Role['Fn::GetAtt'][0]))
      .flatMap((p) => p.Properties.PolicyDocument.Statement);

  /** SignUpFn とそのID */
  const signUpFn = (t: Template) => Object.entries(t.findResources('AWS::Lambda::Function')).filter(([, f]) => f.Properties.Environment?.Variables?.SIGN_UP)[0];

  it('Cognito に直接登録する道は、新規登録を開けていても閉じておく', () => {
    for (const signUp of ['open', 'closed']) {
      const t = synth({ signUp });
      t.hasResourceProperties('AWS::Cognito::UserPool', { AdminCreateUserConfig: { AllowAdminCreateUserOnly: true } });
      expect(signUpFn(t)[1].Properties.Environment.Variables.SIGN_UP).toBe(signUp);
    }
  });

  it('新規登録の開け閉めで、作られるものは変わらない（自動公開が「削除」とみなして止まらないように）', () => {
    const ids = (signUp: string) => Object.keys(synth({ signUp }).toJSON().Resources).sort();
    expect(ids('open')).toEqual(ids('closed'));
  });

  it('新規登録の受付・お題ごとの人数・退会には、ほかの API とは別の低い流量の上限がある。窓口ができてから設定する', () => {
    const t = synth();
    const [stage] = Object.values(t.findResources('AWS::ApiGatewayV2::Stage'));
    expect(stage.Properties.RouteSettings).toEqual({
      'POST /signup': { ThrottlingRateLimit: 1, ThrottlingBurstLimit: 3 },
      'POST /counts': { ThrottlingRateLimit: 1, ThrottlingBurstLimit: 5 },
      'DELETE /account': { ThrottlingRateLimit: 1, ThrottlingBurstLimit: 2 },
    });
    for (const RouteKey of Object.keys(stage.Properties.RouteSettings)) {
      const [routeId] = Object.keys(t.findResources('AWS::ApiGatewayV2::Route', { Properties: { RouteKey } }));
      expect(stage.DependsOn).toContain(routeId);
    }
  });

  it('新規登録は、メールの上限（1日50通）と無料の範囲（月1万人）に収まる数で毎日止める', () => {
    const t = synth();
    const limit = Number(signUpFn(t)[1].Properties.Environment.Variables.SIGNUP_DAILY_LIMIT);
    expect(limit).toBeLessThan(50);
    expect(limit * 31).toBeLessThan(10_000);
  });

  it('新規登録の受付ができるのは、回数の加算と、このユーザープールに利用者を作ることだけ', () => {
    const t = synth();
    const statements = statementsOf(t, signUpFn(t)[1]);
    expect(statements.map((s) => s.Action)).toEqual(['dynamodb:UpdateItem', 'cognito-idp:AdminCreateUser']);
    const [poolId] = Object.keys(t.findResources('AWS::Cognito::UserPool'));
    expect(statements[1].Resource).toEqual({ 'Fn::GetAtt': [poolId, 'Arn'] });
  });

  it('退会ができるのは、テーブルの読み取り・目印の書き込み・削除だけ。Cognito の利用者を選んで消す権限は、どこにも付けない', () => {
    const t = synth({ aiReview: 'mock' });
    const [[, fn]] = Object.entries(t.findResources('AWS::Lambda::Function')).filter(([id]) => id.startsWith('LeaveFn'));
    expect(statementsOf(t, fn).map((s) => s.Action)).toEqual([['dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:DeleteItem']]);
    expect(JSON.stringify(t.toJSON())).not.toContain('AdminDeleteUser');
  });

  it('登録コードのメールに、Cognito が求める2つの目印が入っている', () => {
    const [pool] = Object.values(synth().findResources('AWS::Cognito::UserPool'));
    const body = pool.Properties.AdminCreateUserConfig.InviteMessageTemplate.EmailMessage;
    expect(body).toContain('{####}');
    expect(body).toContain('{username}');
    expect(pool.Properties.Policies.PasswordPolicy.TemporaryPasswordValidityDays).toBe(1);
  });

  it('予備の歯止め（PreSignUpFn）を付け、ログを書く権限は付けない', () => {
    const t = synth();
    const [pool] = Object.values(t.findResources('AWS::Cognito::UserPool'));
    const fn = t.findResources('AWS::Lambda::Function')[pool.Properties.LambdaConfig.PreSignUp['Fn::GetAtt'][0]];
    const role = fn.Properties.Role['Fn::GetAtt'][0];
    expect(t.findResources('AWS::IAM::Role')[role].Properties.ManagedPolicyArns).toBeUndefined();
  });

  it('宛先があれば予算アラートを作る。なければ警告だけ出す', () => {
    synth({ alertEmail: 'a@example.com', monthlyBudgetUsd: 20 }).hasResourceProperties('AWS::Budgets::Budget', {
      Budget: { BudgetLimit: { Amount: 20, Unit: 'USD' } },
      NotificationsWithSubscribers: Match.arrayWith([Match.objectLike({ Subscribers: [{ SubscriptionType: 'EMAIL', Address: 'a@example.com' }] })]),
    });
    synth().resourceCountIs('AWS::Budgets::Budget', 0);
  });

  it('宛先があれば、API の失敗と新規登録の上限を、同じ宛先にメールで知らせる。なければ何も作らない', () => {
    const t = synth({ alertEmail: 'a@example.com' });
    t.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'a@example.com' });
    const [topic] = Object.keys(t.findResources('AWS::SNS::Topic'));
    const [apiId] = Object.keys(t.findResources('AWS::ApiGatewayV2::Api'));
    const common = { AlarmActions: [{ Ref: topic }], Statistic: 'Sum', EvaluationPeriods: 1, ComparisonOperator: 'GreaterThanOrEqualToThreshold', TreatMissingData: 'notBreaching' };
    t.hasResourceProperties('AWS::CloudWatch::Alarm', {
      ...common, AlarmName: 'Test-ApiErrors', Namespace: 'AWS/ApiGateway', MetricName: '5xx', Dimensions: [{ Name: 'ApiId', Value: { Ref: apiId } }], Period: 900, Threshold: 3,
    });
    t.hasResourceProperties('AWS::CloudWatch::Alarm', { ...common, AlarmName: 'Test-SignUpStopped', Namespace: 'Test', MetricName: 'SignUpStopped', Period: 3600, Threshold: 1 });

    // 探す先は、新規登録の受付のログ
    const { LogGroup } = signUpFn(t)[1].Properties.LoggingConfig;
    t.hasResourceProperties('AWS::Logs::MetricFilter', { LogGroupName: LogGroup, FilterPattern: '?"signup_daily_limit" ?"LimitExceededException"' });

    // 無料の枠（アラーム10個、自分で作る指標10個）に収める
    t.resourceCountIs('AWS::CloudWatch::Alarm', 3);
    t.resourceCountIs('AWS::Logs::MetricFilter', 1);

    const none = synth();
    for (const type of ['AWS::SNS::Topic', 'AWS::Logs::MetricFilter']) none.resourceCountIs(type, 0);
  });

  it('API の通信量が多すぎたら、この API だけを変えられる Lambda が止める。宛先が無くても止め、あればメールも送る', () => {
    for (const alertEmail of [undefined, 'a@example.com']) {
      const t = synth(alertEmail ? { alertEmail } : {});
      const [apiId] = Object.keys(t.findResources('AWS::ApiGatewayV2::Api'));
      const [[fnId, fn]] = Object.entries(t.findResources('AWS::Lambda::Function')).filter(([id]) => id.startsWith('StopApiFn'));
      const topics = Object.keys(t.findResources('AWS::SNS::Topic')).map((Ref) => ({ Ref }));
      expect(topics).toHaveLength(alertEmail ? 1 : 0);
      t.hasResourceProperties('AWS::CloudWatch::Alarm', {
        AlarmName: 'Test-ApiStopped', Namespace: 'AWS/ApiGateway', MetricName: 'DataProcessed', Dimensions: [{ Name: 'ApiId', Value: { Ref: apiId } }],
        Statistic: 'Sum', Period: 300, EvaluationPeriods: 1, Threshold: 100_000_000, ComparisonOperator: 'GreaterThanOrEqualToThreshold', TreatMissingData: 'notBreaching',
        AlarmActions: [...topics, { 'Fn::GetAtt': [fnId, 'Arn'] }],
      });
      t.hasResourceProperties('AWS::Lambda::Permission', { FunctionName: { 'Fn::GetAtt': [fnId, 'Arn'] }, Principal: 'lambda.alarms.cloudwatch.amazonaws.com' });
      expect(fn.Properties.Environment.Variables.API_ID).toEqual({ Ref: apiId });
      const [patch, ...rest] = statementsOf(t, fn).filter((s) => s.Action !== 'sns:Publish');
      expect(rest).toEqual([]);
      expect(patch.Action).toBe('apigateway:PATCH');
      expect(JSON.stringify(patch.Resource)).toContain(`::/apis/",{"Ref":"${apiId}"}`);
      if (alertEmail) t.hasResourceProperties('AWS::Lambda::EventInvokeConfig', { FunctionName: { Ref: fnId }, DestinationConfig: { OnFailure: { Destination: topics[0] } } });
    }
  });

  it('自動で止める通信量は、ほかの上限いっぱいの使い方（一覧の読み取りと、図の保存）では届かない', () => {
    const t = synth();
    const [stage] = Object.values(t.findResources('AWS::ApiGatewayV2::Stage'));
    const [table] = Object.values(t.findResources('AWS::DynamoDB::GlobalTable'));
    const [stop] = Object.values(t.findResources('AWS::CloudWatch::Alarm'));
    // 読み取り1回は4KB、図は1件16KB（packages/shared の DRAFT_MAX_BYTES）
    const read = table.Properties.Replicas[0].ReadOnDemandThroughputSettings.MaxReadRequestUnits * 4096;
    const save = stage.Properties.DefaultRouteSettings.ThrottlingRateLimit * 16 * 1024;
    expect((read + save) * stop.Properties.Period).toBeLessThan(stop.Properties.Threshold);
  });

  it('お題ごとの人数を受け取る・知らせる Lambda は、人数の行だけに触れる。知らせるのは週1回、同じ宛先に', () => {
    const t = synth({ alertEmail: 'a@example.com' });
    const [table] = Object.keys(t.findResources('AWS::DynamoDB::GlobalTable'));
    const [topic] = Object.keys(t.findResources('AWS::SNS::Topic'));
    const only = (Action: string) => ({
      Action, Effect: 'Allow', Resource: { 'Fn::GetAtt': [table, 'Arn'] },
      Condition: { 'ForAllValues:StringEquals': { 'dynamodb:LeadingKeys': ['COUNTS'] } },
    });
    const find = (name: string) => Object.entries(t.findResources('AWS::Lambda::Function')).filter(([id]) => id.startsWith(name))[0];
    const [, counts] = find('CountsFn');
    expect(statementsOf(t, counts)).toEqual([only('dynamodb:UpdateItem')]);
    expect(counts.Properties.LoggingConfig).toMatchObject({ LogFormat: 'JSON', SystemLogLevel: 'WARN' });

    const [reportId, report] = find('CountsReportFn');
    const statements = statementsOf(t, report);
    expect(statements).toContainEqual(only('dynamodb:Query'));
    for (const s of statements.filter((s) => s.Action !== 'dynamodb:Query')) expect(s).toMatchObject({ Action: 'sns:Publish', Resource: { Ref: topic } });
    t.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'cron(0 0 ? * MON *)', Targets: [Match.objectLike({ Arn: { 'Fn::GetAtt': [reportId, 'Arn'] } })] });
    synth().resourceCountIs('AWS::Events::Rule', 0);
  });

  it('部品の名前に、メールの宛先が入らない（公開の記録に出るため）', () => {
    const ids = Object.keys(synth({ alertEmail: 'someone@example.com' }).toJSON().Resources);
    expect(ids.filter((id) => /someone/i.test(id))).toEqual([]);
  });

  it('自分で作る Lambda のログには期限がある', () => {
    synth({ aiReview: 'mock' }).allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 90 });
  });
});

describe('利用者のデータ', () => {
  it('ユーザープールとテーブルは、削除保護を付け、スタックから外れても残す', () => {
    const t = synth();
    const keep = { DeletionPolicy: 'RetainExceptOnCreate', UpdateReplacePolicy: 'Retain' };
    t.hasResource('AWS::Cognito::UserPool', { ...keep, Properties: { DeletionProtection: 'ACTIVE' } });
    t.hasResource('AWS::DynamoDB::GlobalTable', {
      ...keep,
      Properties: { Replicas: [Match.objectLike({ DeletionProtectionEnabled: true, PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true } })] },
    });
  });

  it('API の Lambda に、全員分を読む権限（Scan）やまとめ読みの権限を付けない', () => {
    const actions = Object.values(synth({ aiReview: 'mock' }).findResources('AWS::IAM::Policy'))
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .flatMap((s) => s.Action)
      .filter((a: string) => a.startsWith('dynamodb:'));
    expect([...new Set(actions)].sort()).toEqual(['dynamodb:ConditionCheckItem', 'dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem']);
  });
});

describe('画面の配信', () => {
  it('CSP を付ける', () => {
    synth().hasResourceProperties('AWS::CloudFront::Function', {
      FunctionCode: Match.stringLikeRegexp("content-security-policy.*default-src 'none'.*cognito-idp\\.ap-northeast-1\\.amazonaws\\.com"),
    });
  });

  it('画面のURLを、S3 に置いた HTML の名前に直す', () => {
    const [{ Properties }] = Object.entries(synth().findResources('AWS::CloudFront::Function')).filter(([id]) => id.startsWith('PageUrl')).map(([, f]) => f);
    expect(Properties.FunctionCode).toMatch(/^[\x20-\x7e\n]+$/);
    const handler = new Function(`${Properties.FunctionCode}; return handler`)();
    const to = (uri: string) => handler({ request: { uri } }).uri;
    expect(to('/')).toBe('/index.html');
    expect(to('/p/static-site')).toBe('/p/static-site.html');
    expect(to('/p/static-site/')).toBe('/p/static-site.html');
    expect(to('/about')).toBe('/about.html');
    expect(to('/my/my-1/edit')).toBe('/my.html');
    for (const file of ['/config.json', '/assets/index-a.b.js', '/og.png', '/robots.txt', '/p/static-site.html']) expect(to(file)).toBe(file);
  });

  it('無いページには、404 と案内の画面を返す。S3 が 404 を返せるように、CloudFront に一覧の権限を付ける', () => {
    const t = synth();
    t.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: { DefaultRootObject: 'index.html', CustomErrorResponses: [{ ErrorCode: 404, ResponseCode: 404, ResponsePagePath: '/404.html' }] },
    });
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Action: ['s3:GetObject', 's3:ListBucket'], Effect: 'Allow', Principal: { Service: 'cloudfront.amazonaws.com' } })]) },
    });
  });
});

describe('API', () => {
  it('新規登録の受付とお題ごとの人数のほかは、どの窓口もログインが必要で、画面が使うメソッドを CORS で許す', () => {
    const t = synth({ aiReview: 'mock' });
    const routes = Object.values(t.findResources('AWS::ApiGatewayV2::Route')).map((r) => r.Properties);
    expect(routes.map((r) => r.RouteKey)).toEqual(expect.arrayContaining(['GET /custom-problems', 'PUT /custom-problems/{id}', 'DELETE /custom-problems/{id}', 'GET /drafts/{id}', 'PUT /drafts/{id}', 'DELETE /account']));
    expect(routes.filter((r) => r.AuthorizationType !== 'JWT').map((r) => r.RouteKey)).toEqual(['POST /signup', 'POST /counts']);
    const [api] = Object.values(t.findResources('AWS::ApiGatewayV2::Api'));
    const methods = new Set(routes.map((r) => r.RouteKey.split(' ')[0]));
    expect(api.Properties.CorsConfiguration.AllowMethods).toEqual(expect.arrayContaining([...methods]));
  });
});

describe('AIレビュー', () => {
  it('none では API を作らず、mock では AI を呼ぶ権限を付けない', () => {
    const route = { RouteKey: 'POST /reviews' };
    expect(Object.keys(synth().findResources('AWS::ApiGatewayV2::Route', { Properties: route }))).toHaveLength(0);
    const mock = synth({ aiReview: 'mock' });
    mock.hasResourceProperties('AWS::ApiGatewayV2::Route', route);
    expect(JSON.stringify(mock.toJSON())).not.toContain('bedrock:InvokeModel');
  });

  it('使えないリージョンでは synth の時点で止まる', () => {
    expect(() => synth({ aiReview: 'bedrock', alertEmail: 'a@example.com' }, 'us-west-2')).toThrow('ap-northeast-1');
  });
});

describe('EdgeStack', () => {
  it('CloudFront 用の WAF を、Free プランの上限（5個）に収まるルールで作る', () => {
    const app = new App();
    const t = Template.fromStack(new EdgeStack(app, 'Edge', { env: { account: '111122223333', region: 'us-east-1' } }));
    const [acl] = Object.values(t.findResources('AWS::WAFv2::WebACL'));
    expect(acl.Properties.Scope).toBe('CLOUDFRONT');
    expect(acl.Properties.Rules.length).toBeLessThanOrEqual(5);
  });
});

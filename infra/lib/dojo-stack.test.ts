import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { DojoStack } from './dojo-stack';
import { EdgeStack } from './edge-stack';
import { parseSettings } from './settings';
import shared from '../deploy.json';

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

  it('新規登録は、設定で open にしたときだけ受け付ける。公開用の設定は、いまは closed', () => {
    const only = (settings: Record<string, unknown>) => {
      const [pool] = Object.values(synth(settings).findResources('AWS::Cognito::UserPool'));
      return pool.Properties.AdminCreateUserConfig.AllowAdminCreateUserOnly;
    };
    expect(only({})).toBe(true);
    expect(only(shared)).toBe(true);
    expect(only({ signUp: 'open' })).toBe(false);
  });

  it('新規登録は、無料の範囲（月1万人）に収まる数で毎日止める', () => {
    const t = synth();
    const [[id, fn]] = Object.entries(t.findResources('AWS::Lambda::Function')).filter(([, f]) => f.Properties.Environment?.Variables?.SIGNUP_DAILY_LIMIT);
    expect(Number(fn.Properties.Environment.Variables.SIGNUP_DAILY_LIMIT) * 31).toBeLessThan(10_000);
    t.hasResourceProperties('AWS::Cognito::UserPool', { LambdaConfig: { PreSignUp: { 'Fn::GetAtt': [id, 'Arn'] } } });
    // 連打されたときにログの料金が膨らまないよう、ログを書く権限は付けない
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
    expect([...new Set(actions)].sort()).toEqual(['dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem']);
  });
});

describe('画面の配信', () => {
  it('CSP を付ける', () => {
    synth().hasResourceProperties('AWS::CloudFront::Function', {
      FunctionCode: Match.stringLikeRegexp("content-security-policy.*default-src 'none'.*cognito-idp\\.ap-northeast-1\\.amazonaws\\.com"),
    });
  });
});

describe('API', () => {
  it('どの窓口もログインが必要で、画面が使うメソッドを CORS で許す', () => {
    const t = synth({ aiReview: 'mock' });
    const routes = Object.values(t.findResources('AWS::ApiGatewayV2::Route')).map((r) => r.Properties);
    expect(routes.map((r) => r.RouteKey)).toEqual(expect.arrayContaining(['GET /custom-problems', 'PUT /custom-problems/{id}', 'DELETE /custom-problems/{id}']));
    expect(routes.filter((r) => r.AuthorizationType !== 'JWT')).toEqual([]);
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

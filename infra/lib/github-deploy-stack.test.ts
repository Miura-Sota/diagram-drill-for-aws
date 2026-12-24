import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { GitHubDeployStack } from './github-deploy-stack';

const ACCOUNT = '111122223333';
const template = Template.fromStack(
  new GitHubDeployStack(new App(), 'Test', { deployRegions: ['ap-northeast-1', 'us-east-1'], env: { account: ACCOUNT, region: 'ap-northeast-1' } }),
);

describe('自動公開の権限', () => {
  it('このリポジトリの main で動く ci.yml だけが使える', () => {
    const [role] = Object.values(template.findResources('AWS::IAM::Role'));
    const [statement, ...rest] = role.Properties.AssumeRolePolicyDocument.Statement;
    expect(rest).toEqual([]);
    expect(statement.Action).toBe('sts:AssumeRoleWithWebIdentity');
    // あいまいな一致（StringLike や *）を使わない
    expect(statement.Condition).toEqual({
      StringEquals: {
        'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
        'token.actions.githubusercontent.com:sub': 'repo:Miura-Sota@71632942/diagram-drill-for-aws@1503359699:ref:refs/heads/main',
        'token.actions.githubusercontent.com:job_workflow_ref': 'Miura-Sota/diagram-drill-for-aws/.github/workflows/ci.yml@refs/heads/main',
      },
    });
  });

  it('できるのは、CDK の準備で作られた役割への切り替えだけ', () => {
    const [policy, ...rest] = Object.values(template.findResources('AWS::IAM::Policy'));
    expect(rest).toEqual([]);
    const [statement, ...others] = policy.Properties.PolicyDocument.Statement;
    expect(others).toEqual([]);
    expect(statement.Action).toBe('sts:AssumeRole');
    expect(statement.Resource).toHaveLength(6);
    for (const arn of statement.Resource) {
      expect(arn).toMatch(new RegExp(`^arn:aws:iam::${ACCOUNT}:role/cdk-hnb659fds-(deploy|file-publishing|lookup)-role-${ACCOUNT}-(ap-northeast-1|us-east-1)$`));
    }
  });

  it('長く使えるアクセスキーを作らない', () => {
    template.resourceCountIs('AWS::IAM::User', 0);
    template.resourceCountIs('AWS::IAM::AccessKey', 0);
  });
});

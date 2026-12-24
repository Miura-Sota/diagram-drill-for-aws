import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';

/**
 * 公開を許すリポジトリ。GitHub のトークンには、名前とIDの両方が入る（2026年7月15日よりあとに作ったリポジトリの形）。
 * 名前を変えたり、持ち主を移したりしたら、ここも直して PC から公開し直す
 */
const REPOSITORY = {
  owner: 'Miura-Sota',
  ownerId: '71632942',
  name: 'diagram-drill-for-aws',
  id: '1503359699',
};
const MAIN = 'refs/heads/main';
const WORKFLOW = '.github/workflows/ci.yml';

const GITHUB = 'token.actions.githubusercontent.com';

export interface GitHubDeployStackProps extends StackProps {
  /** 公開先のリージョン（画面・APIと、CloudFront 用の WAF） */
  deployRegions: string[];
}

/**
 * main に入ったら GitHub Actions が公開するための権限。
 * 長く使えるアクセスキーは作らず、実行のたびに1時間で切れる権限を渡す（OIDC）。
 * 自動公開はこのスタックを対象にしない（権限の範囲を変えるのは、持ち主が PC から公開したときだけ）
 */
export class GitHubDeployStack extends Stack {
  constructor(scope: Construct, id: string, { deployRegions, ...props }: GitHubDeployStackProps) {
    super(scope, id, props);

    const provider = new iam.OidcProviderNative(this, 'GitHubOidc', { url: `https://${GITHUB}`, clientIds: ['sts.amazonaws.com'] });
    const { owner, ownerId, name, id: repoId } = REPOSITORY;
    const role = new iam.Role(this, 'DeployRole', {
      description: 'GitHub Actions (main) deploys diagram-drill-for-aws',
      assumedBy: new iam.WebIdentityPrincipal(provider.oidcProviderArn, {
        // PR・ほかのブランチ・ほかのワークフロー（自動レビューなど）からは使えない
        StringEquals: {
          [`${GITHUB}:aud`]: 'sts.amazonaws.com',
          [`${GITHUB}:sub`]: `repo:${owner}@${ownerId}/${name}@${repoId}:ref:${MAIN}`,
          [`${GITHUB}:job_workflow_ref`]: `${owner}/${name}/${WORKFLOW}@${MAIN}`,
        },
      }),
    });
    // CDK の準備（bootstrap）で作られた役割に切り替えるだけの権限。
    // 実際の作成・変更は、その先で CloudFormation が管理者の権限で行う
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['sts:AssumeRole'],
        resources: deployRegions.flatMap((region) =>
          ['deploy-role', 'file-publishing-role', 'lookup-role'].map(
            (kind) => `arn:aws:iam::${this.account}:role/cdk-hnb659fds-${kind}-${this.account}-${region}`,
          ),
        ),
      }),
    );

    new CfnOutput(this, 'DeployRoleArn', { value: role.roleArn });
  }
}

import * as fs from 'node:fs';
import * as path from 'node:path';
import { App } from 'aws-cdk-lib';
import { DojoStack } from '../lib/dojo-stack.js';
import { EdgeStack } from '../lib/edge-stack.js';
import { GitHubDeployStack } from '../lib/github-deploy-stack.js';
import { combineSettings, parseSettings } from '../lib/settings.js';

/** AWS CLI の既定リージョンに左右されないよう、ここで固定する */
const REGION = 'ap-northeast-1';
/** CloudFront 用の WAF は、AWS の決まりでここにしか作れない */
const EDGE_REGION = 'us-east-1';

function readJson(name: string) {
  const file = path.join(__dirname, '..', name);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`infra/${name} を読めません。カンマや引用符の抜けがないか確かめてください: ${(e as Error).message}`);
  }
}

const app = new App();
const LOCAL = 'deploy.local.json';
const saved = combineSettings(
  readJson('deploy.json'),
  fs.existsSync(path.join(__dirname, '..', LOCAL)) ? readJson(LOCAL) : {},
  // 自動公開（.github/workflows/ci.yml）だけが渡す
  process.env.CI_ALERT_EMAIL,
);
// 一時的に変えたいときは `-c aiReview=mock` のように上書きできる
const aiReview = app.node.tryGetContext('aiReview');
const settings = parseSettings({ ...saved, ...(aiReview === undefined ? {} : { aiReview }) });

const account = process.env.CDK_DEFAULT_ACCOUNT;
const edge =
  settings.cloudFrontPlan === 'free'
    ? new EdgeStack(app, 'DiagramDrillEdge', { env: { account, region: EDGE_REGION }, crossRegionReferences: true })
    : undefined;
new DojoStack(app, 'DiagramDrill', {
  ...settings,
  webAclArn: edge?.webAclArn,
  env: { account, region: REGION },
  crossRegionReferences: true,
});
new GitHubDeployStack(app, 'DiagramDrillGitHub', { deployRegions: [REGION, EDGE_REGION], env: { account, region: REGION } });

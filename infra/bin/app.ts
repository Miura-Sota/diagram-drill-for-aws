import * as fs from 'node:fs';
import * as path from 'node:path';
import { App } from 'aws-cdk-lib';
import { DojoStack } from '../lib/dojo-stack.js';
import { EdgeStack } from '../lib/edge-stack.js';
import { parseSettings } from '../lib/settings.js';

/** AWS CLI の既定リージョンに左右されないよう、ここで固定する */
const REGION = 'ap-northeast-1';

function readJson(path: string) {
  try {
    return JSON.parse(fs.readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`infra/deploy.local.json を読めません。カンマや引用符の抜けがないか確かめてください: ${(e as Error).message}`);
  }
}

const app = new App();
const file = path.join(__dirname, '..', 'deploy.local.json');
const saved = fs.existsSync(file) ? readJson(file) : {};
// 一時的に変えたいときは `-c aiReview=mock` のように上書きできる
const aiReview = app.node.tryGetContext('aiReview');
const settings = parseSettings({ ...saved, ...(aiReview === undefined ? {} : { aiReview }) });

const account = process.env.CDK_DEFAULT_ACCOUNT;
const edge =
  settings.cloudFrontPlan === 'free'
    ? new EdgeStack(app, 'DiagramDrillEdge', { env: { account, region: 'us-east-1' }, crossRegionReferences: true })
    : undefined;
new DojoStack(app, 'DiagramDrill', {
  ...settings,
  webAclArn: edge?.webAclArn,
  env: { account, region: REGION },
  crossRegionReferences: true,
});

import { App } from 'aws-cdk-lib';
import { DojoStack, parseAiReview } from '../lib/dojo-stack.js';

const app = new App();
new DojoStack(app, 'AwsDiagramDojo', {
  aiReview: parseAiReview(app.node.tryGetContext('aiReview')),
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? 'ap-northeast-1' },
});

# AWS 公式アイコン

- 入手元: [awslabs/aws-icons-for-plantuml](https://github.com/awslabs/aws-icons-for-plantuml)（AWS の公式 GitHub 組織）の `dist/` にある PNG
- 版: `v23.1`（コミット `b788ba79e8cd028be274761f0fadd8bf3b711acd`、2026-09-01）
- 著作権: Amazon.com, Inc. or its affiliates
- ライセンス: [CC BY-ND 2.0](https://creativecommons.org/licenses/by-nd/2.0/)（全文は同じフォルダの `LICENSE`）

## 守ること

- **改変しない**: 色変更・切り抜き・描き足し・SVGへの描き直しをしない。表示サイズの変更だけにする
- **出典を消さない**: 画面下の表示（`App.tsx` の `credits`）に、入手元・著作権者・ライセンスのリンクを出している
- **保存する画像にも出典を入れる**: 「画像で保存」で作る画像は、このアプリの外に渡る。作品名・著作権者・ライセンスの場所・改変していないことを画像の中に書いている（`components/picture.ts` の `CREDITS`、文言の元は `serviceIcons.ts` の `ICON_CREDIT`）。版を上げるときは `ICON_CREDIT` も直す
- AWS のロゴは使わない。AWS の提供・承認を受けたと誤解される見せ方をしない（[商標ガイドライン](https://aws.amazon.com/trademark-guidelines/)）。画面下の表示に、AWS の提供・承認ではないことと、商標の権利者を書いている

[AWS のアイコン配布ページ](https://aws.amazon.com/architecture/icons/)にある zip は、図や資料の作成への利用しか書かれておらず、アプリへの組み込みの可否が読み取れない。そのため使っていない（2026-12-22 確認）。

## 対応表

ファイル名はアプリのサービスID（`packages/shared/src/services.ts`）。中身は元ファイルと同一。

| ファイル | 元ファイル（`dist/` 以下） |
| --- | --- |
| `user.png` | `General/User.png` |
| `device.png` | `InternetOfThings/IoTThingGeneric.png` |
| `route53.png` | `NetworkingContentDelivery/Route53.png` |
| `cloudfront.png` | `NetworkingContentDelivery/CloudFront.png` |
| `waf.png` | `SecurityIdentityCompliance/WAF.png` |
| `alb.png` | `NetworkingContentDelivery/ElasticLoadBalancingApplicationLoadBalancer.png` |
| `apigw.png` | `NetworkingContentDelivery/APIGateway.png` |
| `ec2.png` | `Compute/EC2.png` |
| `ecs.png` | `Containers/ElasticContainerService.png` |
| `lambda.png` | `Compute/Lambda.png` |
| `rds.png` | `Database/RDS.png` |
| `aurora.png` | `Database/Aurora.png` |
| `dynamodb.png` | `Database/DynamoDB.png` |
| `elasticache.png` | `Database/ElastiCache.png` |
| `s3.png` | `Storage/SimpleStorageService.png` |
| `cognito.png` | `SecurityIdentityCompliance/Cognito.png` |
| `sqs.png` | `ApplicationIntegration/SimpleQueueService.png` |
| `sns.png` | `ApplicationIntegration/SimpleNotificationService.png` |
| `eventbridge.png` | `ApplicationIntegration/EventBridge.png` |
| `kinesis.png` | `Analytics/KinesisDataStreams.png` |
| `firehose.png` | `Analytics/DataFirehose.png` |
| `cloudwatch.png` | `ManagementGovernance/CloudWatch.png` |
| `region.png` | `Groups/Region.png` |
| `vpc.png` | `Groups/VPC.png` |
| `public-subnet.png` | `Groups/PublicSubnet.png` |
| `private-subnet.png` | `Groups/PrivateSubnet.png` |
| `igw.png` | `NetworkingContentDelivery/VPCInternetGateway.png` |
| `nat.png` | `NetworkingContentDelivery/VPCNATGateway.png` |
| `vpce.png` | `NetworkingContentDelivery/VPCEndpoints.png` |
| `vpn.png` | `NetworkingContentDelivery/SitetoSiteVPN.png` |
| `dx.png` | `NetworkingContentDelivery/DirectConnect.png` |
| `onprem.png` | `General/Traditionalserver.png` |
| `tgw.png` | `NetworkingContentDelivery/TransitGateway.png` |
| `datasync.png` | `MigrationModernization/DataSync.png` |
| `secrets.png` | `SecurityIdentityCompliance/SecretsManager.png` |
| `kms.png` | `SecurityIdentityCompliance/KeyManagementService.png` |
| `spot.png` | `Compute/EC2SpotInstance.png` |
| `glue.png` | `Analytics/Glue.png` |
| `athena.png` | `Analytics/Athena.png` |
| `redshift.png` | `Analytics/Redshift.png` |

import type { ServiceDef } from './types';

export const SERVICES: ServiceDef[] = [
  { id: 'user', name: 'ユーザー', short: 'User', category: 'client', roles: ['client'], options: [] },
  { id: 'device', name: 'IoTデバイス', short: 'Device', category: 'client', roles: ['device'], options: [] },
  { id: 'onprem', name: '社内のサーバー', short: '社内サーバー', category: 'client', roles: ['on-premises'], options: [] },
  { id: 'route53', name: 'Amazon Route 53', short: 'Route 53', category: 'network', roles: ['dns'], options: [] },
  { id: 'cloudfront', name: 'Amazon CloudFront', short: 'CloudFront', category: 'network', roles: ['cdn', 'cache'], options: [] },
  { id: 'igw', name: 'インターネットゲートウェイ', short: 'IGW', category: 'network', roles: ['internet-gateway'], options: [] },
  { id: 'nat', name: 'NATゲートウェイ', short: 'NAT', category: 'network', roles: ['nat'], options: [] },
  { id: 'vpce', name: 'VPCエンドポイント', short: 'エンドポイント', category: 'network', roles: ['vpc-endpoint'], options: [] },
  { id: 'vpn', name: 'AWS Site-to-Site VPN', short: 'VPN', category: 'network', roles: ['site-link'], options: [] },
  { id: 'dx', name: 'AWS Direct Connect', short: 'Direct Connect', category: 'network', roles: ['site-link'], options: [] },
  { id: 'tgw', name: 'AWS Transit Gateway', short: 'Transit GW', category: 'network', roles: ['transit-gateway'], options: [] },
  { id: 'waf', name: 'AWS WAF', short: 'WAF', category: 'security', roles: ['waf'], options: [] },
  { id: 'secrets', name: 'AWS Secrets Manager', short: 'Secrets', category: 'security', roles: ['secret-store'], options: [] },
  { id: 'kms', name: 'AWS KMS', short: 'KMS', category: 'security', roles: ['encryption-key'], options: [] },
  { id: 'alb', name: 'Application Load Balancer', short: 'ALB', category: 'network', roles: ['load-balancer'], options: [{ id: 'multiAz', label: 'マルチAZ配置' }] },
  { id: 'apigw', name: 'Amazon API Gateway', short: 'API GW', category: 'network', roles: ['api'], options: [{ id: 'throttling', label: 'スロットリング' }] },
  { id: 'ec2', name: 'Amazon EC2', short: 'EC2', category: 'compute', roles: ['compute'], options: [{ id: 'autoScaling', label: 'Auto Scaling' }, { id: 'multiAz', label: 'マルチAZ配置' }] },
  { id: 'spot', name: 'Amazon EC2 スポットインスタンス', short: 'スポット', category: 'compute', roles: ['compute', 'spot'], options: [] },
  { id: 'ecs', name: 'Amazon ECS (Fargate)', short: 'ECS', category: 'compute', roles: ['compute', 'container'], options: [{ id: 'autoScaling', label: 'Auto Scaling' }, { id: 'multiAz', label: 'マルチAZ配置' }] },
  { id: 'lambda', name: 'AWS Lambda', short: 'Lambda', category: 'compute', roles: ['compute', 'serverless'], options: [] },
  { id: 'rds', name: 'Amazon RDS', short: 'RDS', category: 'database', roles: ['database', 'rdb'], options: [{ id: 'multiAz', label: 'マルチAZ' }, { id: 'readReplica', label: 'リードレプリカ' }, { id: 'backup', label: '自動バックアップ' }] },
  { id: 'aurora', name: 'Amazon Aurora', short: 'Aurora', category: 'database', roles: ['database', 'rdb'], options: [{ id: 'multiAz', label: 'マルチAZ' }, { id: 'readReplica', label: 'リードレプリカ' }, { id: 'backup', label: '自動バックアップ' }] },
  { id: 'dynamodb', name: 'Amazon DynamoDB', short: 'DynamoDB', category: 'database', roles: ['database', 'nosql'], options: [{ id: 'pitr', label: 'ポイントインタイムリカバリ' }, { id: 'globalTables', label: 'グローバルテーブル' }] },
  { id: 'elasticache', name: 'Amazon ElastiCache', short: 'ElastiCache', category: 'database', roles: ['cache', 'in-memory-cache'], options: [{ id: 'multiAz', label: 'マルチAZ' }] },
  { id: 's3', name: 'Amazon S3', short: 'S3', category: 'storage', roles: ['object-storage', 'static-hosting'], options: [{ id: 'versioning', label: 'バージョニング' }, { id: 'lifecycle', label: 'ライフサイクルルール' }, { id: 'encryption', label: '暗号化' }] },
  { id: 'datasync', name: 'AWS DataSync', short: 'DataSync', category: 'storage', roles: ['data-transfer'], options: [] },
  { id: 'cognito', name: 'Amazon Cognito', short: 'Cognito', category: 'security', roles: ['auth'], options: [{ id: 'mfa', label: 'MFA' }] },
  { id: 'sqs', name: 'Amazon SQS', short: 'SQS', category: 'integration', roles: ['queue'], options: [{ id: 'dlq', label: 'デッドレターキュー' }] },
  { id: 'sns', name: 'Amazon SNS', short: 'SNS', category: 'integration', roles: ['pubsub'], options: [] },
  { id: 'eventbridge', name: 'Amazon EventBridge', short: 'EventBridge', category: 'integration', roles: ['event-bus'], options: [] },
  { id: 'kinesis', name: 'Amazon Kinesis Data Streams', short: 'Kinesis', category: 'integration', roles: ['stream'], options: [] },
  { id: 'firehose', name: 'Amazon Data Firehose', short: 'Firehose', category: 'integration', roles: ['stream-delivery'], options: [] },
  { id: 'glue', name: 'AWS Glue', short: 'Glue', category: 'integration', roles: ['etl'], options: [] },
  { id: 'athena', name: 'Amazon Athena', short: 'Athena', category: 'database', roles: ['query'], options: [] },
  { id: 'redshift', name: 'Amazon Redshift', short: 'Redshift', category: 'database', roles: ['data-warehouse'], options: [] },
  { id: 'cloudwatch', name: 'Amazon CloudWatch', short: 'CloudWatch', category: 'management', roles: ['monitoring'], options: [{ id: 'alarm', label: 'アラーム' }] },
  { id: 'region', name: 'リージョン', short: 'リージョン', category: 'network', roles: ['region'], options: [], frame: true },
  { id: 'vpc', name: 'VPC', short: 'VPC', category: 'network', roles: ['vpc'], options: [], frame: true },
  { id: 'public-subnet', name: 'パブリックサブネット', short: 'パブリックサブネット', category: 'network', roles: ['public-subnet'], options: [], frame: true },
  { id: 'private-subnet', name: 'プライベートサブネット', short: 'プライベートサブネット', category: 'network', roles: ['private-subnet'], options: [], frame: true },
];

/** Map なので "constructor" などプロトタイプ上のキーには反応しない */
const SERVICE_BY_ID = new Map(SERVICES.map((s) => [s.id, s]));

export function findService(id: unknown): ServiceDef | undefined {
  return typeof id === 'string' ? SERVICE_BY_ID.get(id) : undefined;
}

export function getService(id: string): ServiceDef {
  const s = findService(id);
  if (!s) throw new Error(`Unknown service: ${id}`);
  return s;
}

/** 枠（VPC、サブネットなど）か */
export const isFrame = (n: { serviceId: string }): boolean => findService(n.serviceId)?.frame === true;

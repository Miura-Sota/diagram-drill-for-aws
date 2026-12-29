import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { COUNT_KINDS, PROBLEMS, type CountKind } from '@dojo/shared';
import { COUNTS_PK, DAILY_LIMIT } from './counts';
import type { Send } from './db';
import { jstDay } from './reviewQuota';

/** 週1回、お題ごとの人数を持ち主にメールで知らせる。件名に日本語は使えない */
const SUBJECT = 'DiagramDrill weekly counts';
const DAY = 24 * 60 * 60 * 1000;

type Sums = Record<CountKind, { week: number; month: number }>;
const zero = (): Sums => ({ opened: { week: 0, month: 0 }, graded: { week: 0, month: 0 }, perfect: { week: 0, month: 0 } });

export interface ReportDeps {
  send: Send;
  publish: (subject: string, message: string) => Promise<unknown>;
  table: string;
  now?: () => Date;
}

export function createReport({ send, publish, table, now = () => new Date() }: ReportDeps) {
  return async () => {
    const { day: today } = jstDay(now());
    const ago = (n: number) => new Date(Date.parse(today) - n * DAY).toISOString().slice(0, 10);
    const weekAgo = ago(7);
    const sums = new Map(PROBLEMS.map((p) => [p.id, zero()]));
    const full = new Set<string>();
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const page = await send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
          // 今日の分は「<今日>#…」なので :to より後ろになり、入らない
          ExpressionAttributeValues: { ':pk': COUNTS_PK, ':from': ago(28), ':to': today },
          ExclusiveStartKey,
        }),
      );
      for (const item of page.Items ?? []) {
        const [day, id] = String(item.sk).split('#');
        const sum = sums.get(id);
        if (!sum) continue;
        for (const kind of COUNT_KINDS) {
          const n = Number(item[kind] ?? 0);
          sum[kind].month += n;
          if (day >= weekAgo) sum[kind].week += n;
          if (n >= DAILY_LIMIT) full.add(id);
        }
      }
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);

    const rows = PROBLEMS.map((p) => ({ ...p, sum: sums.get(p.id)! })).sort((a, b) => b.sum.opened.month - a.sum.opened.month);
    const cell = (label: string, { week, month }: { week: number; month: number }) => `${label} ${week}（${month}）`;
    await publish(
      SUBJECT,
      [
        `お題ごとの人数（${weekAgo} から ${ago(1)} までの7日間。かっこの中は28日間）`,
        '同じブラウザは、お題ごとに1回だけ数えています。',
        '',
        ...rows.map(({ id, title, sum }) => `${title}: ${[cell('開いた', sum.opened), cell('採点', sum.graded), cell('満点', sum.perfect)].join('、')}${full.has(id) ? ' ※1日の上限に達した日があります' : ''}`),
        '',
        '数え方と止め方は docs/GUIDE.md の「お題ごとの人数」にあります。',
      ].join('\n'),
    );
  };
}

export const handler = async () => {
  const { PublishCommand, SNSClient } = await import('@aws-sdk/client-sns');
  const sns = new SNSClient({});
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  await createReport({
    send: (cmd) => db.send(cmd as QueryCommand),
    publish: (Subject, Message) => sns.send(new PublishCommand({ TopicArn: process.env.TOPIC_ARN!, Subject, Message })),
    table: process.env.TABLE_NAME!,
  })();
};

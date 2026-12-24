import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { ReviewUsage } from '@dojo/shared';
import { dailyHash } from './db';

export type QuotaSend = (cmd: GetCommand | UpdateCommand) => Promise<{ Item?: Record<string, unknown>; Attributes?: Record<string, unknown> }>;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** 使い終わった日の記録は、TTL で2日後以降に消える */
const KEEP_MS = 2 * DAY;
/**
 * 頼める回数は、上限の何倍までか。失敗すると回数を戻すので、わざと失敗させ続ける（答えに指示を混ぜて形を崩すなど）と、
 * 1人で何度でも頼めて、全体の枠を使い切れてしまう。戻した分も含めて数え、ここで止める
 */
const TRIES_PER_LIMIT = 2;

/** 日本時間の日付と、次に回数が戻る時刻 */
export function jstDay(now: Date): { day: string; resetAt: string } {
  const jst = now.getTime() + 9 * HOUR;
  const start = Math.floor(jst / DAY) * DAY;
  return { day: new Date(start).toISOString().slice(0, 10), resetAt: new Date(start + DAY - 9 * HOUR).toISOString() };
}

const isConditionFailure = (e: unknown) => (e as { name?: unknown } | null)?.name === 'ConditionalCheckFailedException';
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0);

export interface Reviewer {
  userPk: string;
  email: string;
}

/**
 * 1日の回数を DynamoDB で数える。同時に押されても上限を超えないよう、条件付きの加算1回で「確認」と「消費」を済ませる。
 *   ユーザーごと pk=USER#<sub>      sk=REVIEW#<日付>（退会すると消える）
 *   メールごと   pk=REVIEW_EMAIL#<変換した値> sk=REVIEW#<日付>（退会しても残す。登録し直して回数を戻せないように）
 *   アプリ全体   pk=REVIEW_TOTAL    sk=REVIEW#<日付>
 * used は使った回数（失敗したら戻す）、tries は頼んだ回数（戻さない）
 */
export function createQuota(send: QuotaSend, table: string, limits: { user: number; total: number }) {
  const key = (pk: string, day: string) => ({ pk, sk: `REVIEW#${day}` });

  /** 1回分を使う。使ったあとの回数、上限に達していたら null */
  const take = async (pk: string, day: string, limit: number, now: Date): Promise<number | null> => {
    try {
      const r = await send(
        new UpdateCommand({
          TableName: table,
          Key: key(pk, day),
          UpdateExpression: 'SET #used = if_not_exists(#used, :zero) + :one, #tries = if_not_exists(#tries, :zero) + :one, #ttl = :ttl',
          ConditionExpression: 'attribute_not_exists(#used) OR (#used < :limit AND (attribute_not_exists(#tries) OR #tries < :maxTries))',
          ExpressionAttributeNames: { '#used': 'used', '#tries': 'tries', '#ttl': 'expiresAt' },
          ExpressionAttributeValues: { ':zero': 0, ':one': 1, ':limit': limit, ':maxTries': limit * TRIES_PER_LIMIT, ':ttl': Math.floor((now.getTime() + KEEP_MS) / 1000) },
          ReturnValues: 'UPDATED_NEW',
        }),
      );
      return count(r.Attributes?.used);
    } catch (e) {
      if (isConditionFailure(e)) return null;
      throw e;
    }
  };

  /** 1回分を戻す。失敗しても元の応答を返せるよう、例外は投げずに戻せたかどうかを返す */
  const giveBack = async (pk: string, day: string): Promise<boolean> => {
    try {
      await send(
        new UpdateCommand({
          TableName: table,
          Key: key(pk, day),
          UpdateExpression: 'SET #used = #used - :one',
          ConditionExpression: '#used > :zero',
          ExpressionAttributeNames: { '#used': 'used' },
          ExpressionAttributeValues: { ':zero': 0, ':one': 1 },
        }),
      );
      return true;
    } catch (e) {
      console.error('refund failed', e);
      return false;
    }
  };

  const TOTAL = 'REVIEW_TOTAL';
  /** 1人分の回数を数える所。どれか1つでも上限に達していれば断る */
  const placesOf = ({ userPk, email }: Reviewer, day: string) => [`REVIEW_EMAIL#${dailyHash(day, email.trim().toLowerCase())}`, userPk];

  return {
    async usage(who: Reviewer, now: Date): Promise<ReviewUsage> {
      const { day, resetAt } = jstDay(now);
      const used = await Promise.all(
        placesOf(who, day).map(async (pk) => {
          const { Item } = await send(new GetCommand({ TableName: table, Key: key(pk, day), ConsistentRead: true }));
          // 失敗が続いて頼める回数を使い切ったら、残りがあるようには見せない
          return count(Item?.tries) >= limits.user * TRIES_PER_LIMIT ? limits.user : Math.min(count(Item?.used), limits.user);
        }),
      );
      return { used: Math.max(...used), limit: limits.user, resetAt };
    },

    /**
     * 1回分を確保する。確保できたら、失敗時に戻すための refund も返す。
     * refund が戻すのは本人の回数だけ。失敗した呼び出しにも費用はかかりうるので、全体の回数は戻さない
     */
    async consume(
      who: Reviewer,
      now: Date,
    ): Promise<{ ok: true; usage: ReviewUsage; refund: () => Promise<boolean> } | { ok: false; code: 'daily_limit' | 'total_limit' }> {
      const { day, resetAt } = jstDay(now);
      const taken: string[] = [];
      const refund = async () => (await Promise.all(taken.map((pk) => giveBack(pk, day)))).every(Boolean);
      let used = 0;
      try {
        for (const pk of placesOf(who, day)) {
          const n = await take(pk, day, limits.user, now);
          if (n === null) {
            await refund();
            return { ok: false, code: 'daily_limit' };
          }
          taken.push(pk);
          used = Math.max(used, n);
        }
        if ((await take(TOTAL, day, limits.total, now)) === null) {
          await refund();
          return { ok: false, code: 'total_limit' };
        }
      } catch (e) {
        await refund();
        throw e;
      }
      return { ok: true, usage: { used, limit: limits.user, resetAt }, refund };
    },
  };
}

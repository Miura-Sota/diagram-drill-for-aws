import { createHash } from 'node:crypto';
import { TransactWriteCommand, type PutCommand, type QueryCommand } from '@aws-sdk/lib-dynamodb';

/** DynamoDB への呼び出し。テストで差し替えられるようにする */
export type Send = (cmd: PutCommand | QueryCommand | TransactWriteCommand) => Promise<{ Items?: Record<string, unknown>[]; LastEvaluatedKey?: Record<string, unknown> }>;

/** 自分で作ったお題と、描きかけの図のキー */
export const customKey = (userPk: string, id: string) => ({ pk: userPk, sk: `CUSTOM#${id}` });
export const draftKey = (userPk: string, id: string) => ({ pk: userPk, sk: `DRAFT#${id}` });

/** 退会の目印のキー。退会を始めた人にだけある（leave.ts） */
export const leftKey = (userPk: string) => ({ pk: userPk.replace(/^USER#/, 'LEFT#'), sk: 'LEFT' });

/**
 * 退会を始めた人の保存を断る条件。利用者のデータを新しく作るまとめ書きに、必ず入れる。
 * 無いと、退会したあともほかの端末に残っているログイン（最長1時間）で保存でき、だれにも消せないデータが残る
 */
export const notLeft = (table: string, userPk: string) => ({
  ConditionCheck: { TableName: table, Key: leftKey(userPk), ConditionExpression: 'attribute_not_exists(pk)' },
});

/** 回数を数えるためだけに使う値（メールアドレスなど）を、そのままでは読めない形にする。日付と混ぜるので、別の日の値とは結び付かない */
export const dailyHash = (day: string, value: string) => createHash('sha256').update(`${day}\n${value}`).digest('hex');

/** まとめ書きが取り消された理由（書いた順）。それ以外のエラーは空 */
export function cancelCodes(e: unknown): (string | undefined)[] {
  const err = e as { name?: unknown; CancellationReasons?: { Code?: string }[] };
  if (err?.name !== 'TransactionCanceledException' || !Array.isArray(err.CancellationReasons)) return [];
  return err.CancellationReasons.map((r) => r?.Code);
}

export const conditionFailed = (e: unknown) => (e as { name?: unknown })?.name === 'ConditionalCheckFailedException';

const MAX_ATTEMPTS = 4;

/** まとめて書く。ほかの保存とぶつかったら少し待ってやり直す。条件に合わなければ、合わなかったものを items の順に返す */
export async function transact(send: Send, items: NonNullable<TransactWriteCommand['input']['TransactItems']>): Promise<boolean[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      await send(new TransactWriteCommand({ TransactItems: items }));
      return [];
    } catch (e) {
      const codes = cancelCodes(e);
      const failed = codes.map((c) => c === 'ConditionalCheckFailed');
      if (failed.includes(true)) return failed;
      if (!codes.includes('TransactionConflict') || attempt >= MAX_ATTEMPTS) throw e;
      await new Promise((r) => setTimeout(r, 50 * attempt + Math.random() * 50));
    }
  }
}

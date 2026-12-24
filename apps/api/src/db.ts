import type { PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';

/** DynamoDB への呼び出し。テストで差し替えられるようにする */
export type Send = (cmd: PutCommand | QueryCommand | TransactWriteCommand) => Promise<{ Items?: Record<string, unknown>[]; LastEvaluatedKey?: Record<string, unknown> }>;

/** まとめ書きが取り消された理由（書いた順）。それ以外のエラーは空 */
export function cancelCodes(e: unknown): (string | undefined)[] {
  const err = e as { name?: unknown; CancellationReasons?: { Code?: string }[] };
  if (err?.name !== 'TransactionCanceledException' || !Array.isArray(err.CancellationReasons)) return [];
  return err.CancellationReasons.map((r) => r?.Code);
}

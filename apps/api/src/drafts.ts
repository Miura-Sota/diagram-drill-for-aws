import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ACCOUNT_LEAVING, DRAFT_CONFLICT, DRAFT_MAX_BYTES, draftBytes, findProblem, isCustomId, isDraftRev, NO_PROBLEM, parseDraftVersion } from '@dojo/shared';
import { conditionFailed, customKey, draftKey, notLeft, transact, type Send } from './db';
import { json, readBody } from './http';

/**
 * 描きかけの図。お題1つに1件で、上書きする。本人の分だけを読み書きする（userPk はログイン情報から決める）
 * GET /drafts/{id} … { draft: 図 | null }
 * PUT /drafts/{id} … { base: もとにした版 | null, rev, past, diagram, graded }。base が今の版と違えば 409（図は返さない）
 * テーブル: pk=USER#<sub>、sk=DRAFT#<お題のid>
 */
export function createDrafts(send: Send, table: string, now: () => Date) {
  const save = async (userPk: string, id: string, input: Record<string, unknown>): Promise<APIGatewayProxyResultV2> => {
    const draft = parseDraftVersion(input);
    const { base } = input;
    if (!draft || (base !== null && !isDraftRev(base))) return json(400, { message: 'invalid draft' });
    if (draftBytes(draft.diagram) > DRAFT_MAX_BYTES) return json(413, { message: 'diagram too large' });
    const put = { TableName: table, Item: { ...draftKey(userPk, id), ...draft, savedAt: now().toISOString() } };
    const conflict = json(409, { message: 'saved from another device', code: DRAFT_CONFLICT });

    if (base !== null) {
      // 今ある図の上書きだけ。退会で消えたあとは条件に合わないので、notLeft は要らない
      try {
        await send(new PutCommand({ ...put, ConditionExpression: '#rev = :base', ExpressionAttributeNames: { '#rev': 'rev' }, ExpressionAttributeValues: { ':base': base } }));
        return json(200, {});
      } catch (e) {
        if (conditionFailed(e)) return conflict;
        throw e;
      }
    }
    const [exists, left, noProblem] = await transact(send, [
      { Put: { ...put, ConditionExpression: 'attribute_not_exists(pk)' } },
      notLeft(table, userPk),
      // 無いお題の図を作らせない。件数がお題の数で止まる
      ...(isCustomId(id) ? [{ ConditionCheck: { TableName: table, Key: customKey(userPk, id), ConditionExpression: 'attribute_exists(pk)' } }] : []),
    ]);
    if (left) return json(409, { message: 'account is being deleted', code: ACCOUNT_LEAVING });
    if (noProblem) return json(404, { message: 'no such problem', code: NO_PROBLEM });
    return exists ? conflict : json(201, {});
  };

  return async (event: APIGatewayProxyEventV2WithJWTAuthorizer, userPk: string): Promise<APIGatewayProxyResultV2> => {
    const id = event.pathParameters?.id;
    if (!id || !(findProblem(id) || isCustomId(id))) return json(400, { message: 'unknown problem' });
    switch (event.routeKey) {
      case 'GET /drafts/{id}': {
        const { pk, sk } = draftKey(userPk, id);
        // ほかの端末で保存した直後にも正しく出るよう、強い整合性で読む
        const res = await send(new QueryCommand({ TableName: table, KeyConditionExpression: 'pk = :pk AND sk = :sk', ExpressionAttributeValues: { ':pk': pk, ':sk': sk }, ConsistentRead: true }));
        const [item] = res.Items ?? [];
        return json(200, { draft: item ? { diagram: item.diagram, graded: item.graded, rev: item.rev, past: item.past, savedAt: item.savedAt } : null });
      }
      case 'PUT /drafts/{id}': {
        const req = readBody(event);
        return 'error' in req ? req.error : save(userPk, id, req.body);
      }
      default:
        return json(405, { message: 'method not allowed' });
    }
  };
}

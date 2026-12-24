import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandOutput } from '@aws-sdk/client-bedrock-runtime';
import type { ReviewProvider } from './reviewProvider';

export type ConverseSend = (cmd: ConverseCommand, options: { abortSignal: AbortSignal }) => Promise<ConverseCommandOutput>;

/** 出力の上限（モデルが考える分も含む）。1回の費用の天井になる */
export const MAX_OUTPUT_TOKENS = 4000;

/** 前後に説明やコードブロックの記号が付いても、JSONの部分だけを読む */
function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON in the model output');
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    // 元のエラー文にはAIの出力の一部が入る。利用者の答えが混ざりうるので、ログに残さない
    throw new Error('broken JSON in the model output');
  }
}

/**
 * Amazon Bedrock（Converse API）を使う提供元。
 * 構造化出力は使わない。初回はスキーマの準備に最大90秒ほどかかり、API Gateway の30秒に収まらないため。
 * 形は指示文で指定し、受け取ったあと parseReview で確かめる
 */
export function createBedrockProvider(send: ConverseSend, modelId: string): ReviewProvider {
  return {
    async review(prompt, signal) {
      const res = await send(
        new ConverseCommand({
          modelId,
          system: [{ text: prompt.system }],
          messages: [{ role: 'user', content: [{ text: prompt.user }] }],
          inferenceConfig: { maxTokens: MAX_OUTPUT_TOKENS },
        }),
        { abortSignal: signal },
      );
      // 実際の費用を見て回数を調整できるよう、使用量を残す（図・答え・利用者の情報は残さない）
      console.log(
        JSON.stringify({ event: 'ai_review', kind: prompt.kind, modelId, stopReason: res.stopReason, inputTokens: res.usage?.inputTokens, outputTokens: res.usage?.outputTokens }),
      );
      // 途中で切れた（max_tokens）、断られたなどの出力は使わない
      if (res.stopReason !== 'end_turn') throw new Error(`unexpected stopReason: ${res.stopReason}`);
      // 考えた過程（reasoningContent）は除き、本文だけをつなぐ
      return extractJson((res.output?.message?.content ?? []).map((c) => c.text ?? '').join(''));
    },
  };
}

export function connectBedrock(modelId: string | undefined): ReviewProvider {
  if (!modelId) throw new Error('AI_REVIEW_MODEL_ID is required');
  const client = new BedrockRuntimeClient({ maxAttempts: 2 });
  return createBedrockProvider((cmd, options) => client.send(cmd, options), modelId);
}

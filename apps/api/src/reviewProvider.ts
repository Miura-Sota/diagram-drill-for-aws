import { connectBedrock } from './bedrockProvider';
import type { ReviewPrompt } from './reviewPrompt';

/** AIの提供元。差し替えられるよう、講評のJSON（未検証）を返すことだけを約束する。signal が止まったら呼び出しも必ず止めること */
export interface ReviewProvider {
  review(prompt: ReviewPrompt, signal: AbortSignal): Promise<unknown>;
}

/** AIを呼ばず、決まった見本を返す。費用なしで画面と回数制限を確かめるためのもの */
export const mockProvider: ReviewProvider = {
  async review({ kind }) {
    if (kind === 'reason') {
      return {
        summary: '【見本】これは動作確認用の固定の文章で、AIによる講評ではありません。',
        good: ['【見本】良い点がここに並びます。'],
        missing: ['【見本】足りない点がここに並びます。'],
        tip: '【見本】話すときの直し方がここに入ります。',
        example: '【見本】直した言い方の例がここに入ります。',
      };
    }
    return {
      summary: '【見本】これは動作確認用の固定の文章で、AIによる講評ではありません。',
      good: ['【見本】良い点がここに並びます。'],
      improve: [{ point: '【見本】直すとよい点がここに並びます。', reason: 'その理由がここに入ります。' }],
    };
  },
};

/** 環境変数 AI_REVIEW_PROVIDER の値から提供元を作る。提供元を足すときはここに1行加える */
export function createProvider(name: string | undefined, modelId?: string): ReviewProvider {
  if (name === 'bedrock') return connectBedrock(modelId);
  if (name === 'mock') return mockProvider;
  throw new Error(`unknown AI_REVIEW_PROVIDER: ${name}`);
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConverseCommandOutput } from '@aws-sdk/client-bedrock-runtime';
import { MAX_OUTPUT_TOKENS, createBedrockProvider } from './bedrockProvider';

const PROMPT = { kind: 'diagram' as const, system: '指示', user: '図' };
const REVIEW = { summary: '全体', good: ['良い'], improve: [] };
const signal = new AbortController().signal;
const output = (content: unknown[], stopReason = 'end_turn') =>
  ({ stopReason, output: { message: { role: 'assistant', content } }, usage: { inputTokens: 10, outputTokens: 20 } }) as unknown as ConverseCommandOutput;
const run = (res: ConverseCommandOutput) => createBedrockProvider(async () => res, 'model-x').review(PROMPT, signal);

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => void (log = vi.spyOn(console, 'log').mockImplementation(() => {})));
afterEach(() => vi.restoreAllMocks());

describe('createBedrockProvider', () => {
  it('指示文・図・出力の上限と、打ち切りの signal を渡す', async () => {
    const send = vi.fn(async (..._args: unknown[]) => output([{ text: JSON.stringify(REVIEW) }]));
    expect(await createBedrockProvider(send as never, 'model-x').review(PROMPT, signal)).toEqual(REVIEW);
    const [cmd, options] = send.mock.calls[0] as [{ input: unknown }, unknown];
    expect(cmd.input).toEqual({
      modelId: 'model-x',
      system: [{ text: '指示' }],
      messages: [{ role: 'user', content: [{ text: '図' }] }],
      inferenceConfig: { maxTokens: MAX_OUTPUT_TOKENS },
    });
    expect(options).toEqual({ abortSignal: signal });
  });

  it('考えた過程を除き、コードブロックや前置きが付いてもJSONを読む', async () => {
    const res = output([
      { reasoningContent: { reasoningText: { text: '{"summary":"考え中"}' } } },
      { text: '講評です。\n```json\n' + JSON.stringify(REVIEW) + '\n```' },
    ]);
    expect(await run(res)).toEqual(REVIEW);
  });

  it.each(['max_tokens', 'refusal', undefined])('stopReason が %s なら使わない', async (stop) => {
    const res = { ...output([{ text: JSON.stringify(REVIEW) }]), stopReason: stop } as ConverseCommandOutput;
    await expect(run(res)).rejects.toThrow('stopReason');
  });

  it.each([[[]], [[{ text: '講評できません' }]], [[{ text: '{"summary": ' }]], [[{ text: '} {' }]]])('JSONが無い・壊れている出力は失敗にする: %j', async (content) => {
    await expect(run(output(content))).rejects.toThrow();
  });

  it('壊れたJSONのエラー文に、AIの出力（利用者の答えが混ざりうる）を入れない', async () => {
    const e = await run(output([{ text: '{"summary": 秘密の答え}' }])).catch((e: unknown) => e as Error);
    expect(String(e)).toContain('broken JSON');
    expect(String(e)).not.toContain('秘密');
  });

  it('ログに残すのは使用量だけで、指示文や講評は残さない', async () => {
    await run(output([{ text: JSON.stringify(REVIEW) }]));
    expect(log.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      JSON.stringify({ event: 'ai_review', kind: 'diagram', modelId: 'model-x', stopReason: 'end_turn', inputTokens: 10, outputTokens: 20 }),
    ]);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandler } from './stopApi';

afterEach(() => vi.restoreAllMocks());

describe('API の自動停止', () => {
  it('渡された API の入口を無効にし、記録を残す', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const disable = vi.fn(async () => ({ DisableExecuteApiEndpoint: true }));
    await createHandler(disable, 'api1')();
    expect(disable.mock.calls).toEqual([['api1']]);
    expect(log).toHaveBeenCalledWith('{"event":"api_stopped"}');
  });

  it('止められなかったら失敗にする（Lambda がやり直し、だめならメールが届くように）', async () => {
    await expect(createHandler(async () => Promise.reject(new Error('denied')), 'api1')()).rejects.toThrow('denied');
    await expect(createHandler(async () => ({ DisableExecuteApiEndpoint: false }), 'api1')()).rejects.toThrow();
  });
});

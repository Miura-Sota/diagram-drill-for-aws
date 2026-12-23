import { describe, expect, it } from 'vitest';
import { parseSettings } from './settings';
import example from '../deploy.example.json';

describe('parseSettings', () => {
  it('何も書かなければ、費用のかからない設定になる', () => {
    expect(parseSettings({})).toEqual({ monthlyBudgetUsd: 10, aiReview: 'none', cloudFrontPlan: 'free' });
  });

  it('見本のファイルをコピーしただけでも読める', () => {
    expect(parseSettings(example)).toEqual(parseSettings({}));
  });

  it('打ち間違いは既定値にせず、止める', () => {
    expect(() => parseSettings({ aiReview: 'bedrok' })).toThrow('aiReview');
    expect(() => parseSettings({ cloudFrontPlan: 'pro' })).toThrow('cloudFrontPlan');
    expect(() => parseSettings({ alertMail: 'a@example.com' })).toThrow('alertMail');
    expect(() => parseSettings({ alertEmail: 'example.com' })).toThrow('alertEmail');
    expect(() => parseSettings({ monthlyBudgetUsd: 0 })).toThrow('monthlyBudgetUsd');
    expect(() => parseSettings({ monthlyBudgetUsd: '10' })).toThrow('monthlyBudgetUsd');
    expect(() => parseSettings([])).toThrow();
  });

  it('本物のAIは、請求の警告メールの宛先がないと使えない', () => {
    expect(() => parseSettings({ aiReview: 'bedrock' })).toThrow('alertEmail');
    expect(() => parseSettings({ aiReview: 'bedrock', alertEmail: '' })).toThrow('alertEmail');
    expect(parseSettings({ aiReview: 'bedrock', alertEmail: 'a@example.com' }).aiReview).toBe('bedrock');
    expect(parseSettings({ aiReview: 'mock' }).aiReview).toBe('mock');
  });
});

import { describe, expect, it } from 'vitest';
import { combineSettings, parseSettings } from './settings';
import example from '../deploy.example.json';
import shared from '../deploy.json';

describe('parseSettings', () => {
  it('何も書かなければ、費用のかからない設定になる', () => {
    expect(parseSettings({})).toEqual({ monthlyBudgetUsd: 3, aiReview: 'none', cloudFrontPlan: 'free', signUp: 'closed' });
  });

  it('見本のファイルをコピーしただけでも読める', () => {
    expect(parseSettings(combineSettings(shared, example))).toEqual(parseSettings(shared));
  });

  it('打ち間違いは既定値にせず、止める', () => {
    expect(() => parseSettings({ aiReview: 'bedrok' })).toThrow('aiReview');
    expect(() => parseSettings({ cloudFrontPlan: 'pro' })).toThrow('cloudFrontPlan');
    expect(() => parseSettings({ signUp: 'opne' })).toThrow('signUp');
    expect(() => parseSettings({ alertMail: 'a@example.com' })).toThrow('alertMail');
    expect(() => parseSettings({ alertEmail: 'example.com' })).toThrow('alertEmail');
    expect(() => parseSettings({ monthlyBudgetUsd: 0 })).toThrow('monthlyBudgetUsd');
    expect(() => parseSettings({ monthlyBudgetUsd: '10' })).toThrow('monthlyBudgetUsd');
    expect(() => parseSettings({ siteUrl: 'http://example.com' })).toThrow('siteUrl');
    expect(() => parseSettings({ siteUrl: 'https://example.com/' })).toThrow('siteUrl');
    expect(() => parseSettings([])).toThrow();
  });

  it('本物のAIは、請求の警告メールの宛先がないと使えない', () => {
    expect(() => parseSettings({ aiReview: 'bedrock' })).toThrow('alertEmail');
    expect(() => parseSettings({ aiReview: 'bedrock', alertEmail: '' })).toThrow('alertEmail');
    expect(parseSettings({ aiReview: 'bedrock', alertEmail: 'a@example.com' }).aiReview).toBe('bedrock');
    expect(parseSettings({ aiReview: 'mock' }).aiReview).toBe('mock');
  });
});

describe('combineSettings', () => {
  const email = 'a@example.com';

  it('メールアドレスだけを手元のファイルから足す', () => {
    expect(combineSettings(shared, { alertEmail: email })).toEqual({ ...shared, alertEmail: email });
  });

  it('前の形のファイル（全項目入り）は、同じ値なら使え、違う値なら止める', () => {
    expect(combineSettings(shared, { ...shared, alertEmail: email })).toEqual({ ...shared, alertEmail: email });
    expect(() => combineSettings(shared, { ...shared, monthlyBudgetUsd: 999 })).toThrow('monthlyBudgetUsd');
  });

  it('共通の設定に抜けやメールアドレスがあれば止める', () => {
    expect(() => combineSettings({ ...shared, aiReview: undefined }, {})).toThrow('aiReview');
    expect(() => combineSettings({ ...shared, alertEmail: email }, {})).toThrow('alertEmail');
  });

  it('自動公開では GitHub の宛先を使い、空なら止める', () => {
    expect(combineSettings(shared, {}, `${email}\n`)).toEqual({ ...shared, alertEmail: email });
    expect(() => combineSettings(shared, {}, '')).toThrow('ALERT_EMAIL');
  });

  it('{ } の形でなければ止める', () => {
    expect(() => combineSettings(shared, null)).toThrow('{ }');
    expect(() => combineSettings(shared, [])).toThrow('{ }');
  });

  it('手元の打ち間違いは、まとめたあとの確認で止まる', () => {
    expect(() => parseSettings(combineSettings(shared, { alertMail: email }))).toThrow('alertMail');
  });
});

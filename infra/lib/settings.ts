/** AIレビューの提供元。none なら API も画面のボタンも作らない。mock はAIを呼ばず見本を返す（費用なし）。bedrock は本物のAI（従量課金） */
export const AI_REVIEW_PROVIDERS = ['none', 'mock', 'bedrock'] as const;
export type AiReviewProvider = (typeof AI_REVIEW_PROVIDERS)[number];

/**
 * 画面の配信（CloudFront）の料金。
 * - free: 定額プランの Free（月0ドル）。アクセスが急増しても攻撃を受けても超過料金が出ない
 * - payg: 従量課金。AWS の無料利用枠（Free Tier）のアカウントは定額プランに入れないので、そのときだけ使う
 */
export const CLOUDFRONT_PLANS = ['free', 'payg'] as const;
export type CloudFrontPlan = (typeof CLOUDFRONT_PLANS)[number];

export interface DeploySettings {
  /** 請求の警告メールの宛先。無ければ予算アラートを作らない */
  alertEmail?: string;
  /** 予算アラートの基準（AWSアカウント全体の月額、米ドル） */
  monthlyBudgetUsd: number;
  aiReview: AiReviewProvider;
  cloudFrontPlan: CloudFrontPlan;
}

const KEYS = ['alertEmail', 'monthlyBudgetUsd', 'aiReview', 'cloudFrontPlan'];

function oneOf<T extends string>(name: string, allowed: readonly T[], v: unknown, fallback: T): T {
  if (v === undefined) return fallback;
  const found = allowed.find((a) => a === v);
  if (!found) throw new Error(`${name} は ${allowed.join(' / ')} のどれかを指定してください: ${String(v)}`);
  return found;
}

/** deploy.local.json の中身を確かめる。打ち間違いを既定値扱いにして黙って進めない */
export function parseSettings(input: unknown): DeploySettings {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('デプロイの設定は { } の形で書いてください');
  const raw = input as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((k) => !KEYS.includes(k));
  if (unknown.length > 0) throw new Error(`デプロイの設定に知らない項目があります: ${unknown.join(', ')}`);

  const { alertEmail, monthlyBudgetUsd = 10 } = raw;
  // 空文字は「未設定」（見本のファイルをそのままコピーした状態）
  const hasEmail = alertEmail !== undefined && alertEmail !== '';
  if (hasEmail && (typeof alertEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail))) {
    throw new Error('alertEmail はメールアドレスを指定してください');
  }
  if (typeof monthlyBudgetUsd !== 'number' || !Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd <= 0) {
    throw new Error('monthlyBudgetUsd は0より大きい数を指定してください');
  }
  const aiReview = oneOf('aiReview', AI_REVIEW_PROVIDERS, raw.aiReview, 'none');
  // お金のかかるAIを、請求の警告なしで公開しない
  if (aiReview === 'bedrock' && !hasEmail) throw new Error('aiReview=bedrock にするときは、alertEmail（請求の警告メールの宛先）も設定してください');
  return {
    ...(hasEmail ? { alertEmail: alertEmail as string } : {}),
    monthlyBudgetUsd,
    aiReview,
    cloudFrontPlan: oneOf('cloudFrontPlan', CLOUDFRONT_PLANS, raw.cloudFrontPlan, 'free'),
  };
}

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

/**
 * 新規登録を受け付けるか。
 * - closed: 受け付けない。利用者を作れるのは、AWS の画面から作る持ち主だけになる。登録済みの人はそのまま使える
 * - open: だれでも登録できる（1日の数と回数に上限がある。docs/GUIDE.md の「新規登録を開ける・閉じる」）
 */
export const SIGN_UP = ['closed', 'open'] as const;
export type SignUp = (typeof SIGN_UP)[number];

export interface DeploySettings {
  /** 公開先のURL（最後の「/」なし）。画面のビルドで、共有したときの見え方と検索エンジン向けのファイルに書く（apps/web/vite.config.ts） */
  siteUrl?: string;
  /** 請求の警告と、失敗を知らせるメールの宛先。無ければどちらも作らない */
  alertEmail?: string;
  /** 予算アラートの基準（AWSアカウント全体の月額、米ドル） */
  monthlyBudgetUsd: number;
  aiReview: AiReviewProvider;
  cloudFrontPlan: CloudFrontPlan;
  signUp: SignUp;
}

const KEYS = ['siteUrl', 'alertEmail', 'monthlyBudgetUsd', 'aiReview', 'cloudFrontPlan', 'signUp'];

function oneOf<T extends string>(name: string, allowed: readonly T[], v: unknown, fallback: T): T {
  if (v === undefined) return fallback;
  const found = allowed.find((a) => a === v);
  if (!found) throw new Error(`${name} は ${allowed.join(' / ')} のどれかを指定してください: ${String(v)}`);
  return found;
}

/**
 * 公開の設定を1つにまとめる。
 * - shared: `infra/deploy.json`。PC からの公開と自動公開で同じ値を使うため、Git に入れる
 * - local: `infra/deploy.local.json`。Git に入れないメールアドレスだけを書く。ほかの項目が残っていても、同じ値なら受け付ける
 * - ciAlertEmail: 自動公開のときの宛先（GitHub のシークレット）。未設定だと空文字で届くので、その場合は止める
 */
export function combineSettings(shared: unknown, local: unknown, ciAlertEmail?: string): Record<string, unknown> {
  const base = asRecord(shared);
  const own = asRecord(local);
  const missing = KEYS.filter((k) => k !== 'alertEmail' && base[k] === undefined);
  if (missing.length > 0) throw new Error(`infra/deploy.json に項目が足りません: ${missing.join(', ')}`);
  if (base.alertEmail !== undefined) throw new Error('alertEmail は infra/deploy.json に書かないでください（Git に入るため）');

  if (ciAlertEmail !== undefined) {
    if (ciAlertEmail.trim() === '') throw new Error('GitHub のシークレット ALERT_EMAIL が空です。このまま公開すると予算アラートが消えるので止めました');
    return { ...base, alertEmail: ciAlertEmail.trim() };
  }
  const different = Object.entries(own).filter(([k, v]) => k !== 'alertEmail' && Object.hasOwn(base, k) && base[k] !== v);
  if (different.length > 0) {
    const names = different.map(([k]) => k).join(', ');
    throw new Error(`infra/deploy.local.json と infra/deploy.json で値が違います: ${names}。deploy.json のほうを直し、deploy.local.json は alertEmail だけにしてください`);
  }
  return { ...base, ...own };
}

function asRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('デプロイの設定は { } の形で書いてください');
  return input as Record<string, unknown>;
}

/** まとめた設定の中身を確かめる。打ち間違いを既定値扱いにして黙って進めない */
export function parseSettings(input: unknown): DeploySettings {
  const raw = asRecord(input);
  const unknown = Object.keys(raw).filter((k) => !KEYS.includes(k));
  if (unknown.length > 0) throw new Error(`デプロイの設定に知らない項目があります: ${unknown.join(', ')}`);

  const { alertEmail, monthlyBudgetUsd = 3 } = raw;
  // 空文字は「未設定」（見本のファイルをそのままコピーした状態）
  const hasEmail = alertEmail !== undefined && alertEmail !== '';
  if (hasEmail && (typeof alertEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail))) {
    throw new Error('alertEmail はメールアドレスを指定してください');
  }
  if (typeof monthlyBudgetUsd !== 'number' || !Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd <= 0) {
    throw new Error('monthlyBudgetUsd は0より大きい数を指定してください');
  }
  const { siteUrl } = raw;
  if (siteUrl !== undefined && (typeof siteUrl !== 'string' || !/^https:\/\/[a-z0-9.-]+$/.test(siteUrl))) {
    throw new Error('siteUrl は https:// から始め、最後に / を付けずに指定してください');
  }
  const aiReview = oneOf('aiReview', AI_REVIEW_PROVIDERS, raw.aiReview, 'none');
  // お金のかかるAIを、請求の警告なしで公開しない
  if (aiReview === 'bedrock' && !hasEmail) throw new Error('aiReview=bedrock にするときは、alertEmail（請求の警告メールの宛先）も設定してください');
  return {
    ...(siteUrl === undefined ? {} : { siteUrl }),
    ...(hasEmail ? { alertEmail: alertEmail as string } : {}),
    monthlyBudgetUsd,
    aiReview,
    cloudFrontPlan: oneOf('cloudFrontPlan', CLOUDFRONT_PLANS, raw.cloudFrontPlan, 'free'),
    signUp: oneOf('signUp', SIGN_UP, raw.signUp, 'closed'),
  };
}

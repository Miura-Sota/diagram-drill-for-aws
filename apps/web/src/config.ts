/** バックエンドの接続先。無ければローカルだけで動く（採点はブラウザ内、保存は localStorage） */
export interface AppConfig {
  apiUrl: string;
  userPoolId: string;
  userPoolClientId: string;
  /** AIレビューのAPIがあるか。無ければ画面にも出さない */
  aiReview: boolean;
  /** 新規登録を受け付けているか。閉じているときは、登録の入口を出さない。書いていなければ受け付けている扱い（閉じていれば API が断る） */
  signUp: boolean;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256;

export function parseConfig(input: unknown): AppConfig | null {
  if (typeof input !== 'object' || input === null) return null;
  const { apiUrl, userPoolId, userPoolClientId, aiReview, signUp } = input as Record<string, unknown>;
  if (!isStr(apiUrl) || !isStr(userPoolId) || !isStr(userPoolClientId)) return null;
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  if (!/^[a-z]{2}-[a-z]+-\d_[0-9A-Za-z]+$/.test(userPoolId)) return null;
  if (!/^[0-9a-z]+$/.test(userPoolClientId)) return null;
  return { apiUrl: apiUrl.replace(/\/+$/, ''), userPoolId, userPoolClientId, aiReview: aiReview === true, signUp: signUp !== false };
}

/**
 * 1. デプロイ時に CDK が置く /config.json
 * 2. 開発時の環境変数（apps/web/.env.local に VITE_API_URL など）
 */
export async function loadConfig(): Promise<AppConfig | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' });
    if (res.ok && res.headers.get('content-type')?.includes('json')) {
      const cfg = parseConfig(await res.json());
      if (cfg) return cfg;
    }
  } catch {
    /* 無ければ環境変数へ */
  }
  return parseConfig({
    apiUrl: import.meta.env.VITE_API_URL,
    userPoolId: import.meta.env.VITE_USER_POOL_ID,
    userPoolClientId: import.meta.env.VITE_USER_POOL_CLIENT_ID,
    aiReview: import.meta.env.VITE_AI_REVIEW === 'true',
    signUp: import.meta.env.VITE_SIGN_UP !== 'false',
  });
}

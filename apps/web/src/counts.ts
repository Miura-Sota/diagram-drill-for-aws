import { isCountKind, type CountKind } from '@dojo/shared';
import { countedKey, read, write } from './storage';

const parse = (v: unknown) => (Array.isArray(v) ? v.filter(isCountKind) : null);

/** 自動テスト・見回り・検索サイトなどの、人ではない閲覧 */
const isRobot = () => navigator.webdriver || /bot|crawl|spider|headless/i.test(navigator.userAgent);

/**
 * お題ごとの人数に、このブラウザを1回だけ足す。送るのはお題の id と種類だけ。
 * 画面を待たせないよう、結果は返さず、失敗しても何も出さない。
 * 先に印を付けてから送る。印を残せないブラウザは、何度も数えてしまうので送らない
 */
export function countOnce(apiUrl: string, problemId: string, kinds: CountKind[], fetchImpl: typeof fetch = fetch): void {
  if (isRobot()) return;
  const key = countedKey(problemId);
  const marked = () => read(key, parse) ?? [];
  const done = marked();
  const fresh = kinds.filter((k) => !done.includes(k));
  if (fresh.length === 0 || !write(key, [...done, ...fresh])) return;
  // Content-Type を付けない（text/plain になる）のは、ブラウザが先に送る確かめの通信（preflight）を省くため
  fetchImpl(`${apiUrl}/counts`, { method: 'POST', body: JSON.stringify({ problemId, kinds: fresh }), keepalive: true, credentials: 'omit' })
    .then((res) => {
      // 混んでいて数えられなかったことが確かなときだけ、次に開いたときに送り直す
      if (res.status === 429) write(key, marked().filter((k) => !fresh.includes(k)));
    })
    .catch(() => {});
}

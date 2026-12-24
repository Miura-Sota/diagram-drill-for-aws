import { CUSTOM_MAX, isCustomId, parseCustomProblem, type CustomProblem } from '@dojo/shared';
import type { Api } from './api';
import { read, removeDiagrams, write } from './storage';

/** 自分で作ったお題のうち、このブラウザの中だけにあるもの。ログインすると、アカウントへ移して消す */
const KEY = 'dojo:custom-problems';

/** 壊れたお題だけを捨てて、残りを新しい順に返す */
export function loadCustomProblems(): CustomProblem[] {
  const all = read(KEY, (v) => (Array.isArray(v) ? v : null)) ?? [];
  const byId = new Map<string, CustomProblem>();
  for (const p of all.map(parseCustomProblem)) if (p && !byId.has(p.id)) byId.set(p.id, p);
  return [...byId.values()];
}

/** 保存の結果。limit は、保存できる数を超えた。leaving は、退会の途中 */
export type SaveResult = 'ok' | 'limit' | 'leaving' | 'failed';

/** 同じ id があれば置き換え、なければ先頭に足す */
export const upsert = (all: CustomProblem[], p: CustomProblem): CustomProblem[] =>
  all.some((q) => q.id === p.id) ? all.map((q) => (q.id === p.id ? p : q)) : [p, ...all];

export function saveCustomProblem(p: CustomProblem): SaveResult {
  const next = upsert(loadCustomProblems(), p);
  if (next.length > CUSTOM_MAX) return 'limit';
  return write(KEY, next) ? 'ok' : 'failed';
}

export function deleteCustomProblem(id: string): boolean {
  if (!write(KEY, loadCustomProblems().filter((p) => p.id !== id))) return false;
  removeDiagrams(id);
  return true;
}

/** 先頭は作った時刻なので、id の順が作った順になる */
export const newCustomId = () => `my-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// どちらも parseCustomProblem を通した形なので、項目の順もそろっている
const same = (a: CustomProblem, b: CustomProblem) => JSON.stringify(a) === JSON.stringify(b);

/** アカウントのお題に、まだ移せていないこのブラウザのお題を足した一覧（新しい順）。両方にあるものはアカウントのほうを出す */
export function mergeProblems(account: CustomProblem[], local: CustomProblem[]): CustomProblem[] {
  const left = local.filter((p) => !account.some((q) => q.id === p.id));
  return left.length === 0 ? account : [...account, ...left].sort((a, b) => (a.id < b.id ? 1 : -1));
}

/**
 * このブラウザのお題を1つ、アカウントへ移す。保存できたのを確かめてからブラウザの分を消す（描いた図は残す）。
 * 前に送ったのに返事が届かなかったお題は、同じ id がアカウントにある。中身も同じなら二重に作らず、
 * 違えば（その後どちらかで直した）どちらも失わないよう、別のお題として足す
 */
export async function moveToAccount(api: Pick<Api, 'saveCustomProblem'>, p: CustomProblem, account: CustomProblem[]): Promise<CustomProblem> {
  let target = p;
  let there = account.find((q) => q.id === target.id);
  while (there && !same(there, target)) {
    // 途中で止まってやり直しても同じ id になるように、乱数は使わない
    const copy = `${target.id}c`;
    // 長くしすぎるとサーバーに断られる。アプリが作る id では届かない長さなので、そのときだけ作り直す
    target = { ...target, id: isCustomId(copy) ? copy : newCustomId() };
    const { id } = target;
    there = account.find((q) => q.id === id);
  }
  if (!there) await api.saveCustomProblem(target);
  // 送っている間に別のタブで直されていたら、残しておいて次に移す
  write(KEY, loadCustomProblems().filter((q) => !same(q, p)));
  return target;
}

/** アカウントに保存・削除できたら、移しそこねてブラウザに残っていた同じお題も片付ける */
export function forgetLocal(id: string) {
  const all = loadCustomProblems();
  if (all.some((p) => p.id === id)) write(KEY, all.filter((p) => p.id !== id));
}

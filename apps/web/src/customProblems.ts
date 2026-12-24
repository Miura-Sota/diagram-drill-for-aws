import { parseCustomProblem, type CustomProblem } from '@dojo/shared';
import { read, removeDiagrams, write } from './storage';

/** 自分で作ったお題。このブラウザの中だけに残す */
const KEY = 'dojo:custom-problems';
/** 保存できる数。1問は最大5KBほどで、ブラウザの保存容量（5MBほど）を図と分け合う */
export const CUSTOM_MAX = 50;

/** 壊れたお題だけを捨てて、残りを新しい順に返す */
export function loadCustomProblems(): CustomProblem[] {
  const all = read(KEY, (v) => (Array.isArray(v) ? v : null)) ?? [];
  const byId = new Map<string, CustomProblem>();
  for (const p of all.map(parseCustomProblem)) if (p && !byId.has(p.id)) byId.set(p.id, p);
  return [...byId.values()];
}

/** 同じ id があれば置き換え、なければ先頭に足す。保存できなければ false */
export function saveCustomProblem(p: CustomProblem): boolean {
  const all = loadCustomProblems();
  const exists = all.some((q) => q.id === p.id);
  if (!exists && all.length >= CUSTOM_MAX) return false;
  return write(KEY, exists ? all.map((q) => (q.id === p.id ? p : q)) : [p, ...all]);
}

export function deleteCustomProblem(id: string): boolean {
  if (!write(KEY, loadCustomProblems().filter((p) => p.id !== id))) return false;
  removeDiagrams(id);
  return true;
}

export const newCustomId = () => `my-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

import { useSyncExternalStore } from 'react';

/** 画面の切り替え。URLの「?」の後ろは見ない（一覧の絞り込みなどで使えるように空けてある） */
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

/** 前の形のURL（/#/p/…）なら、今の形（/p/…）にして返す */
export const fromHash = (hash: string): string | null => (hash.startsWith('#/') ? `/${hash.slice(2).replace(/^[/\\]+/, '')}` : null);

/** 前の形のURLで開かれたら、履歴を増やさずに今の形へ書き換える */
function adoptOldUrl() {
  const path = fromHash(location.hash);
  if (path) history.replaceState(null, '', path);
}

export function navigate(to: string) {
  if (new URL(to, location.href).href === location.href) return;
  history.pushState(null, '', to);
  emit();
}

/** 押されたリンクが、読み込み直さずに切り替えるものなら行き先を返す。新しいタブで開く操作や、外へのリンクはブラウザに任せる */
export function innerLink(e: Pick<MouseEvent, 'defaultPrevented' | 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'target'>): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const a = (e.target as Element | null)?.closest?.('a');
  if (!a?.href || a.target || a.hasAttribute('download') || a.origin !== location.origin) return null;
  return a.pathname + a.search + a.hash;
}

/** 最初に1回だけ呼ぶ */
export function startRouter() {
  adoptOldUrl();
  const onMove = () => {
    adoptOldUrl();
    emit();
  };
  window.addEventListener('popstate', onMove);
  // 開いているタブのURL欄に、前の形のURLが貼られたとき
  window.addEventListener('hashchange', onMove);
  document.addEventListener('click', (e) => {
    const to = innerLink(e);
    if (to === null) return;
    e.preventDefault();
    navigate(to);
  });
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

/** いまのURLの、画面を決める部分。最後の「/」は、あってもなくても同じに扱う */
export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname.replace(/\/+$/, '') || '/');

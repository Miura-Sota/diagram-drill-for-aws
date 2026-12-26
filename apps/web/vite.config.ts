import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import deploy from '../../infra/deploy.json';
import { PROBLEMS } from '../../packages/shared/src/problems';
import { headOf, pagesOf, sitemapOf } from './src/pages';

/** index.html の中の、画面ごとに変わる所 */
const HEAD = '<!-- 題名・説明・共有したときの見え方 -->';

/** 画面ごとの HTML と、検索エンジン向けのファイルを作る。中身の違いは <head> だけ */
function pages(): Plugin {
  const all = pagesOf(PROBLEMS);
  const { siteUrl } = deploy;
  return {
    name: 'pages',
    enforce: 'post',
    // 開発中は、どのURLにも index.html がそのまま返る
    transformIndexHtml: (html, { server }) => (server ? html.replace(HEAD, headOf(all[0], siteUrl)) : html),
    generateBundle(_, bundle) {
      const index = bundle['index.html'];
      if (index?.type !== 'asset') throw new Error('index.html ができていません');
      const html = String(index.source);
      if (!html.includes(HEAD)) throw new Error(`index.html に「${HEAD}」がありません`);
      for (const page of all) {
        const source = html.replace(HEAD, () => headOf(page, siteUrl));
        if (page.path === '/') index.source = source;
        // /p/x は p/x.html を返す（infra/lib/page-url.js）
        else this.emitFile({ type: 'asset', fileName: `${page.path.slice(1)}.html`, source });
      }
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapOf(all, siteUrl) });
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}/sitemap.xml\n` });
    },
  };
}

export default defineConfig({
  plugins: [react(), pages()],
  // 既定ではテストで CSS の中身が空になる。styles.css の決まり（入力欄の文字の大きさ）を確かめるため読み込む
  test: { css: true },
});

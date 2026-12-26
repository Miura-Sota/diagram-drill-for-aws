import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROBLEMS } from '@dojo/shared';
import deploy from '../../../infra/deploy.json';
import ogImage from '../public/og.png?inline';
import readme from '../../../README.md?raw';
import { headOf, pagesOf, sitemapOf } from './pages';
import { fromHash, innerLink } from './router';

const SITE = 'https://example.com';
const pages = pagesOf(PROBLEMS);
const page = (path: string) => pages.find((p) => p.path === path)!;

describe('画面ごとの題名と説明', () => {
  it('URLも題名も、画面ごとに違う', () => {
    expect(new Set(pages.map((p) => p.path)).size).toBe(pages.length);
    expect(new Set(pages.map((p) => p.title)).size).toBe(pages.length);
  });

  it('お題のURLには、そのお題の題名・説明・画像と、正式なURLが入る', () => {
    const [first] = PROBLEMS;
    const head = headOf(page(`/p/${first.id}`), SITE);
    expect(head).toContain(`<title>${first.title}（AWS構成図のお題） | 構成図ドリル for AWS</title>`);
    expect(head).toContain(`<link rel="canonical" href="${SITE}/p/${first.id}" />`);
    expect(head).toContain(`<meta property="og:title" content="${first.title}（AWS構成図のお題）" />`);
    expect(head).toContain(`<meta property="og:image" content="${SITE}/og.png" />`);
    expect(head).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(head).not.toContain('noindex');
  });

  it('人によって中身が違う画面は、検索に出さず、URLの一覧にも載せない', () => {
    const map = sitemapOf(pages, SITE);
    for (const path of ['/account', '/new', '/my']) {
      expect(headOf(page(path), SITE)).toContain('<meta name="robots" content="noindex" />');
      expect(map).not.toContain(`${SITE}${path}<`);
    }
    for (const p of PROBLEMS) expect(map).toContain(`<loc>${SITE}/p/${p.id}</loc>`);
  });

  it('題名や説明の記号で HTML が壊れない', () => {
    const head = headOf({ path: '/x', title: '<a> & "b"', description: '"><script>' }, SITE);
    expect(head).toContain('<title>&lt;a&gt; &amp; &quot;b&quot; | ');
    expect(head).not.toContain('<script>');
  });

  it('共有の画像は、書いてある大きさ（1200×630）の PNG', () => {
    const bytes = Uint8Array.from(atob(ogImage.replace('data:image/png;base64,', '')), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([1200, 630]);
  });

  it('README の公開先は、infra/deploy.json と同じ', () => {
    expect(readme).toContain(`公開先: ${deploy.siteUrl}\n`);
  });
});

describe('fromHash', () => {
  it('前の形のURLを、今の形に直す', () => {
    expect(fromHash('#/p/static-site')).toBe('/p/static-site');
    expect(fromHash('#/my/my-1/edit')).toBe('/my/my-1/edit');
    expect(fromHash('#/')).toBe('/');
  });
  it('ページの中の目印（#…）は、そのままにする', () => {
    expect(fromHash('')).toBeNull();
    expect(fromHash('#top')).toBeNull();
  });
  it('ほかのサイトのURLにはならない', () => {
    expect(fromHash('#//evil.example')).toBe('/evil.example');
    expect(fromHash('#/\\evil.example')).toBe('/evil.example');
  });
});

describe('innerLink', () => {
  afterEach(() => vi.unstubAllGlobals());
  const click = (link: object | null, more: object = {}) => {
    vi.stubGlobal('location', { origin: SITE });
    const a = link && { href: 'x', target: '', origin: SITE, pathname: '/p/a', search: '', hash: '', hasAttribute: () => false, ...link };
    return innerLink({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target: { closest: () => a } as unknown as Element, ...more });
  };
  it('アプリの中のリンクは、読み込み直さずに切り替える', () => {
    expect(click({ search: '?level=1' })).toBe('/p/a?level=1');
  });
  it('外へのリンク、新しいタブで開くもの、リンクでない所は、ブラウザに任せる', () => {
    expect(click({ origin: 'https://github.com' })).toBeNull();
    expect(click({ target: '_blank' })).toBeNull();
    expect(click({}, { metaKey: true })).toBeNull();
    expect(click({}, { ctrlKey: true })).toBeNull();
    expect(click({}, { button: 1 })).toBeNull();
    expect(click(null)).toBeNull();
  });
});

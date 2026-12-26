import type { Problem } from '@dojo/shared';

export const SITE_NAME = '構成図ドリル for AWS';

/** 1つのURLで開く画面。題名と説明は、ブラウザのタブ、共有したときの見え方、検索の結果に出る */
export interface Page {
  path: string;
  title: string;
  description: string;
  /** 人によって中身が違う画面など、検索の結果に出さないもの */
  hidden?: boolean;
}

const ABOUT_APP = '要件を読んでAWSの構成図を描き、チェック項目で採点する練習アプリ。資格の勉強や面接の準備に。登録なしで始められます。';

export const problemPath = (id: string) => `/p/${id}`;

/** URLのある画面のすべて。ビルドで、この1つずつに HTML を作る（vite.config.ts）。/my はどの「自分のお題」にも共通で使う */
export const pagesOf = (problems: Problem[]): Page[] => [
  { path: '/', title: 'AWS構成図の練習問題', description: ABOUT_APP },
  ...problems.map((p) => ({
    path: problemPath(p.id),
    title: `${p.title}（AWS構成図のお題）`,
    description: `${p.scenario} 練習になること: ${p.focus}。`,
  })),
  { path: '/about', title: 'このアプリについて', description: `${SITE_NAME} が保存する情報と使い道、退会のしかた。` },
  { path: '/terms', title: '利用規約', description: `${SITE_NAME} を使うときの決まり。してはいけないこと、保証できないこと、責任、規約を変えるときの知らせ方。` },
  { path: '/account', title: 'アカウント', description: ABOUT_APP, hidden: true },
  { path: '/new', title: '自分でお題を作る', description: ABOUT_APP, hidden: true },
  { path: '/my', title: '自分のお題', description: ABOUT_APP, hidden: true },
];

export const fullTitle = (title: string) => `${title} | ${SITE_NAME}`;

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * その画面の題名・説明・共有したときの見え方。X などは JavaScript を動かさずに読むので、HTML に書いておく。
 * 画像と正式なURLは https:// から書く決まりなので、公開先（infra/deploy.json の siteUrl）が要る
 */
export function headOf(page: Page, siteUrl: string): string {
  const url = siteUrl + page.path;
  const tags: ['name' | 'property', string, string][] = [
    ['name', 'description', page.description],
    ['property', 'og:type', 'website'],
    ['property', 'og:site_name', SITE_NAME],
    ['property', 'og:locale', 'ja_JP'],
    ['property', 'og:title', page.title],
    ['property', 'og:description', page.description],
    ['property', 'og:url', url],
    ['property', 'og:image', `${siteUrl}/og.png`],
    ['property', 'og:image:width', '1200'],
    ['property', 'og:image:height', '630'],
    ['property', 'og:image:alt', `${SITE_NAME}。要件を読んで、AWSの構成図を描く練習`],
    ['name', 'twitter:card', 'summary_large_image'],
  ];
  if (page.hidden) tags.push(['name', 'robots', 'noindex']);
  return [
    `<title>${escape(fullTitle(page.title))}</title>`,
    `<link rel="canonical" href="${escape(url)}" />`,
    ...tags.map(([kind, name, content]) => `<meta ${kind}="${name}" content="${escape(content)}" />`),
  ].join('\n    ');
}

/** 検索エンジンに渡す、URLの一覧 */
export const sitemapOf = (pages: Page[], siteUrl: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.filter((p) => !p.hidden).map((p) => `  <url><loc>${escape(siteUrl + p.path)}</loc></url>`).join('\n')}
</urlset>
`;

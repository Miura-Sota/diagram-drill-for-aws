/**
 * AWS 公式アイコン（assets/aws-icons、CC BY-ND 2.0）。ファイル名はサービスID。
 * 改変は許可されていないので、画像は加工せずそのまま表示する。
 */
const files = import.meta.glob<string>('./assets/aws-icons/*.png', { eager: true, query: '?no-inline', import: 'default' });

const ICON_BY_ID = new Map(
  Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -'.png'.length), url]),
);

export const serviceIcon = (id: string): string | undefined => ICON_BY_ID.get(id);

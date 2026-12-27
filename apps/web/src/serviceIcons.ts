/**
 * AWS 公式アイコン（assets/aws-icons、CC BY-ND 2.0）。ファイル名はサービスID。
 * 改変は許可されていないので、画像は加工せずそのまま表示する。
 */
const files = import.meta.glob<string>('./assets/aws-icons/*.png', { eager: true, query: '?no-inline', import: 'default' });

const ICON_BY_ID = new Map(
  Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -'.png'.length), url]),
);

/** 出典の表示に書くこと。画面の下（App.tsx）と、保存する画像（components/picture.ts）で使う */
export const ICON_CREDIT = {
  title: 'AWS Icons for PlantUML v23.1',
  url: 'https://github.com/awslabs/aws-icons-for-plantuml/tree/v23.1',
  owner: 'Amazon.com, Inc. or its affiliates',
  license: 'CC BY-ND 2.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-nd/2.0/',
};

export const serviceIcon = (id: string): string | undefined => ICON_BY_ID.get(id);

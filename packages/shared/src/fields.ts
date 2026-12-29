/**
 * お題の分野。一覧を絞るときに使う（1問に1つ、いちばん練習になるもの）。
 * id は絞った一覧のURLに入り、人に渡されるので、公開後は変えない
 */
export const FIELDS = [
  { id: 'web', name: 'Webサイト・アプリ' },
  { id: 'async', name: '処理の自動化・切り離し' },
  { id: 'network', name: 'ネットワーク・社内との接続' },
  { id: 'security', name: 'セキュリティ・権限' },
  { id: 'data', name: 'データの収集・分析' },
  { id: 'resilience', name: '監視・災害対策' },
  { id: 'cost', name: '費用の最適化' },
] as const;

export type FieldId = (typeof FIELDS)[number]['id'];

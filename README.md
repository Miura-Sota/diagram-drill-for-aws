# 構成図ドリル for AWS（diagram-drill-for-aws）

AWS構成図を描いてアーキテクチャを学ぶアプリ。お題（要件）を読んで AWS 構成図を描き、ルールベースのチェック項目で採点する。

## 構成

| パス | 内容 |
| --- | --- |
| `packages/shared` | 型・サービスカタログ・採点エンジン・問題データ（フロント/API共通） |
| `apps/web` | TypeScript + React + Vite。構成図エディタと採点画面 |
| `apps/api` | Lambda ハンドラ（提出の保存、履歴・最高点の取得、AIレビュー。採点はサーバーでも再計算） |
| `infra` | AWS CDK: Cognito / API Gateway(HTTP API + JWT認可) / Lambda / DynamoDB / S3 + CloudFront |

## 使い方

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 採点エンジン・問題データ・API・画面の部品のテスト
npm run typecheck
npm run synth      # CDK テンプレート生成（deploy は `npm run deploy -w @dojo/infra`）
```

## バックエンドにつなぐ（ログイン・結果の保存）

設定が無ければ、画面だけで動く（採点はブラウザ内、描きかけの図は localStorage）。
バックエンドにつなぐと、ログインした人の採点結果が保存され、問題ごとの履歴と一覧の最高点が出る。

- 接続先は実行時に `/config.json`（`apiUrl` / `userPoolId` / `userPoolClientId`）から読む。デプロイ時に CDK が S3 に置く
- 開発時は `apps/web/.env.example` を `.env.local` にコピーして値を入れる（API の CORS は `http://localhost:5173` を許可済み）
- デプロイ手順（実行は持ち主の了承後）: `npm run build` → `npm run deploy -w @dojo/infra`。`apps/web/dist` があれば画面と `config.json` も一緒に配置される（なければ synth 時に警告が出る）
- デプロイしたら、ブラウザの開発者ツールのコンソールを開いてログイン・採点・保存を試し、CSP 違反（`Content Security Policy` のエラー）が出ないか確認する
- 最高点は提出と同時に問題ごとに1件だけ更新し、一覧ではそれをまとめて読む（履歴の件数に左右されない）
- 画面には CSP（読み込み先・接続先の制限）を CloudFront で付ける。外部の画像やAPIを使うときは `infra/lib/dojo-stack.ts` の `csp` に足す
- 認証ライブラリ（Amplify）は設定があるときだけ読み込むので、ローカル利用では読み込まれない

## AIレビュー

描いた図の講評をAIが文章で返す（ログインが必要）。点数はこれまでどおりチェック項目だけで決まり、採点に回数制限はない。

- 既定では無効。`npm run deploy -w @dojo/infra -- -c aiReview=mock` のように提供元を指定したときだけ、API（`/reviews`）と画面の欄ができる
  - `mock` はAIを呼ばずに見本の文章を返す（費用なし。画面と回数制限の確認用）
  - AIの提供元を足すときは、`apps/api/src/reviewProvider.ts` に `ReviewProvider` を1つ書き、`infra/lib/dojo-stack.ts` の `AI_REVIEW_PROVIDERS` と権限に加える
- 1日の上限は1人5回と、アプリ全体で200回（費用の天井）。日本時間の0時に戻る。変えるときは `infra/lib/dojo-stack.ts` の `AI_REVIEW_DAILY_LIMITS` だけを直す
- 講評に失敗したら本人の回数は戻す。失敗でも費用はかかりうるので、全体の回数は戻さない
- 図のノードIDは番号に振り直してからAIに渡す（利用者が書いた文字をAIへの指示に混ぜないため）
- AIの出力は `parseReview` で検証し、画面では文字としてだけ表示する

## アイコン

AWS 公式アイコンを、問題で使うサービスの分だけ入れている。入手元・版・利用条件は [`apps/web/src/assets/aws-icons/README.md`](apps/web/src/assets/aws-icons/README.md)。サービスを追加するときは、`サービスID.png` を同じ入手元から無加工で足し、対応表に書く（無いとテストが落ちる）。

## 採点の考え方

- サービス名ではなく**役割（role）**で判定する。例: キャッシュ層は ElastiCache でも CloudFront でも可
- ルールの種類
  - `exists`: その役割のノードがある
  - `option`: 指定ノードから到達できる（経路につながった）ノードでオプションが有効。`all` なら対象すべてで有効
  - `path`: 矢印をたどって到達できる。`via` は順に経由（1ノードが満たすのは1つ、始点や経由に使ったノードは終点にできない）。調べる状態が多すぎる巨大な図は不合格（普通の構成図では届かない）
  - `mustPass`: すべての経路が指定ノードを通る（WAFの迂回などを禁止）。経路が1本もなければ成立する（到達は `path` 側で確認する）
  - `reachableCount`: 到達できるノードが N 個以上（ファンアウトなど）
  - `noDirectEdge`: 直接つないでいない
  - `anyOf`: いずれかを満たす（別解の許容）。ノード指定にも `anyOf` が使える
- `path` は間に何が挟まっても到達できればOK。矢印は「リクエストの向き」
- 経路は入口（ユーザー、スケジューラー、ストリームなど）から辿る。起点を「コンピュート全般」にすると、入口とつながっていない飾りの処理でも合格してしまうため
- API は受け取った図を `normalizeDiagram` で検証・正規化してから採点・保存する
- 問題を追加したら、`packages/shared/src/problems.test.ts` に崩した図（`BROKEN`）と補足の別解（`ALTERNATIVES`）のテストも書く

## 問題の追加

`packages/shared/src/problems.ts` に `Problem` を追加する。パレットは問題ごとに厳選する。

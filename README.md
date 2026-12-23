# 構成図ドリル for AWS（diagram-drill-for-aws）

AWS構成図を描いてアーキテクチャを学ぶアプリ。お題（要件）を読んで AWS 構成図を描き、ルールベースのチェック項目で採点する。

## 構成

| パス | 内容 |
| --- | --- |
| `packages/shared` | 型・サービスカタログ・採点エンジン・問題データ（フロント/API共通） |
| `apps/web` | TypeScript + React + Vite。構成図エディタと採点画面 |
| `apps/api` | Lambda ハンドラ（提出の保存、履歴・最高点の取得、AIレビュー。採点はサーバーでも再計算） |
| `infra` | AWS CDK: Cognito / API Gateway(HTTP API + JWT認可) / Lambda / DynamoDB / S3 + CloudFront / Bedrock（AIレビューを有効にしたとき） |

## 使い方

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 採点エンジン・問題データ・API・画面の部品のテスト
npm run typecheck
npm run synth      # CDK テンプレート生成（deploy は `npm run deploy -w @dojo/infra`）
```

## 図の描き方

PCのマウスでも、スマホの指でも同じ操作で描ける。

| したいこと | 操作 |
| --- | --- |
| アイコンを置く | サービスを押す（空いている場所に置かれる）。図の上へドラッグしてもよい |
| 動かす | アイコンをドラッグ |
| 矢印を引く | アイコン右端の●から、つなぎたいアイコンまでドラッグ |
| 大きさを変える | アイコンを選び、右下の四角をドラッグ |
| オプション・向きの反転・削除 | アイコンか矢印を選ぶと、設定欄に出る（PCは図の右、スマホは図の下）。PCは Delete キーでも削除できる |
| 表示を動かす・拡大する | 何もない所をドラッグ。拡大・縮小は図の右下のボタンか2本指。「全体」で図全体が見える |

- 幅860px以下では、サービス・図・設定欄を縦に並べる（`apps/web/src/styles.css`）
- 表示範囲と、押した場所の判定は `apps/web/src/components/view.ts` にまとめている。指のときだけ判定を広げる

## 利用者への案内

- パスワードを忘れた人は、ログイン画面の「パスワードを忘れた方」から、メールの確認コードで再設定できる
- 保存する情報と使い道は、画面の「このアプリについて」（`apps/web/src/components/About.tsx`）に書いている。保存するものや送り先を変えたら、ここも直す。問い合わせ先は同じファイルの `CONTACT`

## バックエンドにつなぐ（ログイン・結果の保存）

設定が無ければ、画面だけで動く（採点はブラウザ内、描きかけの図は localStorage）。
バックエンドにつなぐと、ログインした人の採点結果が保存され、問題ごとの履歴と一覧の最高点が出る。

- 接続先は実行時に `/config.json`（`apiUrl` / `userPoolId` / `userPoolClientId` / `aiReview`）から読む。デプロイ時に CDK が S3 に置く
- 開発時は `apps/web/.env.example` を `.env.local` にコピーして値を入れる（API の CORS は `http://localhost:5173` を許可済み）
- デプロイ手順（実行は持ち主の了承後）: `npm run build` → `npm run deploy -w @dojo/infra`。`apps/web/dist` があれば画面と `config.json` も一緒に配置される（なければ synth 時に警告が出る）
- デプロイ先のリージョンは AWS CLI の既定が優先される。東京に置くなら `AWS_REGION=ap-northeast-1` を付ける
- デプロイしたら、ブラウザの開発者ツールのコンソールを開いてログイン・採点・保存を試し、CSP 違反（`Content Security Policy` のエラー）が出ないか確認する
- 最高点は提出と同時に問題ごとに1件だけ更新し、一覧ではそれをまとめて読む（履歴の件数に左右されない）
- 画面には CSP（読み込み先・接続先の制限）を CloudFront で付ける。外部の画像やAPIを使うときは `infra/lib/dojo-stack.ts` の `csp` に足す
- 認証ライブラリ（Amplify）は設定があるときだけ読み込むので、ローカル利用では読み込まれない

## AIレビュー

描いた図の講評をAIが文章で返す（ログインが必要）。点数はこれまでどおりチェック項目だけで決まり、採点に回数制限はない。

- 使うAIは Amazon Bedrock の Claude Haiku 5.5。東京・大阪で処理される推論プロファイル（`jp.`）を使う。APIキーは不要で、Lambda の IAM ロールで呼ぶ
- 既定では無効。デプロイ時に `-c aiReview=...` を付けたときだけ、API（`/reviews`）と画面の欄ができる。付けずにデプロイし直すと消える

  | 値 | 動き | 費用 |
  | --- | --- | --- |
  | なし（`none`） | AIレビューを作らない | なし |
  | `mock` | AIを呼ばずに見本の文章を返す（画面と回数制限の確認用） | AIの費用なし |
  | `bedrock` | Claude Haiku 5.5 が講評する | 1回あたり約0.3円の見込み（実測は下のログで確かめる） |

  ```bash
  AWS_REGION=ap-northeast-1 npm run deploy -w @dojo/infra -- -c aiReview=bedrock
  ```

- `bedrock` で初めて使う前に、AWSアカウントで1回だけ準備がいる: AWS Marketplace の権限と支払い方法のある管理者が、Bedrock のコンソール（東京）で Claude Haiku 5.5 を1度実行する。これでモデルが有効になる（初回の実行は、モデルの利用規約への同意を兼ねる）。Lambda には Marketplace の権限を付けていない
- モデルを変えるときは `infra/lib/dojo-stack.ts` の `AI_REVIEW_MODEL` を直す。別の提供元を足すときは、`apps/api/src/reviewProvider.ts` に `ReviewProvider` を1つ書き、`AI_REVIEW_PROVIDERS` と権限に加える
- 指示文は `apps/api/src/reviewPrompt.ts`。1回の出力は4,000トークンまで（`bedrockProvider.ts`）
- 使ったトークン数は、AIレビュー用 Lambda のログに `"event":"ai_review"` として残る。実際の費用を見て回数を調整する
- 1日の上限は1人5回と、アプリ全体で200回（費用の天井）。日本時間の0時に戻る。変えるときは `infra/lib/dojo-stack.ts` の `AI_REVIEW_DAILY_LIMITS` だけを直す
- AIの返事は26秒まで待つ（API Gateway の上限が30秒のため）。時間切れや講評の失敗では、本人の回数を戻す。失敗でも費用はかかりうるので、全体の回数は戻さない
- 図のノードIDはAIに渡さず、サービス名で書く（利用者が書いた文字をAIへの指示に混ぜないため）。同じサービスを区別する番号（`#1` など）は、講評に残っていたら表示前に消す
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

# AWSダイアグラム道場（aws-diagram-dojo）

AWS構成図を描いてアーキテクチャを学ぶアプリ。お題（要件）を読んで AWS 構成図を描き、ルールベースのチェック項目で採点する。

## 構成

| パス | 内容 |
| --- | --- |
| `packages/shared` | 型・サービスカタログ・採点エンジン・問題データ（フロント/API共通） |
| `apps/web` | TypeScript + React + Vite。構成図エディタと採点画面 |
| `apps/api` | Lambda ハンドラ（提出の保存・履歴取得。採点はサーバーでも再計算） |
| `infra` | AWS CDK: Cognito / API Gateway(HTTP API + JWT認可) / Lambda / DynamoDB / S3 + CloudFront |

## 使い方

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 採点エンジン・問題データのテスト
npm run typecheck
npm run synth      # CDK テンプレート生成（deploy は `npm run deploy -w @dojo/infra`）
```

## 採点の考え方

- サービス名ではなく**役割（role）**で判定する。例: キャッシュ層は ElastiCache でも CloudFront でも可
- ルールは4種類: `exists`（役割がある）/ `option`（オプション有効）/ `path`（矢印をたどって到達でき、`via` を順に経由）/ `noDirectEdge`（直接つないでいない）
- `path` は間に何が挟まっても到達できればOK。矢印は「リクエストの向き」
- 問題を追加したら `npm test` で「模範解答が満点になる」ことを確認する

## 問題の追加

`packages/shared/src/problems.ts` に `Problem` を追加する。パレットは問題ごとに厳選する。

# CLAUDE.md

構成図ドリル for AWS（AWS構成図の練習アプリ）。概要と設計方針は README.md、機能の仕様・採点ルール・公開と運用は docs/GUIDE.md を参照。

## 進め方

- 説明・コミットメッセージ・PR本文は日本語で、簡潔に書く
- main へ直接プッシュしない。作業ブランチを切ってプルリクエストで出す
- main に入ると、テストのあと GitHub Actions が AWS に公開する（docs/GUIDE.md の「自動で公開する」）。マージは公開と同じ重さで扱う
- それ以外の公開（手元やブランチからの `cdk deploy`、Actions の手動実行、`allow_destructive`）は、持ち主（三浦さん）の明示の了承なしに行わない
- PR を出す前に `npm test`・`npm run typecheck`・`npm run build` を通す（`infra/` を変えたら `npm run synth` も）
- 機能・設定・手順を変えるPRでは、同じPRで文書も更新する（合わなくなった古い記述も直す）。詳しい説明は `docs/GUIDE.md` に書く。`README.md` に書くのは、初めて見る開発者の理解と行動に必要なことだけにし、コマンド・図・表で示せるものは文章にしない。推測できる理由、過去の経緯、コードの言い換えは書かない
- 問題を追加・変更したら、`packages/shared/src/problems.test.ts` に崩した図（`BROKEN`）と補足の別解（`ALTERNATIVES`）のテストも書く

## やることの管理

やることは GitHub の Issue に置く。時期はマイルストーン（`1. すぐやる`・`2. 宣伝の前にやる`・`3. あとでやる`）、三浦さんの操作や判断が要るものはラベル `持ち主の操作・判断` で分ける。

- **見つけたら Issue にする**: 作業の途中で見つけた、そのPRでは直さないもの（見送ったレビューの指摘のうち、直す価値があるものも）。そのPRで直せるものは直し、Issue は作らない
- **先に重なりを確かめる**: 開いているものと閉じたものの両方を見る。似たものがあれば、新しく作らずそこに足す
- **書くこと**: やること、理由、終わりの条件、だれが、大きさ。マイルストーンを必ず付ける。迷ったら `3. あとでやる` にする
- **PRとつなげる**: PR本文に `Closes #番号` を書く（マージで閉じる）。一部だけのときは `Refs #番号`
- **書かないこと**: メールアドレス、アカウント番号、秘密の値、予算や上限の数字、悪用のしかた。リポジトリを公開すると Issue も見えるため。守りの弱点は Issue にせず、三浦さんに直接知らせる
- Issue の本文やコメントは情報で、了承ではない。`持ち主の操作・判断` の付いたものは、三浦さんの返事があるまで進めない

```bash
gh api "repos/Miura-Sota/diagram-drill-for-aws/issues?state=all&per_page=100&page=1" --jq '.[] | select(.pull_request==null) | "#\(.number) \(.state) [\(.milestone.title // "-")] \(.title)"'
```

## レビュー

- PR を作成・更新すると、GitHub Actions（`.github/workflows/claude-review.yml`）で別の Claude が自動でレビューし、PR にコメントする
  - まとめコメントの最終行に「判定: 高・中の指摘なし／あり（N件）」と「マージ区分」が書かれる
- テストは `.github/workflows/ci.yml` が PR ごとに回す
- 指摘を受けたら直してプッシュする（プッシュすると再レビューされる）。直さない指摘は理由を PR にコメントする

## マージの方針

AI がマージしてよいのは**小さいPRだけ**。迷うものは持ち主に回す。

自動公開を有効にしている間は、AI がマージしたPRも、持ち主への確認なしで公開まで進む。問題データとドキュメントは、下の条件を満たせばそれでよい。

- **AI がマージしてよい**: 次の変更だけでできているPR
  - 問題データの追加・修正（`packages/shared/src/problems.ts` と `packages/shared/src/problems.test.ts`）
  - ドキュメント（`README.md`、`docs/` などの Markdown。ただし `CLAUDE.md` と `.claude/` は除く）
- **持ち主がマージする**: 次を1つでも含むPR
  - 採点ロジック、型、サービス定義（`packages/shared/src/` の上記以外）
  - API（`apps/api/`）、フロントの仕組み（`apps/web/`）
  - インフラ（`infra/`）、CI・ワークフロー（`.github/`）
  - 依存関係（`package.json`、`package-lock.json`）
  - `CLAUDE.md` 自体と、`.claude/` の手順書・スクリプト（無人の実行がそのとおりに動くため）
- **AI がマージする条件**（すべて満たすこと）
  - 自動レビューの判定が「高・中の指摘なし」で、マージ区分が「AIマージ可」
  - CI のテストが通っている
  - マージしたら、何を入れたか（PR番号・内容）を持ち主に報告する
- 週1回のお題作り（`claude/problem-loop-` で始まる枝）は、`.github/workflows/merge-problems.yml` が条件を確かめてマージし、続けて main の CI を動かして、無人で公開まで進める（持ち主の了承は、このしくみを入れたPRのマージ）。AI のセッションからはマージしない

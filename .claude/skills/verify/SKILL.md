---
name: verify
description: アプリの画面を実際に操作して、一覧 → お題を開く → アイコンを置く → 矢印を引く → 採点 → 結果 が動くかを、PCとスマホの幅で確かめる。速さも測れる。apps/web や packages/shared を変えたあと、PRを出す前や「画面で確かめて」「速さを測って」と言われたときに使う。
---

# 画面の確認

`verify.mjs` が、いまのコードを本番と同じ形に組み立てて手元で動かし、Chrome をマウス（PC）か指（スマホ）の入力で操作する。AWS と公開中のサイトには触らない。

## 動かす

リポジトリの一番上で（`npm ci` が済んでいること）。PCとスマホの両方で20秒ほど。

```bash
node .claude/skills/verify/verify.mjs
```

| 足すもの | 使うとき |
| --- | --- |
| `--view phone` / `--view pc` | 片方の幅だけでよいとき |
| `--problem <お題のid>` | そのお題やサービスを変えたとき。模範解答の図を描く（既定は `static-site`） |
| `--shots` | 見た目を変えたとき。一覧と結果の画面を写真に残す |
| `--speed` | 速さに関わる変更のとき。操作の確認はせず、5回ずつ測る（30秒ほど） |

**Chrome が無い所（クラウドのセッションなど）では、ブラウザを入れようとしない。** PRを出すと GitHub Actions の「画面の確認」が同じものを動かすので、その記録を読む。

```bash
R=repos/Miura-Sota/diagram-drill-for-aws
gh api "$R/actions/runs?head_sha=$(git rev-parse HEAD)" --jq '.workflow_runs[] | select(.name=="画面の確認") | "\(.id) \(.status) \(.conclusion)"'
gh api "$R/actions/runs/<上の番号>/jobs" --jq '.jobs[0].id'
gh api "$R/actions/jobs/<上の番号>/logs" | grep -E '■|  (OK|NG|--) |失敗|ms（'
```

## 結果の読み方

- `NG` の行に理由と、そのときの画面の写真の場所が出る。写真は `NG` のときだけ開く（トークンの節約。GitHub Actions では写真は残らないので、理由の文で判断する）。`--` は、前の失敗のせいで試していない項目
- 画面の文言や部品の名前を変えて `NG` になったときは、`verify.mjs` の探し方も同じPRで直す
- 速さは、PCが10Mbps、スマホが1.6Mbps・CPU 1/4 の条件（PageSpeed Insights と同じ）。動かす機械で変わるので、同じ場所で測った変更前の数字と比べる

報告には、よかった所、だめだった所、下の「確かめられないこと」のうち今回の変更に関わるものを書く。

## 確かめられないこと

- 本物の AWS でのログイン・新規登録・退会、結果とお題の保存、AIレビュー（ログインしていない人の画面だけを試す）
- 公開中のサイトの設定（CSP、CloudFront）と、本物の回線での速さ
- iPhone の Safari での動き（スマホの幅と指の入力を Chrome でまねている）
- 自分でお題を作る画面、構成の理由を答える練習、2本指の拡大、見た目のよしあし

変更がここに当たるときは「確かめた」と言わず、三浦さんに試してもらうことを具体的に書く。

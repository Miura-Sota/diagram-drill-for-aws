#!/usr/bin/env bash
# GitHub Actions の中だけに、WebKit とそれを動かす Playwright を入れる（verify.yml と patrol.yml から呼ぶ）。
# アプリには入らない。版を上げるときは、ここを変えたPRの「画面の確認」で確かめる
set -euo pipefail
VERSION=1.63.0
DIR="$RUNNER_TEMP/webkit"
npm install --prefix "$DIR" --ignore-scripts --no-audit --no-fund --save-exact "playwright@$VERSION"
"$DIR/node_modules/.bin/playwright" install --with-deps webkit
echo "NODE_PATH=$DIR/node_modules" >> "$GITHUB_ENV"

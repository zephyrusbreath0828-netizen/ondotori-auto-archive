#!/usr/bin/env bash
# 使い方: bash apply-develop-only.sh <リポジトリのパス> [zipのパス]
# develop ブランチにだけ反映します。main / backup-v1.0.0 には触れません。
set -euo pipefail

REPO="${1:?第1引数にリポジトリのパスを指定してください}"
ZIP="${2:-$HOME/Downloads/ondotori-auto-archive-v1.0.0-develop-fix.zip}"

cd "$REPO"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "develop" ]; then
  echo "中止: 現在のブランチは '$BRANCH' です。develop に切り替えてから実行してください。" >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "中止: 未コミットの変更があります。先に commit または stash してください。" >&2
  exit 1
fi

git fetch origin develop
git checkout develop
git reset --hard origin/develop

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
unzip -q "$ZIP" -d "$TMP"

# 単一関数エントリ
mkdir -p api
rm -rf api/_lib api/cron api/archive
rm -f api/session.ts api/devices.ts api/observations.ts api/test-connection.ts api/archive.ts api/login.ts api/logout.ts "api/[...path].ts"
cp "$TMP/api/index.ts" api/index.ts

# サーバー実装
rm -rf src/server
mkdir -p src/server/lib src/server/routes
cp -r "$TMP/src/server/." src/server/

# 設定・ドキュメント
cp "$TMP/vercel.json" vercel.json
cp "$TMP/tsconfig.json" tsconfig.json
cp "$TMP/tsconfig.api.json" tsconfig.api.json
cp "$TMP/package.json" package.json
cp "$TMP/package-lock.json" package-lock.json
cp "$TMP/src/lib/api.ts" src/lib/api.ts
cp "$TMP/docs/DELIVERY.md" docs/DELIVERY.md

echo "--- api/ の中身（Serverless Function は 1 個） ---"
find api -name '*.ts' | sort
COUNT=$(find api -name '*.ts' -not -path 'api/_lib/*' | wc -l | tr -d ' ')
echo "Functions: $COUNT"
if [ "$COUNT" -gt 12 ]; then echo "中止: 関数が12個を超えています" >&2; exit 1; fi

npm install
npm run typecheck
npm run build

git add -A
git commit -m "fix(develop): single serverless function router (api/[...path].ts + src/server)"
git push origin develop

echo "完了: develop にプッシュしました。main / backup-v1.0.0 は未変更です。"

#!/usr/bin/env bash
# v1.1.1 を develop にだけ反映する。
# 使い方: bash apply-develop-v1.1.1.sh <リポジトリのパス> [zipのパス]
set -euo pipefail

REPO="${1:?第1引数にリポジトリのパスを指定してください}"
ZIP="${2:-$HOME/Downloads/ondotori-auto-archive-v1.1.1.zip}"

cd "$REPO"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "develop" ]; then
  echo "中止: 現在のブランチは '$BRANCH' です。develop で実行してください（main / backup-v1.0.0 は変更しません）。" >&2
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

# 旧APIが残っていたら削除（Functions数を1個に保つ）
rm -rf api/_lib api/cron api/archive
rm -f api/session.ts api/devices.ts api/observations.ts api/test-connection.ts api/archive.ts \
      api/login.ts api/logout.ts "api/[...path].ts"
mkdir -p api
cp "$TMP/api/index.ts" api/index.ts

# サーバー実装と画面
rm -rf src/server
mkdir -p src/server
cp -r "$TMP/src/server/." src/server/
cp "$TMP/src/App.tsx" src/App.tsx
cp "$TMP/src/types.ts" src/types.ts
cp "$TMP/src/components/Tabs.tsx" src/components/Tabs.tsx
cp "$TMP/src/components/SupabaseDevices.tsx" src/components/SupabaseDevices.tsx
cp "$TMP/src/views/MonthlyCsvView.tsx" src/views/MonthlyCsvView.tsx
cp "$TMP/src/views/DevicesView.tsx" src/views/DevicesView.tsx
cp "$TMP/src/views/ConnectionTestView.tsx" src/views/ConnectionTestView.tsx
cp "$TMP/src/lib/api.ts" src/lib/api.ts
cp "$TMP/src/lib/monthlyChunks.ts" src/lib/monthlyChunks.ts
cp "$TMP/src/lib/deviceStore.ts" src/lib/deviceStore.ts
cp "$TMP/src/lib/deviceStatus.ts" src/lib/deviceStatus.ts
cp "$TMP/src/lib/models.ts" src/lib/models.ts
cp "$TMP/src/lib/zip.ts" src/lib/zip.ts

# 設定・ドキュメント
cp "$TMP/vercel.json" vercel.json
cp "$TMP/tsconfig.json" tsconfig.json
cp "$TMP/tsconfig.api.json" tsconfig.api.json
cp "$TMP/package.json" package.json
cp "$TMP/package-lock.json" package-lock.json
cp "$TMP/docs/DELIVERY.md" docs/DELIVERY.md

COUNT=$(find api -name '*.ts' | wc -l | tr -d ' ')
echo "Functions: $COUNT"
if [ "$COUNT" -gt 12 ]; then echo "中止: 関数が12個を超えています" >&2; exit 1; fi

npm install
npm run typecheck
npm run build

git add -A
git commit -m "feat(develop): v1.1.1 select devices from WebStorage list, show health status"
git push origin develop
echo "完了: develop に push しました。main / backup-v1.0.0 は未変更です。"

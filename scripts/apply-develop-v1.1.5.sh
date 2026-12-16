#!/usr/bin/env bash
# v1.1.5 モバイルUI・レスポンシブ対応を develop ブランチへ適用する。
# 使い方: bash scripts/apply-develop-v1.1.5.sh ~/ondotori-auto-archive ~/Downloads/ondotori-auto-archive-v1.1.5.zip
set -euo pipefail

REPO="${1:-$HOME/ondotori-auto-archive}"
ZIP="${2:-$HOME/Downloads/ondotori-auto-archive-v1.1.5.zip}"

if [ ! -d "$REPO/.git" ]; then
  echo "ERROR: $REPO は git リポジトリではありません。"
  exit 1
fi
if [ ! -f "$ZIP" ]; then
  echo "ERROR: zip が見つかりません: $ZIP"
  exit 1
fi

BRANCH="$(git -C "$REPO" rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "develop" ]; then
  echo "ERROR: 現在のブランチは $BRANCH です。develop で実行してください（main / backup-v1.0.0 は変更しません）。"
  exit 1
fi
if [ -n "$(git -C "$REPO" status --porcelain)" ]; then
  echo "ERROR: 未コミットの変更があります。先に commit または stash してください。"
  git -C "$REPO" status --short
  exit 1
fi

unzip -oq "$ZIP" -d "$REPO"

VERSION="$(node -p "require('$REPO/package.json').version")"
if [ "$VERSION" != "1.1.5" ]; then
  echo "ERROR: package.json の version が $VERSION です（1.1.5 を想定）。"
  exit 1
fi

for f in \
  src/components/mobile/MobileHeader.tsx \
  src/components/mobile/MobileFilterSheet.tsx \
  src/components/mobile/MobileDeviceCard.tsx \
  src/components/mobile/MobileSelectionBar.tsx \
  src/views/HomeView.tsx \
  src/views/DevicesView.tsx \
  src/views/HistoryView.tsx \
  src/App.tsx \
  src/index.css \
  tailwind.config.js ; do
  if [ ! -f "$REPO/$f" ]; then
    echo "ERROR: 必須ファイルがありません: $f"
    exit 1
  fi
done

grep -q 'MobileDeviceCard' "$REPO/src/views/HomeView.tsx" || { echo "ERROR: モバイル版ホームが入っていません。"; exit 1; }
grep -q 'MobileFilterSheet' "$REPO/src/views/HomeView.tsx" || { echo "ERROR: フィルターパネルが入っていません。"; exit 1; }

API_COUNT="$(find "$REPO/api" -name '*.ts' | wc -l | tr -d ' ')"
if [ "$API_COUNT" -gt 12 ]; then
  echo "ERROR: Serverless Functions が $API_COUNT 個あります（上限12）。"
  exit 1
fi

if grep -q '"crons"' "$REPO/vercel.json" 2>/dev/null; then
  echo "ERROR: vercel.json に crons があります（自動取得は有効化しません）。"
  exit 1
fi

echo "適用しました（version $VERSION / Functions ${API_COUNT}個）。"
git -C "$REPO" diff --stat | tail -n 20
echo
echo "次の手順:"
echo "  cd $REPO"
echo "  npm ci"
echo "  npm run typecheck"
echo "  npm run build"
echo "  git add -A && git commit -m 'v1.1.5 モバイルUI・レスポンシブ対応'"
echo "  git push origin develop"

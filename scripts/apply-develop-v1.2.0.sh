#!/usr/bin/env bash
# v1.2.0 Box OAuth 2.0 連携（接続・フォルダ選択・テストCSV保存）を develop ブランチへ適用する。
# 使い方: bash scripts/apply-develop-v1.2.0.sh ~/ondotori-auto-archive ~/Downloads/ondotori-auto-archive-v1.2.0.zip
# 既存ファイルは zip 内の同名ファイルで上書きされ、新規ファイルが追加されます（削除は行いません）。
set -euo pipefail

REPO="${1:-$HOME/ondotori-auto-archive}"
ZIP="${2:-$HOME/Downloads/ondotori-auto-archive-v1.2.0.zip}"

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
if [ "$VERSION" != "1.2.0" ]; then
  echo "ERROR: package.json の version が $VERSION です（1.2.0 を想定）。"
  exit 1
fi

for f in \
  src/server/lib/box/config.ts \
  src/server/lib/box/crypto.ts \
  src/server/lib/box/store.ts \
  src/server/lib/box/oauth.ts \
  src/server/lib/box/connection.ts \
  src/server/lib/box/client.ts \
  src/server/lib/box/testCsv.ts \
  src/server/routes/box.ts \
  src/views/BoxView.tsx \
  docs/BOX_INTEGRATION.md \
  .env.example ; do
  if [ ! -f "$REPO/$f" ]; then
    echo "ERROR: 必須ファイルがありません: $f"
    exit 1
  fi
done

grep -q "'/box/callback'" "$REPO/src/server/router.ts" || { echo "ERROR: Box のルートが登録されていません。"; exit 1; }
grep -q 'boxStatus' "$REPO/src/lib/api.ts" || { echo "ERROR: 画面用 API クライアントに Box 連携が入っていません。"; exit 1; }
grep -q 'BOX_TOKEN_ENCRYPTION_KEY' "$REPO/.env.example" || { echo "ERROR: .env.example に Box の項目が入っていません。"; exit 1; }
grep -q "tab === 'box'" "$REPO/src/App.tsx" || { echo "ERROR: App.tsx に Box 連携画面の表示が入っていません。"; exit 1; }

API_COUNT="$(find "$REPO/api" -name '*.ts' | wc -l | tr -d ' ')"
if [ "$API_COUNT" -gt 12 ]; then
  echo "ERROR: Serverless Functions が $API_COUNT 個あります（上限12）。"
  exit 1
fi

if grep -q '"crons"' "$REPO/vercel.json" 2>/dev/null; then
  echo "ERROR: vercel.json に crons があります（自動取得は有効化しません）。"
  exit 1
fi

if grep -q 'console\.log' "$REPO/src/server/routes/box.ts" "$REPO/src/server/lib/box/"*.ts 2>/dev/null; then
  echo "ERROR: Box 関連のサーバー処理に console.log があります（トークン漏えい防止のため不可）。"
  exit 1
fi

echo "適用しました（version $VERSION / Functions ${API_COUNT}個）。"
git -C "$REPO" diff --stat | tail -n 25
echo
echo "次の手順:"
echo "  cd $REPO"
echo "  npm ci"
echo "  npm run typecheck"
echo "  npm run build"
echo "  git add -A && git commit -m 'v1.2.0 Box OAuth 2.0連携・接続テストCSV保存を追加'"
echo "  git push origin develop"
echo
echo "Vercel には BOX_CLIENT_ID / BOX_CLIENT_SECRET / BOX_REDIRECT_URI / BOX_TOKEN_ENCRYPTION_KEY /"
echo "UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN を追加してから Preview を確認してください。"

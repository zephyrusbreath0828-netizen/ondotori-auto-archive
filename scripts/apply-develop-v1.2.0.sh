#!/usr/bin/env bash
# v1.2.0 Box OAuth 2.0 連携（接続・フォルダ選択・テストCSV保存）を develop ブランチへ適用する。
# 使い方: bash scripts/apply-develop-v1.2.0.sh ~/ondotori-auto-archive ~/Downloads/ondotori-auto-archive-v1.2.0.zip
# 既存ファイルは zip 内の同名ファイルで上書きされ、新規ファイルが追加されます。
# 旧APIエントリポイント（v1.0.x の per-route 関数）だけは削除し、Functions を api/index.ts の1個に固定します。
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

# --- 旧APIエントリポイントの削除（Vercel Hobby の12関数上限対策・api/index.ts の1個に固定） ---
# v1.0.x 時代の api/session.ts, api/archive.ts, api/archive/run.ts, api/cron/monthly.ts, api/[...path].ts などは
# すでに api/index.ts → src/server/router.ts に統合済み。残っていると1ファイル=1関数として数えられ上限を超える。
while IFS= read -r -d '' f; do
  rel="${f#"$REPO"/}"
  if [ "$rel" = "api/index.ts" ]; then
    continue
  fi
  if git -C "$REPO" --literal-pathspecs ls-files --error-unmatch -- "$rel" >/dev/null 2>&1; then
    git -C "$REPO" --literal-pathspecs rm -f -q -- "$rel"
  else
    rm -f -- "$f"
  fi
  echo "delete legacy api: $rel"
done < <(find "$REPO/api" -type f -print0 2>/dev/null)
find "$REPO/api" -mindepth 1 -type d -empty -delete 2>/dev/null || true

# 二重の安全策: api/index.ts 以外の api/ を Vercel のデプロイ対象から外す
if [ ! -f "$REPO/.vercelignore" ]; then
  printf '%s\n' '# Serverless Functions を api/index.ts の1個だけにする（Vercel Hobby の12個上限対策）' 'api/*' '!api/index.ts' > "$REPO/.vercelignore"
fi

VERSION="$(node -p "require('$REPO/package.json').version")"
if [ "$VERSION" != "1.2.0" ]; then
  echo "ERROR: package.json の version が $VERSION です（1.2.0 を想定）。"
  exit 1
fi

for f in \
  src/server/lib/box/config.ts \
  src/server/lib/box/store.ts \
  src/server/lib/box/oauth.ts \
  src/server/lib/box/client.ts \
  src/server/routes/box.ts \
  src/views/BoxView.tsx \
  docs/BOX_INTEGRATION.md \
  scripts/fix-vercel-functions-v1.2.0.sh \
  scripts/vercel-preflight.mjs \
  scripts/vercel-output-audit.mjs \
  .github/workflows/functions-guard.yml \
  .vercelignore \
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

API_COUNT="$(find "$REPO/api" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.jsx' -o -name '*.mjs' -o -name '*.cjs' \) | wc -l | tr -d ' ')"
if [ "$API_COUNT" -gt 12 ]; then
  echo "ERROR: Serverless Functions が $API_COUNT 個あります（上限12）。scripts/fix-vercel-functions-v1.2.0.sh を実行してください。"
  exit 1
fi
if [ "$API_COUNT" -ne 1 ]; then
  echo "WARN: Serverless Functions が $API_COUNT 個です（api/index.ts の1個を想定）。scripts/fix-vercel-functions-v1.2.0.sh で整理できます。"
fi

grep -q 'vercel-preflight.mjs' "$REPO/vercel.json" || { echo "ERROR: vercel.json の buildCommand に preflight が入っていません。"; exit 1; }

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

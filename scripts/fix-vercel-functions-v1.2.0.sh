#!/usr/bin/env bash
# v1.2.0 デプロイ修正: Vercel Hobby の Serverless Functions 上限（12個）超過を解消する。
# 使い方: bash scripts/fix-vercel-functions-v1.2.0.sh ~/ondotori-auto-archive
#
# やること:
#   - api/ 配下の旧 API エントリポイント（v1.0.x の per-route 関数）を tracked / untracked を問わず削除し、
#     api/index.ts の 1 個だけにする（/api/* はすべて api/index.ts → src/server/router.ts が振り分ける）
#   - .vercelignore を用意し、api/* のうち api/index.ts 以外をデプロイ対象から除外する（二重の安全策）
#   - 検証（Functions が 1 個）してから develop に commit / push する
#
# やらないこと: src/ のコード・環境変数・vercel.json・既存データ・バージョン番号には触れない。
# main / backup-v1.0.0 ブランチも変更しない。
set -euo pipefail

REPO="${1:-$HOME/ondotori-auto-archive}"
EXPECTED_FUNCTIONS=1

if [ ! -d "$REPO/.git" ]; then
  echo "ERROR: $REPO は git リポジトリではありません。"
  exit 1
fi
cd "$REPO"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "develop" ]; then
  echo "ERROR: 現在のブランチは $BRANCH です。develop で実行してください（main / backup-v1.0.0 は変更しません）。"
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "ERROR: 未コミットの変更があります。先に commit または stash してください。"
  git status --short
  exit 1
fi

# 最新の origin/develop に合わせる（遅れている場合のみ早送り。分岐していれば中止）
git fetch origin develop
if git rev-parse --verify --quiet origin/develop >/dev/null; then
  if ! git diff --quiet HEAD origin/develop; then
    if git merge-base --is-ancestor HEAD origin/develop; then
      git merge --ff-only origin/develop
    else
      echo "ERROR: ローカルの develop が origin/develop と分岐しています。手動で整理してから再実行してください。"
      exit 1
    fi
  fi
fi

if [ ! -f api/index.ts ]; then
  echo "ERROR: api/index.ts がありません（単一関数の入口）。"
  exit 1
fi

# --- 1. api/index.ts 以外をすべて削除（tracked は git rm、untracked は rm） ---
CHANGED=0
while IFS= read -r -d '' f; do
  rel="${f#./}"
  if [ "$rel" = "api/index.ts" ]; then
    continue
  fi
  if git --literal-pathspecs ls-files --error-unmatch -- "$rel" >/dev/null 2>&1; then
    echo "delete (tracked): $rel"
    git --literal-pathspecs rm -f -q -- "$rel"
  else
    echo "delete (untracked): $rel"
    rm -f -- "$rel"
  fi
  CHANGED=1
done < <(find api -type f -print0 2>/dev/null)

# 空ディレクトリ（api/archive, api/cron, api/_lib など）を片付ける
find api -mindepth 1 -type d -empty -delete 2>/dev/null || true

# --- 2. .vercelignore（api/index.ts 以外の api/ をデプロイ対象から除外） ---
VERCELIGNORE_CONTENT='# Serverless Functions を api/index.ts の1個だけにする（Vercel Hobby の12個上限対策）
# api/ 配下に旧エントリポイントが残っていてもデプロイ対象に含めないための二重の安全策。
api/*
!api/index.ts'
if [ ! -f .vercelignore ]; then
  printf '%s\n' "$VERCELIGNORE_CONTENT" > .vercelignore
  echo "create: .vercelignore"
  CHANGED=1
elif ! grep -qx '!api/index.ts' .vercelignore; then
  printf '\n%s\n' "$VERCELIGNORE_CONTENT" >> .vercelignore
  echo "update: .vercelignore"
  CHANGED=1
fi

# --- 3. 検証（commit 前） ---
COUNT="$(find api -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.jsx' -o -name '*.mjs' -o -name '*.cjs' \) | wc -l | tr -d ' ')"
echo "api/ 配下のファイル: $(find api -type f | sort | tr '\n' ' ')"
echo "Serverless Functions: ${COUNT}個（上限12 / 目標 ${EXPECTED_FUNCTIONS}）"
if [ "$COUNT" -ne "$EXPECTED_FUNCTIONS" ]; then
  echo "ERROR: Functions が ${COUNT} 個あります。api/index.ts 以外が残っています。commit せずに中止しました。" >&2
  git status --short
  exit 1
fi

# --- 4. commit / push ---
if [ "$CHANGED" = "0" ] && [ -z "$(git status --porcelain -- api .vercelignore)" ]; then
  echo "変更はありません（すでに api/index.ts の1関数だけです）。"
  exit 0
fi

git add -A -- api .vercelignore
git commit -m "fix(develop): Vercel Hobby の12関数上限対策として旧APIエントリポイントを削除（Functions 1個・v1.2.0）"
git push origin develop

echo
echo "完了: develop の Serverless Functions は ${COUNT} 個（api/index.ts のみ）になりました。"
echo "main / backup-v1.0.0 は未変更です。Vercel で再デプロイし、Preview で Box 連携画面と /api/* を確認してください。"

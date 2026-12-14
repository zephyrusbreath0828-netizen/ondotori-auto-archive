#!/usr/bin/env bash
# GitHub の develop ブランチから旧APIファイルを確実に削除する。
# 使い方: bash purge-legacy-api.sh <リポジトリのパス>
# 削除のみを行う（新ファイルの配置は apply-develop-only.sh が担当）。
set -euo pipefail

REPO="${1:?第1引数にリポジトリのパスを指定してください}"
cd "$REPO"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "develop" ]; then
  echo "中止: 現在のブランチは '$BRANCH' です。develop で実行してください。" >&2
  exit 1
fi

git fetch origin develop
git reset --hard origin/develop

# --- 削除対象（明示）-------------------------------------------
LEGACY_FILES=(
  api/login.ts
  api/logout.ts
  api/session.ts
  api/devices.ts
  api/observations.ts
  api/test-connection.ts
  api/archive.ts
  api/archive/summary.ts
  api/archive/jobs.ts
  api/archive/rows.ts
  api/archive/run.ts
  api/archive/retry.ts
  api/cron/monthly.ts
  api/cron/resume.ts
  "api/[...path].ts"
)
LEGACY_DIRS=(api/_lib api/archive api/cron)

for f in "${LEGACY_FILES[@]}"; do
  if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then
    echo "delete: $f"
    git rm -f -- "$f"
  fi
done

for d in "${LEGACY_DIRS[@]}"; do
  if [ -d "$d" ]; then
    # 追跡ファイルが残っていれば削除、空ディレクトリは git 管理外なので放置
    if [ -n "$(git ls-files "$d")" ]; then
      echo "delete dir: $d"
      git rm -r -f -- "$d"
    fi
  fi
done

# --- 検証 ------------------------------------------------------
LEFT="$(git ls-files 'api/*.ts' 'api/**/*.ts' | grep -v '^api/index.ts$' || true)"
if [ -n "$LEFT" ]; then
  echo "中止: api/ に想定外のファイルが残っています:" >&2
  echo "$LEFT" >&2
  exit 1
fi

echo "--- 残った api/ ---"
git ls-files 'api/**' 'api/*' | sort || true
echo "Functions: $(git ls-files 'api/**' 'api/*' | grep -c '\.ts$' || true)"

git commit -m "chore(develop): remove legacy API entry points (single function router)"
git push origin develop
echo "完了: develop から旧APIを削除しました。main / backup-v1.0.0 は未変更です。"

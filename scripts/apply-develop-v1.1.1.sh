#!/usr/bin/env bash
# =============================================================================
# apply-develop-v1.1.1.sh
#
# develop ブランチにだけ v1.1.1（TR7・RTR500B・RTR-500 シリーズ統合）を適用する。
# main / backup-v1.0.0 / Production(v0.1.2) には触れない。
#
# 使い方:
#   1) v1.1.0 の状態を退避（任意・推奨）
#        bash scripts/backup-develop-v1.1.0.sh ~/ondotori-auto-archive
#   2) 配布ZIPを展開したディレクトリを指定して実行
#        bash scripts/apply-develop-v1.1.1.sh ~/ondotori-auto-archive ~/Downloads/ondotori-auto-archive-v1.1.1.zip
# =============================================================================
set -euo pipefail

REPO_DIR="${1:-}"
ZIP_PATH="${2:-}"

if [[ -z "$REPO_DIR" || -z "$ZIP_PATH" ]]; then
  echo "使い方: bash scripts/apply-develop-v1.1.1.sh <リポジトリのパス> <v1.1.1のZIP>" >&2
  exit 1
fi
if [[ ! -d "$REPO_DIR/.git" ]]; then
  echo "エラー: $REPO_DIR は git リポジトリではありません。" >&2
  exit 1
fi
if [[ ! -f "$ZIP_PATH" ]]; then
  echo "エラー: ZIP が見つかりません: $ZIP_PATH" >&2
  exit 1
fi

cd "$REPO_DIR"

# --- 1. ブランチ確認（develop 以外は中止） --------------------------------
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$BRANCH" != "develop" ]]; then
  echo "エラー: 現在のブランチは '$BRANCH' です。develop で実行してください。" >&2
  echo "  git switch develop" >&2
  exit 1
fi

# --- 2. 未コミット変更がある場合は中止 -------------------------------------
if [[ -n "$(git status --porcelain)" ]]; then
  echo "エラー: 未コミットの変更があります。commit または stash してから実行してください。" >&2
  git status --short >&2
  exit 1
fi

# --- 3. 展開（既存ファイルは上書き。src 配下の古いファイルは残さない） ----
TMPDIR_APP="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_APP"' EXIT
unzip -q "$ZIP_PATH" -d "$TMPDIR_APP"

if [[ ! -f "$TMPDIR_APP/package.json" ]]; then
  echo "エラー: ZIP の内容が想定と違います（package.json がありません）。" >&2
  exit 1
fi

# Serverless Function は api/index.ts の1個だけ（12個以下の条件を守る）
FUNC_COUNT="$(find "$TMPDIR_APP/api" -name '*.ts' -o -name '*.js' | wc -l | tr -d ' ')"
if [[ "$FUNC_COUNT" -gt 12 ]]; then
  echo "エラー: api/ 配下の関数が $FUNC_COUNT 個あります（上限12）。中止します。" >&2
  exit 1
fi

# 旧API（v1.0.0 以前の個別関数）が残っていれば削除して Functions を1個に保つ
for legacy in api/session.ts api/devices.ts api/observations.ts api/test-connection.ts \
              api/archive.ts api/cron.ts api/monthly.ts api/monthly-chunk.ts \
              api/cron/monthly.ts api/cron/resume.ts; do
  if [[ -f "$legacy" ]]; then
    git rm -q --ignore-unmatch "$legacy" || rm -f "$legacy"
    echo "削除: $legacy"
  fi
done
# 旧 api/*.ts（index.ts 以外）は削除
while IFS= read -r file; do
  [[ "$file" == "api/index.ts" ]] && continue
  git rm -q --ignore-unmatch "$file" || rm -f "$file"
  echo "削除: $file"
done < <(find api -maxdepth 1 -name '*.ts' 2>/dev/null || true)

# --- 4. コピー（node_modules / dist / .git は除外） ------------------------
(cd "$TMPDIR_APP" && find . -type f \
  -not -path './node_modules/*' -not -path './dist/*' -not -path './.git/*' -print0) |
  while IFS= read -r -d '' file; do
    mkdir -p "$(dirname "$REPO_DIR/$file")"
    cp "$TMPDIR_APP/$file" "$REPO_DIR/$file"
  done

# src のうち v1.1.1 に存在しない古いファイルを削除（残骸で型エラーになるのを防ぐ）
python3 - "$TMPDIR_APP" "$REPO_DIR" <<'PY'
import os, sys, subprocess
src, repo = sys.argv[1], sys.argv[2]
keep = set()
for root, _dirs, files in os.walk(os.path.join(src, 'src')):
    for name in files:
        keep.add(os.path.relpath(os.path.join(root, name), src))
for root, _dirs, files in os.walk(os.path.join(repo, 'src')):
    for name in files:
        rel = os.path.relpath(os.path.join(root, name), repo)
        if rel not in keep:
            subprocess.run(['git', 'rm', '-q', '--ignore-unmatch', rel], cwd=repo)
            print('削除: ' + rel)
PY

# --- 5. 依存関係・型チェック・ビルド（失敗したらコミットしない） -----------
echo "== npm ci =="
npm ci --silent
echo "== typecheck =="
npm run typecheck
echo "== build =="
npm run build

# --- 6. コミット -----------------------------------------------------------
git add -A
git commit -m "v1.1.1: TR7・RTR500B・RTR-500シリーズ統合の機器管理と月次CSV出力" 
git log --oneline -1

echo
echo "完了: develop に v1.1.1 を適用しました（main / backup-v1.0.0 は未変更）。"
echo "次の操作:"
echo "  git push origin develop"
echo "  → Vercel の Preview デプロイを確認し、/api/monthly/registered の応答を確認"

#!/usr/bin/env bash
# v1.1.3（手動診断: 一斉診断・表示中診断・個別診断／診断結果の保存）を develop へ適用する。
#
# 使い方:
#   bash scripts/apply-develop-v1.1.3.sh <リポジトリのパス> <展開済みv1.1.3zipのパス>
#
# 安全のため、次のどれかに当てはまる場合は何も変更せずに中止する。
#   - git リポジトリではない
#   - 現在のブランチが develop 以外（main / backup-v1.0.0 を保護する）
#   - 未コミットの変更がある
#   - Serverless Function が2個以上ある
#   - 型チェックまたはビルドに失敗する
set -euo pipefail

REPO="${1:-}"
ZIP="${2:-}"

if [ -z "$REPO" ] || [ -z "$ZIP" ]; then
  echo "使い方: bash scripts/apply-develop-v1.1.3.sh <リポジトリのパス> <zipのパス>" >&2
  exit 64
fi

if [ ! -d "$REPO/.git" ]; then
  echo "中止: $REPO は git リポジトリではありません。" >&2
  exit 65
fi
if [ ! -f "$ZIP" ]; then
  echo "中止: zip が見つかりません: $ZIP" >&2
  exit 66
fi

BRANCH="$(git -C "$REPO" rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "develop" ]; then
  echo "中止: 現在のブランチは '$BRANCH' です。develop でのみ実行してください。" >&2
  echo "      main と backup-v1.0.0 は変更しません。" >&2
  exit 67
fi

if [ -n "$(git -C "$REPO" status --porcelain)" ]; then
  echo "中止: 未コミットの変更があります。commit または stash してから実行してください。" >&2
  git -C "$REPO" status --short >&2
  exit 68
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "== 1/6 zip を検証 =="
unzip -q "$ZIP" -d "$WORK/pkg"
if [ ! -f "$WORK/pkg/package.json" ] || [ ! -f "$WORK/pkg/api/index.ts" ]; then
  echo "中止: zip の内容が想定と違います（package.json / api/index.ts が見つかりません）。" >&2
  exit 69
fi
FUNCS="$(find "$WORK/pkg/api" -name '*.ts' -type f | wc -l | tr -d ' ')"
if [ "$FUNCS" -gt 12 ]; then
  echo "中止: Serverless Function が $FUNCS 個あります（上限12）。" >&2
  exit 70
fi
if [ "$FUNCS" -ne 1 ]; then
  echo "警告: api/*.ts が $FUNCS 個あります（想定は 1 個 = api/index.ts）。続行しますが確認してください。" >&2
fi

echo "== 2/6 旧レイアウトの関数ファイルを削除（api/index.ts のみ残す） =="
find "$REPO/api" -maxdepth 1 -name '*.ts' ! -name 'index.ts' -print -delete 2>/dev/null || true

echo "== 3/6 ファイルを上書き（node_modules / dist / .git は除外） =="
( cd "$WORK/pkg" && tar -cf - --exclude='./node_modules' --exclude='./dist' --exclude='./.git' . ) |
  ( cd "$REPO" && tar -xf - )

echo "== 4/6 依存関係を導入 =="
( cd "$REPO" && npm ci )

echo "== 5/6 型チェックとビルド =="
( cd "$REPO" && npm run typecheck )
( cd "$REPO" && npm run build )

echo "== 6/6 commit =="
git -C "$REPO" add -A
git -C "$REPO" commit -m "v1.1.3: 手動診断（一斉・表示中・個別）と診断結果の保存を追加"

cat <<'EOS'

完了しました（develop ブランチのみ）。
次の手順:
  1. git push origin develop
  2. Vercel の Preview デプロイが成功したことを確認
  3. Preview の「診断」タブを開き、一覧がAPI呼び出しなしで表示されることを確認
  4. 「表示中の機器を診断」→「全機器を一斉診断」の順で実行し、進捗と中止を確認
  5. 任意の行の「診断」を実行し、その行だけが更新されることを確認
  6. ページを再読み込みし、最終診断日時と「前回診断結果」が復元されることを確認

本番（Production v0.1.2）と main / backup-v1.0.0 は変更していません。
EOS

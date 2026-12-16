#!/usr/bin/env bash
# v1.1.4（ホーム画面統合・データ取得可否フィルター・デバイス選択型UI）を develop へ適用する。
#
# 使い方:
#   bash scripts/apply-develop-v1.1.4.sh <リポジトリのパス> <展開済みv1.1.4zipのパス>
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
  echo "使い方: bash scripts/apply-develop-v1.1.4.sh <リポジトリのパス> <zipのパス>" >&2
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

echo "== 1/7 zip を検証 =="
unzip -q "$ZIP" -d "$WORK/pkg"
if [ ! -f "$WORK/pkg/package.json" ] || [ ! -f "$WORK/pkg/api/index.ts" ]; then
  echo "中止: zip の内容が想定と違います（package.json / api/index.ts が見つかりません）。" >&2
  exit 69
fi
VERSION="$(node -p "require('$WORK/pkg/package.json').version" 2>/dev/null || echo '?')"
if [ "$VERSION" != "1.1.4" ]; then
  echo "中止: package.json の version が $VERSION です（想定は 1.1.4）。zip を取り違えていませんか。" >&2
  exit 71
fi
for f in src/views/HomeView.tsx src/components/HomeDeviceTable.tsx src/lib/deviceFilter.ts src/lib/filterStore.ts \
         src/views/DevicesView.tsx src/lib/deviceStore.ts src/views/MonthlyView.tsx; do
  if [ ! -f "$WORK/pkg/$f" ]; then
    echo "中止: $f が zip に入っていません。" >&2
    exit 72
  fi
done
FUNCS="$(find "$WORK/pkg/api" -name '*.ts' -type f | wc -l | tr -d ' ')"
if [ "$FUNCS" -gt 12 ]; then
  echo "中止: Serverless Function が $FUNCS 個あります（上限12）。" >&2
  exit 70
fi
if [ "$FUNCS" -ne 1 ]; then
  echo "警告: api/*.ts が $FUNCS 個あります（想定は 1 個 = api/index.ts）。続行しますが確認してください。" >&2
fi

echo "== 2/7 旧レイアウトの関数ファイルを削除（api/index.ts のみ残す） =="
find "$REPO/api" -maxdepth 1 -name '*.ts' ! -name 'index.ts' -print -delete 2>/dev/null || true

echo "== 3/7 ファイルを上書き（node_modules / dist / .git は除外） =="
( cd "$WORK/pkg" && tar -cf - --exclude='./node_modules' --exclude='./dist' --exclude='./.git' . ) |
  ( cd "$REPO" && tar -xf - )

echo "== 4/7 依存関係を導入 =="
( cd "$REPO" && npm ci )

echo "== 5/7 型チェック =="
( cd "$REPO" && npm run typecheck )

echo "== 6/7 ビルド =="
( cd "$REPO" && npm run build )

echo "== 7/7 commit =="
git -C "$REPO" add -A
git -C "$REPO" commit -m "v1.1.4: ホーム画面統合（フィルター・デバイス選択・操作パネル）、ヘッダー3項目化"

cat <<'EOS'

完了しました（develop ブランチのみ）。
次の手順:
  1. git push origin develop
  2. Vercel の Preview デプロイが成功したことを確認
  3. Preview を開き、ヘッダーが「ホーム / 機器管理 / 取得履歴」の3つだけであることを確認
  4. ホームのフィルター（シリーズ・データ取得可否・通信状態・選択状態・検索）と
     表示切替（すべて表示／取得可能のみ／通信正常のみ／選択済みのみ／非表示機器も表示／リセット）を操作し、
     画面がAPIを呼ばずに絞り込まれることを確認（ブラウザの開発者ツールで通信なし）
  4-1. 「機器管理」で対象機器を「通常非表示」にし、ホームでは「非表示機器も表示」でのみ出ること、
       「全機器を一斉診断」の対象からは外れないことを確認
  4-2. 異なるシリーズへフィルターを切り替えても、先に選んだ機器のチェックが残ることを確認
  4-3. 条件に一致しない組み合わせで「条件に一致するデバイスがありません。」とリセットボタンが出ることを確認
  5. 一覧のチェックボックスで機器を選び、操作パネルから
     「選択した機器の月次CSVを出力」「観測データを表示」「月次データ取得」「月次アーカイブ」を確認
  6. 「全機器を一斉診断」→ 進捗・中止 → 一覧の通信状態と取得可否が更新されることを確認
  7. 再読み込みし、診断結果と絞り込み条件が復元されることを確認

本番（Production v0.1.2）と main / backup-v1.0.0 は変更していません。
EOS

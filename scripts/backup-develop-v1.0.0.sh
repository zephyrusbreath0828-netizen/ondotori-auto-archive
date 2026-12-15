#!/usr/bin/env bash
# v1.1.0 の作業前に develop の現状（v1.0.0 開発コード）をバックアップする。
# 使い方: bash backup-develop-v1.0.0.sh <リポジトリのパス>
set -euo pipefail
REPO="${1:?第1引数にリポジトリのパスを指定してください}"
cd "$REPO"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
echo "現在のブランチ: $BRANCH"
git fetch origin

if git show-ref --verify --quiet refs/heads/backup-develop-v1.0.0; then
  echo "backup-develop-v1.0.0 は既に存在します（作成済みのためスキップ）。"
else
  git branch backup-develop-v1.0.0 origin/develop
  echo "ローカルに backup-develop-v1.0.0 を作成しました。"
fi

git push origin backup-develop-v1.0.0
echo "完了: GitHub に backup-develop-v1.0.0 を保存しました。main / backup-v1.0.0 は未変更です。"

#!/usr/bin/env bash
# v1.1.0 のコードを退避ブランチに残す（main / backup-v1.0.0 には触れない）
# 使い方: bash backup-develop-v1.1.0.sh <リポジトリのパス>
set -euo pipefail

REPO="${1:?第1引数にリポジトリのパスを指定してください}"
cd "$REPO"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "develop" ]; then
  echo "中止: 現在のブランチは '$BRANCH' です。develop で実行してください。" >&2
  exit 1
fi

git fetch origin develop
git checkout -B backup-develop-v1.1.0 origin/develop
git push -u origin backup-develop-v1.1.0

git checkout develop
echo "完了: backup-develop-v1.1.0 に v1.1.0 のコードを退避しました（develop に戻りました）。"

#!/usr/bin/env bash
# Vercel Hobby の Serverless Functions 上限（12 個）を、どのブランチでも二度と超えないようにする修正。
#
# 使い方:
#   bash scripts/fix-vercel-functions-v1.2.0.sh <リポジトリのパス>                 … 現在のブランチだけ修正
#   bash scripts/fix-vercel-functions-v1.2.0.sh <リポジトリのパス> --branch main  … 指定したブランチを修正
#   bash scripts/fix-vercel-functions-v1.2.0.sh <リポジトリのパス> --all-branches … リモートの全ブランチを点検し、必要なブランチを修正
#   bash scripts/fix-vercel-functions-v1.2.0.sh <リポジトリのパス> --report       … 変更せず、ブランチごとの関数数だけ表示
#
# やること（1 ブランチに対して）:
#   1. api/index.ts 以外の「旧 API エントリポイント」を tracked / untracked を問わず削除（Vite では 1 ファイル = 1 関数）
#   2. .vercelignore（api/* を除外、!api/index.ts で許可）を用意
#   3. scripts/vercel-preflight.mjs を用意し、vercel.json の buildCommand を
#      「node scripts/vercel-preflight.mjs && npm run build」に変更（Vercel のビルド時に毎回、余分な api ファイルを削除して 1 個に固定）
#   4. .github/workflows/functions-guard.yml を用意（push のたびに api/ が 1 個かを検査して赤くする見張り）
#   5. 検証してから commit して push。--all-branches では各ブランチの修正前に backup ブランチを作成する
#
# やらないこと: src/ のコード・環境変数・v1.2.0 のバージョン番号・Box 連携・既存データには触れない。
set -euo pipefail

REPO="${1:-$HOME/ondotori-auto-archive}"
shift || true
MODE="current"
TARGET_BRANCH=""
while [ $# -gt 0 ]; do
  case "$1" in
    --branch)
      MODE="branch"; TARGET_BRANCH="${2:-}"; shift 2 ;;
    --all-branches)
      MODE="all"; shift ;;
    --report)
      MODE="report"; shift ;;
    *)
      echo "ERROR: 不明な引数: $1" >&2; exit 1 ;;
  esac
done

if [ ! -d "$REPO/.git" ]; then
  echo "ERROR: $REPO は git リポジトリではありません。"
  exit 1
fi
cd "$REPO"
git fetch origin --prune --quiet

VERCELIGNORE_CONTENT='# Serverless Functions を api/index.ts の1個だけにする（Vercel Hobby の12個上限対策）
# api/ 配下に旧エントリポイントが残っていてもデプロイ対象に含めないための二重の安全策。
api/*
!api/index.ts'

PREFLIGHT_SCRIPT="$(cat <<'PREFLIGHT_EOF'
#!/usr/bin/env node
/**
 * Vercel Hobby の Serverless Functions 上限（12 個/デプロイ）対策の最終防衛線。
 * node scripts/vercel-preflight.mjs         … api/index.ts 以外を削除して 1 個に固定（Vercel の buildCommand 用）
 * node scripts/vercel-preflight.mjs --check … 削除せず検査のみ（CI / 手元用）
 */
import { existsSync, readdirSync, rmdirSync, statSync, unlinkSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const API_DIR = path.join(ROOT, 'api');
const ENTRY = 'index.ts';
const CHECK_ONLY = process.argv.includes('--check');

function listFiles(dir, base = dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

function removeEmptyDirs(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) removeEmptyDirs(full);
  }
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    /* 削除できない場合は無視 */
  }
}

if (!existsSync(path.join(API_DIR, ENTRY))) {
  console.error('[vercel-preflight] ERROR: api/' + ENTRY + ' がありません（単一関数の入口）。');
  process.exit(1);
}

const before = listFiles(API_DIR);
const extra = before.filter((file) => file !== ENTRY);

if (CHECK_ONLY) {
  console.log('[vercel-preflight] Serverless Functions: api/' + ENTRY + ' 1 個 + 余分 ' + extra.length + ' 個');
  if (extra.length > 0) {
    console.error('[vercel-preflight] ERROR: api/index.ts 以外のファイルが残っています（Vercel では 1 ファイル = 1 関数）:');
    for (const file of extra) console.error('  - api/' + file);
    process.exit(1);
  }
  process.exit(0);
}

for (const file of extra) {
  unlinkSync(path.join(API_DIR, file));
  console.log('[vercel-preflight] removed legacy api entry: api/' + file);
}
removeEmptyDirs(API_DIR);

const after = listFiles(API_DIR);
if (after.length !== 1 || after[0] !== ENTRY) {
  console.error('[vercel-preflight] ERROR: 想定外の api/ の状態です: ' + (after.join(', ') || '（空）'));
  process.exit(1);
}

try {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const keys = Object.keys(config.functions ?? {});
  const unexpected = keys.filter((key) => key !== 'api/index.ts');
  if (unexpected.length > 0) console.error('[vercel-preflight] WARN: vercel.json の functions に api/index.ts 以外があります: ' + unexpected.join(', '));
} catch {
  /* vercel.json が読めない場合は Vercel 側で検証される */
}

console.log('[vercel-preflight] Serverless Functions: 1 (api/index.ts のみ) — OK');
PREFLIGHT_EOF
)"

WORKFLOW_CONTENT='name: functions-guard

# Vercel Hobby の Serverless Functions 上限（12 個）対策の見張り。
# api/ に api/index.ts 以外のファイルが入ると失敗する（Vercel では 1 ファイル = 1 関数）。
on:
  push:
  pull_request:

permissions:
  contents: read

jobs:
  guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - name: Count Vercel Serverless Functions
        run: node scripts/vercel-preflight.mjs --check'

# リモートブランチごとの関数数（api/ 配下のファイル数）を数える。$1 = ref
count_api() {
  git ls-tree -r --name-only "$1" -- api 2>/dev/null | grep -v '/$' | wc -l | tr -d ' '
}
has_extra_api() {
  [ "$(git ls-tree -r --name-only "$1" -- api 2>/dev/null | grep -v '^api/index\.ts$' | wc -l | tr -d ' ')" != "0" ]
}
branch_needs_fix() {
  local ref="$1"
  has_extra_api "$ref" && return 0
  git cat-file -e "$ref:.vercelignore" 2>/dev/null || return 0
  git cat-file -e "$ref:scripts/vercel-preflight.mjs" 2>/dev/null || return 0
  git show "$ref:vercel.json" 2>/dev/null | grep -q 'vercel-preflight.mjs' || return 0
  return 1
}

# ---------------------------------------------------------------- report
if [ "$MODE" = "report" ]; then
  echo "リポジトリ: $(pwd)"
  echo "origin    : $(git remote get-url origin 2>/dev/null || echo '（なし）')"
  echo "現在のブランチ: $(git rev-parse --abbrev-ref HEAD)"
  echo "ローカルの最新コミット: $(git log --oneline -1 2>/dev/null || echo '（なし）')"
  echo
  printf '%-34s %-8s %-10s %-10s %s\n' "リモートブランチ" "api数" "vercelignore" "preflight" "判定"
  git for-each-ref --format='%(refname:lstrip=3)' refs/remotes/origin | grep -v '^HEAD$' | while IFS= read -r b; do
    ref="refs/remotes/origin/$b"
    n="$(count_api "$ref")"
    ig="$(git cat-file -e "$ref:.vercelignore" 2>/dev/null && echo yes || echo no)"
    pf="$(git show "$ref:vercel.json" 2>/dev/null | grep -q 'vercel-preflight.mjs' && echo yes || echo no)"
    if has_extra_api "$ref"; then verdict="要修正（上限超過の恐れ）"; elif [ "$ig" = "no" ] || [ "$pf" = "no" ]; then verdict="補強推奨"; else verdict="OK"; fi
    printf '%-34s %-8s %-10s %-10s %s\n' "$b" "$n" "$ig" "$pf" "$verdict"
  done
  echo
  echo "※ api数 は api/ 配下のファイル数 = Vercel が数えるこのプロジェクトの Serverless Functions 数（Vite は 1 ファイル = 1 関数）。"
  echo "※ 1 より多いブランチが Vercel のデプロイ対象（Production Branch / Preview）なら、それが今回のエラー原因です。"
  exit 0
fi

# ------------------------------------------------ 1 ブランチを修正する（$1 = 作業ディレクトリ）
apply_cleanup() {
  local dir="$1"
  (
    cd "$dir"
    if [ ! -f api/index.ts ]; then
      echo "ERROR: api/index.ts がありません。中止します。"
      exit 1
    fi

    # 1. api/index.ts 以外を削除（tracked は git rm、untracked は rm）
    while IFS= read -r -d '' f; do
      rel="${f#./}"
      [ "$rel" = "api/index.ts" ] && continue
      if git --literal-pathspecs ls-files --error-unmatch -- "$rel" >/dev/null 2>&1; then
        echo "delete (tracked): $rel"
        git --literal-pathspecs rm -f -q -- "$rel"
      else
        echo "delete (untracked): $rel"
        rm -f -- "$rel"
      fi
    done < <(find api -type f -print0 2>/dev/null)
    find api -mindepth 1 -type d -empty -delete 2>/dev/null || true

    # 2. .vercelignore
    if [ ! -f .vercelignore ] || ! grep -qx '!api/index.ts' .vercelignore; then
      printf '%s\n' "$VERCELIGNORE_CONTENT" > .vercelignore
      echo "write: .vercelignore"
    fi

    # 3. buildCommand に preflight を組み込む（毎回のビルドで余分な api ファイルを削除してから関数化）
    if ! grep -q 'vercel-preflight.mjs' vercel.json; then
      # sed の置換文字列では & は「一致した文字列」に化けるため \& とエスケープする
      sed -i 's#"buildCommand": "npm run build"#"buildCommand": "node scripts/vercel-preflight.mjs \&\& npm run build"#' vercel.json
      grep -q 'vercel-preflight.mjs' vercel.json || { echo "ERROR: vercel.json の buildCommand を書き換えられませんでした。"; exit 1; }
      echo "update: vercel.json (buildCommand)"
    fi

    # 4. preflight スクリプト / 見張りワークフロー
    mkdir -p scripts .github/workflows
    printf '%s\n' "$PREFLIGHT_SCRIPT" > scripts/vercel-preflight.mjs
    chmod +x scripts/vercel-preflight.mjs
    printf '%s\n' "$WORKFLOW_CONTENT" > .github/workflows/functions-guard.yml
    echo "write: scripts/vercel-preflight.mjs, .github/workflows/functions-guard.yml"

    # 5. 検証（commit 前）
    local count
    count="$( (find api -type f | grep -v '^api/index\.ts$' || true) | wc -l | tr -d ' ')"
    echo "api/ のファイル: $(find api -type f | sort | tr '\n' ' ')"
    if [ "$count" != "0" ]; then
      echo "ERROR: api/index.ts 以外が残っています（${count}個）。commit しません。"
      exit 1
    fi
    echo "Serverless Functions: 1個（api/index.ts のみ / 上限12）"
  )
}

commit_if_changed() {
  local msg="$1"
  if [ -n "$(git status --porcelain)" ]; then
    git add -A -- api .vercelignore vercel.json scripts/vercel-preflight.mjs .github/workflows/functions-guard.yml
    git commit -q -m "$msg"
    return 0
  fi
  return 1
}

# ---------------------------------------------------------------- current
if [ "$MODE" = "current" ]; then
  BRANCH="$(git rev-parse --abbrev-ref HEAD)"
  if [ "$BRANCH" = "HEAD" ]; then echo "ERROR: detached HEAD です。ブランチをチェックアウトしてください。"; exit 1; fi
  if [ -n "$(git status --porcelain)" ]; then echo "ERROR: 未コミットの変更があります。先に commit または stash してください。"; git status --short; exit 1; fi
  if git rev-parse --verify --quiet "origin/$BRANCH" >/dev/null; then
    git merge --ff-only "origin/$BRANCH" >/dev/null 2>&1 || { echo "ERROR: origin/$BRANCH と分岐しています。手動で整理してから再実行してください。"; exit 1; }
  fi
  echo "対象ブランチ: $BRANCH"
  apply_cleanup "$(pwd)"
  if commit_if_changed "fix(v1.2.0): Vercel Hobby 上限対策（api/index.ts の1関数に固定・build時preflight・見張りワークフロー）"; then
    git push origin "$BRANCH"
    echo "完了: $BRANCH に push しました。"
  else
    echo "変更はありません（すでに 1 関数 + preflight 済み）。"
  fi
  exit 0
fi

# ------------------------------------------------ --branch / --all-branches
TMPROOT="$(mktemp -d)"
cleanup_tmp() {
  (git -C "$REPO" worktree list --porcelain 2>/dev/null | awk '/^worktree /{print substr($0,10)}' | grep "$TMPROOT" || true) | while read -r w; do git -C "$REPO" worktree remove --force "$w" 2>/dev/null || true; done || true
  rm -rf "$TMPROOT" || true
}
trap cleanup_tmp EXIT

fix_remote_branch() {
  local b="$1"
  local ref="refs/remotes/origin/$b"
  local dir="$TMPROOT/$b"
  local ts; ts="$(date +%Y%m%d-%H%M%S)"
  local safe="${b//\//-}"

  echo
  echo "=== $b（apiファイル $(count_api "$ref") 個） ==="
  if ! branch_needs_fix "$ref"; then
    echo "変更不要（api 1個・.vercelignore あり・preflight あり）"
    return 0
  fi

  # 変更前の状態を残す（backup ブランチ）
  git branch -f "backup/pre-fix-functions-$ts-$safe" "$ref"
  git push origin "backup/pre-fix-functions-$ts-$safe" --quiet
  echo "backup: backup/pre-fix-functions-$ts-$safe"

  mkdir -p "$(dirname "$dir")"
  git worktree add -q -B "fix-functions/$safe" "$dir" "$ref"
  (
    cd "$dir"
    git config user.name >/dev/null 2>&1 || git config user.name "$(git -C "$REPO" config user.name 2>/dev/null || echo 'ondotori-fix')"
    git config user.email >/dev/null 2>&1 || git config user.email "$(git -C "$REPO" config user.email 2>/dev/null || echo 'ondotori-fix@localhost')"
    apply_cleanup "$(pwd)"
    if commit_if_changed "fix(v1.2.0): Vercel Hobby 上限対策（api/index.ts の1関数に固定・build時preflight・見張りワークフロー）"; then
      echo "commit: $(git log --oneline -1)"
    fi
  )
  git -C "$dir" push origin "HEAD:refs/heads/$b"
  git worktree remove --force "$dir"
  echo "push: origin/$b を更新しました（Functions 1個）"
}

if [ "$MODE" = "branch" ]; then
  if [ -z "$TARGET_BRANCH" ]; then echo "ERROR: --branch の後にブランチ名を指定してください。"; exit 1; fi
  git fetch origin "$TARGET_BRANCH" --quiet
  fix_remote_branch "$TARGET_BRANCH"
  exit 0
fi

# --all-branches
CHANGED=0
for b in $(git for-each-ref --format='%(refname:lstrip=3)' refs/remotes/origin | grep -v '^HEAD$' | grep -v '^backup/'); do
  ref="refs/remotes/origin/$b"
  if [ "$(count_api "$ref")" -gt 0 ] || branch_needs_fix "$ref"; then
    fix_remote_branch "$b"
    CHANGED=1
  fi
done
if [ "$CHANGED" = "0" ]; then echo "全ブランチが OK でした（変更なし）。"; fi
echo
echo "完了。Vercel の Project Settings → Git → Production Branch がどのブランチか確認し、そのブランチを再デプロイしてください。"
echo "（どのブランチがデプロイ対象かは bash scripts/fix-vercel-functions-v1.2.0.sh <パス> --report でも一覧できます）"

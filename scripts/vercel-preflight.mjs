#!/usr/bin/env node
/**
 * Vercel Hobby の Serverless Functions 上限（12 個/デプロイ）対策の最終防衛線。
 *
 * - Vercel は Vite プロジェクトでは api/ 配下のファイル 1 つを 1 つの Serverless Function として数える
 *   （ネストした api/archive/run.ts なども 1 個ずつ）。
 * - このアプリは /api/* のすべてを api/index.ts → src/server/router.ts で処理する単一関数構成。
 *   そのため api/ に api/index.ts 以外のファイルが残っている状態は「不要な函数」であり、
 *   過去のブランチから復活すると 12 個上限を超えてデプロイが失敗する。
 *
 * 使い方:
 *   node scripts/vercel-preflight.mjs          … api/index.ts 以外を削除してから件数を検証（Vercel の buildCommand 用）
 *   node scripts/vercel-preflight.mjs --check  … 削除せず件数のみ検証（CI / 手元の確認用）
 *
 * 終了コード: 0 = 1 個（api/index.ts のみ）で正常 / 1 = 異常（api/index.ts が無い・削除後も 1 個でない等）
 */
import { existsSync, readdirSync, rmdirSync, statSync, unlinkSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const API_DIR = path.join(ROOT, 'api');
const ENTRY = 'index.ts';
const CHECK_ONLY = process.argv.includes('--check');

/** api/ 配下のファイルを相対パス（/ 区切り）で列挙する */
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

/** 空ディレクトリを下から片付ける */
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

const entryPath = path.join(API_DIR, ENTRY);
if (!existsSync(entryPath)) {
  console.error(`[vercel-preflight] ERROR: api/${ENTRY} がありません（単一関数の入口）。`);
  process.exit(1);
}

const before = listFiles(API_DIR);
const extra = before.filter((file) => file !== ENTRY);

if (CHECK_ONLY) {
  console.log(`[vercel-preflight] Serverless Functions: api/${ENTRY} 1 個 + 余分 ${extra.length} 個`);
  if (extra.length > 0) {
    console.error('[vercel-preflight] ERROR: api/index.ts 以外のファイルが残っています（Vercel では 1 ファイル = 1 関数として数えられます）:');
    for (const file of extra) console.error(`  - api/${file}`);
    console.error('対処: bash scripts/fix-vercel-functions-v1.2.0.sh を実行するか、node scripts/vercel-preflight.mjs で削除してください。');
    process.exit(1);
  }
  process.exit(0);
}

for (const file of extra) {
  unlinkSync(path.join(API_DIR, file));
  console.log(`[vercel-preflight] removed legacy api entry: api/${file}`);
}
removeEmptyDirs(API_DIR);

const after = listFiles(API_DIR);
if (after.length !== 1 || after[0] !== ENTRY) {
  console.error(`[vercel-preflight] ERROR: 想定外の api/ の状態です: ${after.join(', ') || '（空）'}`);
  process.exit(1);
}

// vercel.json の functions 指定が api/index.ts だけであることも確認する（余分な関数設定の混入防止）
try {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const keys = Object.keys(config.functions ?? {});
  const unexpected = keys.filter((key) => key !== 'api/index.ts');
  if (unexpected.length > 0) {
    console.error(`[vercel-preflight] WARN: vercel.json の functions に api/index.ts 以外があります: ${unexpected.join(', ')}`);
  }
} catch {
  /* vercel.json が読めない場合は Vercel 側で検証される */
}

console.log('[vercel-preflight] Serverless Functions: 1 (api/index.ts のみ) — OK');

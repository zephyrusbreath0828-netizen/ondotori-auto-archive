#!/usr/bin/env node
/**
 * Serverless Functions の数（api/ のファイル数）を確認するための検査スクリプト。
 * ファイルの削除・書き換えは一切行わない（検査のみ）。
 *
 * - Vercel は Vite プロジェクトでは api/ 配下のファイル 1 つを 1 つの Serverless Function として数える
 *   （Hobby プランの上限は 12 個/デプロイ）。
 * - このアプリの関数は api/index.ts の 1 個だけ。api/ にそれ以外のファイルが残っているのは
 *   古い版（v1.0.x など）の API ファイルが GitHub リポジトリに残っているためで、
 *   デプロイ前に GitHub 上から削除する必要がある。
 *
 * 使い方:
 *   node scripts/vercel-preflight.mjs           … 確認のみ
 *   node scripts/vercel-preflight.mjs --check   … 同じ（CI / GitHub Actions 用の別名）
 *
 * 終了コード: 0 = api/index.ts のみで正常 / 1 = 余分なファイルがある・api/index.ts が無い
 */
import { existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const API_DIR = path.join(ROOT, 'api');
const ENTRY = 'index.ts';
const FUNCTION_EXT = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx'];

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

if (!existsSync(path.join(API_DIR, ENTRY))) {
  console.error(`[vercel-preflight] ERROR: api/${ENTRY} がありません（唯一の関数の入口）。`);
  process.exit(1);
}

const files = listFiles(API_DIR);
const isFunction = (file) => FUNCTION_EXT.some((ext) => file.endsWith(ext)) && !file.split('/').some((part) => part.startsWith('_'));
const functions = files.filter(isFunction);
const extra = functions.filter((file) => file !== ENTRY);
const nonFunction = files.filter((file) => !isFunction(file));

console.log(`[vercel-preflight] api/ のファイル ${files.length} 個 / Serverless Functions: ${functions.length} 個（api/${ENTRY} 1 個 + 余分 ${extra.length} 個）`);
if (nonFunction.length > 0) console.log(`[vercel-preflight] 参考（_ 始まり等のため関数になりません）: ${nonFunction.join(', ')}`);

// vercel.json の functions 指定が api/index.ts だけであることも確認する
try {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const keys = Object.keys(config.functions ?? {});
  const unexpected = keys.filter((key) => key !== 'api/index.ts');
  if (unexpected.length > 0) console.error(`[vercel-preflight] WARN: vercel.json の functions に api/index.ts 以外があります: ${unexpected.join(', ')}`);
  if (keys.length === 0) console.error('[vercel-preflight] WARN: vercel.json の functions に api/index.ts の指定がありません。');
} catch {
  console.error('[vercel-preflight] WARN: vercel.json を読み込めませんでした。');
}

if (extra.length > 0) {
  console.error('[vercel-preflight] ERROR: api/index.ts 以外のファイルが GitHub リポジトリに残っています（Vercel では 1 ファイル = 1 関数として数えられ、上限 12 個を超える原因になります）:');
  for (const file of extra) console.error(`  - api/${file}`);
  console.error('対処: GitHub のリポジトリで api フォルダ内の上記ファイルを削除してください（api/index.ts だけを残す）。');
  process.exit(1);
}

console.log('[vercel-preflight] Serverless Functions: 1 (api/index.ts のみ) — OK');

#!/usr/bin/env node
/**
 * ビルド出力（.vercel/output/functions）を走査して、実際に生成された Serverless Functions を一覧化する。
 *
 * 使い方:
 *   vercel build                      … Vercel のビルドと同じ出力（.vercel/output）を作る（要: Vercel ログイン）
 *   node scripts/vercel-output-audit.mjs           … カレントの .vercel/output を監査
 *   node scripts/vercel-output-audit.mjs <プロジェクトのパス>
 *
 * 判定: 12 個以下 = OK（Hobby の上限）。10 個超〜12 個は警告、13 個以上は失敗（exit 1）。
 * 各関数の生成元は `.vercel/output/functions/<path>.func` → `<path>` からリポジトリ内のソースを逆引きして表示する。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
const FUNCTIONS_DIR = path.join(ROOT, '.vercel', 'output', 'functions');
const HOBBY_LIMIT = 12;
const TARGET = 10;

if (!existsSync(FUNCTIONS_DIR)) {
  console.error(`[vercel-output-audit] ${FUNCTIONS_DIR} がありません。先に Vercel のビルド（vercel build）を実行してください。`);
  process.exit(2);
}

/** ディレクトリを再帰的に歩いて *.func ディレクトリを集める */
function findFuncDirs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (!statSync(full).isDirectory()) continue;
    if (name.endsWith('.func')) out.push(full);
    else out.push(...findFuncDirs(full));
  }
  return out;
}

/** `.func` のパスから、ソースファイルの候補（api/xxx.ts など）を逆引きする */
function resolveSource(relFuncPath) {
  const base = relFuncPath.replace(/\.func$/, '');
  const candidates = [
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.cjs`,
    `${base}/index.ts`,
    `${base}/index.js`,
  ];
  for (const candidate of candidates) {
    const full = path.join(ROOT, candidate);
    if (existsSync(full)) return candidate;
  }
  return '（api/ 以外のフレームワークが生成）';
}

const funcDirs = findFuncDirs(FUNCTIONS_DIR).sort();

console.log(`[vercel-output-audit] プロジェクト: ${ROOT}`);
console.log(`[vercel-output-audit] ビルド出力: ${path.relative(ROOT, FUNCTIONS_DIR) || '.vercel/output/functions'}`);
console.log('');
console.log('No | Serverless Function（ビルド出力） | 生成元ソース | runtime | handler | ファイル数');
console.log('---|------------------------------------|--------------|---------|---------|-----------');
let index = 0;
for (const dir of funcDirs) {
  index += 1;
  const rel = path.relative(FUNCTIONS_DIR, dir).split(path.sep).join('/');
  let vc = {};
  try {
    vc = JSON.parse(readFileSync(path.join(dir, '.vc-config.json'), 'utf8'));
  } catch {
    /* .vc-config.json が無い場合は空のまま */
  }
  let fileCount = 0;
  const countFiles = (d) => {
    for (const n of readdirSync(d)) {
      const f = path.join(d, n);
      if (statSync(f).isDirectory()) countFiles(f);
      else fileCount += 1;
    }
  };
  countFiles(dir);
  console.log(
    `${String(index).padStart(2, ' ')} | ${rel} | ${resolveSource(rel)} | ${vc.runtime ?? '-'} | ${vc.handler ?? '-'} | ${fileCount}`,
  );
}
console.log('');
console.log(`[vercel-output-audit] 実際に生成された Serverless Functions: ${funcDirs.length} 個（Hobby 上限 ${HOBBY_LIMIT} 個 / 目標 ${TARGET} 個以下）`);

if (funcDirs.length > HOBBY_LIMIT) {
  console.error(`[vercel-output-audit] ERROR: ${funcDirs.length} 個で上限 ${HOBBY_LIMIT} 個を超えています。api/ に余分なファイルが残っていないか確認してください。`);
  process.exit(1);
}
if (funcDirs.length > TARGET) {
  console.warn(`[vercel-output-audit] WARN: ${TARGET} 個以下を目標にしています。余裕がありません。`);
}
console.log('[vercel-output-audit] OK');

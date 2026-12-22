/**
 * v1.4.0: 月次CSVと解析用Excel（Box に保存した日次CSVを元データとして扱う）
 *
 * 流れ（原本の日次CSVは削除・上書きしない）
 *   1. 日次CSV（Box）→ 月次CSV（グループ名_機器名_yyyymm.csv）を生成し、再取得して照合する
 *      - 観測日時順・重複除去・重複観測の検出・欠測日の記録・測定値は文字列のまま
 *      - 既存の月次CSVは Box の新バージョンとして保存（If-Match で更新競合を検出し、旧版は Box が保持）
 *   2. 月次CSV（Box）→ 解析用Excel（グループ名_機器名_yyyy.xlsx）を生成する
 *      - 先頭シート「解析用」: 対象年の全日付 × 測定項目ごとの 最高・最低・平均（有効値のみ。欠測日は空欄）
 *      - 続いて年月別シート（yyyymm・昇順）: A列 観測日時、B列以降 測定項目ごとの列（縦長CSVを横長に変換）
 *      - 1シート 1,048,575 行を超える月は別ファイルに分割（原本CSVはそのまま）
 *   3. Box の「解析用Excel」フォルダ（バックアップ先フォルダ直下に自動作成）へ保存し、再取得して
 *      バイト数・SHA-256・シート名・行数を照合する。既存Excelの更新は検証完了後に有効化する。
 *
 * 状態は Upstash Redis に AES-256-GCM（BOX_TOKEN_ENCRYPTION_KEY を再利用）で保存する。Supabase は使わない。
 */
import { createHash } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, normaliseSerial, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { readCredentials, wsRequest } from '../lib/webstorage.js';
import {
  BoxApiError,
  createBoxFolder,
  downloadBoxFile,
  getBoxFolder,
  listBoxFiles,
  listBoxFolders,
  uploadBoxFile,
  uploadBoxFileVersion,
  type BoxFileEntry,
} from '../lib/box/client.js';
import { boxConfigStatus, boxEnv, decryptJson, encryptJson, parseEncryptionKey, type BoxEnv } from '../lib/box/config.js';
import { readConnection } from '../lib/box/oauth.js';
import { resolveTokenStore, StoreError, withLock, type TokenStore } from '../lib/box/store.js';
import { buildXlsx, excelSerial, readXlsxSummary, serialToIsoDate, type XlsxCell, type XlsxSheet } from '../lib/xlsx.js';
import { adoptMonthlyRef, verifyMonthlyCsv } from './monthlyCsv.js';

/* ================================ 定数 ================================ */

const ANALYSIS_STATE_KEY = 'ondotori:analysis:state:v1';
const AAD_ANALYSIS = 'ondotori-analysis-state-v1';
const LOCK_NAME = 'ondotori:analysis:lock';
const BACKUP_SETTINGS_KEY = 'ondotori:backup:settings:v1';
const AAD_BACKUP_SETTINGS = 'ondotori-backup-settings-v1';
const BACKUP_STATE_KEY = 'ondotori:backup:state:v1';
const AAD_BACKUP_STATE = 'ondotori-backup-state-v1';
const DAY_INDEX_PREFIX = 'ondotori:backup:file:v1:';

export const EXCEL_FOLDER_NAME = '解析用Excel';
export const ANALYSIS_HEAD_SHEET = '解析用';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Excel の1シート上限 1,048,576 行のうち、ヘッダー1行を除いたデータ行の上限 */
export const MAX_ROWS_PER_SHEET = 1_048_575;
const MAX_HISTORY = 30;
const JST_OFFSET_SEC = 9 * 3600;
const DAILY_HEADER = ['観測機器名', 'シリアル番号', '観測日時', 'チャンネル名', '測定値', '単位', '取得日時'];

/* ================================ 型 ================================ */

export interface MonthlyRef {
  serial: string;
  yyyymm: string;
  fileName: string;
  fileId: string;
  sha1: string;
  sha256: string;
  bytes: number;
  rows: number;
  channels: number;
  daysCovered: number;
  missingDays: string[];
  missingRows: number;
  verified: boolean;
  verifyError: string | null;
  generatedAt: number;
  verifiedAt: number | null;
  version: number;
}

export interface ExcelSheetRef {
  name: string;
  rows: number;
}

export interface ExcelPartRef {
  fileName: string;
  fileId: string;
  sha1: string;
  sha256: string;
  bytes: number;
  rows: number;
  sheets: ExcelSheetRef[];
  verified: boolean;
  verifyError: string | null;
  version: number;
}

export interface ExcelRef {
  serial: string;
  year: number;
  fileName: string;
  folderId: string;
  folderName: string;
  parts: ExcelPartRef[];
  rows: number;
  sheets: ExcelSheetRef[];
  verified: boolean;
  generatedAt: number;
  savedAt: number;
  verifiedAt: number | null;
}

export interface AnalysisHistoryFile {
  fileName: string;
  fileId: string;
  rows: number;
  verified: boolean;
}

export interface AnalysisHistoryEntry {
  at: number;
  kind: 'monthly' | 'excel_generate' | 'excel_save' | 'excel_update';
  serial: string;
  name: string;
  period: string;
  status: 'success' | 'partial' | 'failed';
  message: string;
  files: AnalysisHistoryFile[];
}

export interface AnalysisState {
  version: 1;
  excelFolder: { id: string; name: string } | null;
  excelUpdateEnabled: boolean;
  monthly: Record<string, Record<string, MonthlyRef>>;
  excel: Record<string, Record<string, ExcelRef>>;
  history: AnalysisHistoryEntry[];
  updatedAt: number;
}

export interface AnalysisContext {
  env: BoxEnv;
  store: TokenStore;
  key: Buffer;
}

export interface FolderFileCache {
  files: BoxFileEntry[] | null;
}

export interface MonthResult {
  yyyymm: string;
  month: string;
  status: 'ok' | 'unchanged' | 'skipped' | 'failed' | 'verify_failed';
  fileName: string;
  fileId: string;
  rows: number;
  bytes: number;
  missingDays: number;
  missingRows: number;
  verified: boolean;
  message: string;
}

interface MonthPayload {
  yyyymm: string;
  fileName: string;
  rows: Array<{ observedAt: string; channel: string; value: string; unit: string }>;
}

interface ChannelInfo {
  name: string;
  unit: string;
  label: string;
  decimals: number;
}

interface ExcelModel {
  channels: ChannelInfo[];
  monthSheets: Array<{ name: string; rows: XlsxCell[][] }>;
  analysisRows: XlsxCell[][];
  monthsUsed: string[];
  notGenerated: string[];
  warnings: string[];
}

interface BuiltWorkbook {
  fileName: string;
  bytes: Buffer;
  sha256: string;
  rows: number;
  sheets: ExcelSheetRef[];
}

/* ================================ 小道具 ================================ */

const sha256Hex = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function jstDateOf(epochSec: number): string {
  return new Date((epochSec + JST_OFFSET_SEC) * 1000).toISOString().slice(0, 10);
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      /* CRLF の CR は読み飛ばす */
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 0 && !(r.length === 1 && r[0] === ''));
}

function errorInfo(error: unknown): { code: string; message: string } {
  if (error instanceof BoxApiError) return { code: `box_${error.code}`, message: error.message };
  if (error instanceof StoreError) return { code: error.code, message: error.message };
  if (error instanceof Error) return { code: 'error', message: error.message };
  return { code: 'error', message: '予期しないエラーが発生しました。' };
}

function readYear(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 2000 && n <= 2100 ? n : null;
}

/** ファイル名に使えない文字を安全に置換する（Windows / Box で共通に使える文字だけ残す） */
export function sanitizeFilePart(raw: string, fallback: string): string {
  const cleaned = raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
  const limited = cleaned.length > 40 ? cleaned.slice(0, 40).trim() : cleaned;
  return limited || fallback;
}

/** グループ名_機器名（同名機器がある場合は _シリアル番号 を付ける） */
function deviceBaseName(groupName: string, name: string, serial: string, collide: boolean): string {
  const group = sanitizeFilePart(groupName, '未分類');
  const label = sanitizeFilePart(name, serial);
  return `${group}_${label}${collide ? `_${serial}` : ''}`;
}

/* ================================ 状態 ================================ */

function defaultAnalysisState(): AnalysisState {
  return { version: 1, excelFolder: null, excelUpdateEnabled: false, monthly: {}, excel: {}, history: [], updatedAt: Date.now() };
}

export async function readAnalysisState(ctx: AnalysisContext): Promise<AnalysisState> {
  const raw = await ctx.store.get(ANALYSIS_STATE_KEY);
  if (!raw) return defaultAnalysisState();
  try {
    const parsed = decryptJson<AnalysisState>(raw, ctx.key, AAD_ANALYSIS);
    if (!parsed || parsed.version !== 1) return defaultAnalysisState();
    return {
      ...defaultAnalysisState(),
      ...parsed,
      monthly: parsed.monthly && typeof parsed.monthly === 'object' ? parsed.monthly : {},
      excel: parsed.excel && typeof parsed.excel === 'object' ? parsed.excel : {},
      history: Array.isArray(parsed.history) ? parsed.history : [],
    };
  } catch {
    return defaultAnalysisState();
  }
}

export async function writeAnalysisState(ctx: AnalysisContext, state: AnalysisState): Promise<void> {
  state.updatedAt = Date.now();
  await ctx.store.set(ANALYSIS_STATE_KEY, encryptJson(state, ctx.key, AAD_ANALYSIS));
}

export function pushHistory(state: AnalysisState, entry: AnalysisHistoryEntry): void {
  state.history = [...state.history, entry].slice(-MAX_HISTORY);
}

/* ================================ 文脈解決 ================================ */

interface StoreResolution {
  env: BoxEnv;
  store: TokenStore | null;
  key: Buffer | null;
  configured: boolean;
  missing: string[];
  problems: string[];
}

function resolveStore(): StoreResolution {
  const env = boxEnv();
  const { store, localFile } = resolveTokenStore();
  const status = boxConfigStatus(env, store !== null, localFile);
  const key = parseEncryptionKey(env.encryptionKeyRaw);
  return { env, store, key, configured: status.configured && store !== null && key !== null, missing: status.missing, problems: status.problems };
}

function readyContext(res: VercelResponse): AnalysisContext | null {
  const r = resolveStore();
  if (!r.configured || !r.store || !r.key) {
    fail(res, 503, {
      kind: 'config',
      message: '解析用Excelの設定が完了していないため実行できません。',
      hint: `未設定: ${r.missing.join(', ') || '（なし）'}${r.problems.length > 0 ? ` / ${r.problems.join(' ')}` : ''}`,
    });
    return null;
  }
  return { env: r.env, store: r.store, key: r.key };
}

/** Box に接続済みでバックアップ先フォルダが選ばれていることを確認する（フォルダ設定は変更しない） */
async function readyFolder(res: VercelResponse, ctx: AnalysisContext): Promise<{ id: string; name: string } | null> {
  try {
    const { record } = await readConnection(ctx.env, ctx.store);
    if (!record || !record.tokens) {
      fail(res, 409, { kind: 'auth', message: 'Boxに接続されていません。「Boxに接続」から接続してください。' });
      return null;
    }
    if (record.status === 'expired' || record.tokens.refreshTokenExpiresAt <= Date.now()) {
      fail(res, 409, { kind: 'auth', message: 'Boxの認証期限が切れています。「Boxに接続」から再認証してください。' });
      return null;
    }
    if (!record.folder) {
      fail(res, 409, { kind: 'validation', message: 'バックアップ先フォルダが未選択です。BOX画面で保存先フォルダを選んでください。' });
      return null;
    }
    return record.folder;
  } catch (error) {
    if (error instanceof StoreError) {
      fail(res, 503, { kind: 'config', message: error.message });
      return null;
    }
    fail(res, 500, { kind: 'upstream', message: 'Boxの接続情報を読み取れませんでした。' });
    return null;
  }
}

/* ================================ 機器名・グループ名 ================================ */

export interface DeviceIdentity {
  serial: string;
  name: string;
  groupName: string;
  base: string;
  /** v1.7.0: WebStorage の機器一覧が返す型式（取得経路の判定に使う。不明は undefined） */
  model?: string;
}

interface IdentitySet {
  list: DeviceIdentity[];
  settingsSerials: string[];
  get: (serial: string) => DeviceIdentity;
}

interface WsCurrentResponse {
  devices?: Array<{ serial?: string; name?: string; model?: string; group?: { name?: string } }>;
}

export async function loadIdentities(
  ctx: AnalysisContext,
  creds: { apiKey: string; loginId: string; loginPass: string } | null,
): Promise<IdentitySet> {
  const entries = new Map<string, { name: string; groupName: string; model: string }>();
  const settingsSerials: string[] = [];

  // 1) 自動バックアップの設定に保存された対象機器（名前・グループ名）
  try {
    const raw = await ctx.store.get(BACKUP_SETTINGS_KEY);
    if (raw) {
      const parsed = decryptJson<{ devices?: Array<{ serial?: string; name?: string; groupName?: string }> }>(raw, ctx.key, AAD_BACKUP_SETTINGS);
      for (const d of parsed?.devices ?? []) {
        const serial = String(d.serial ?? '').trim().toUpperCase();
        if (!/^[0-9A-Z]{8}$/.test(serial)) continue;
        settingsSerials.push(serial);
        entries.set(serial, { name: String(d.name ?? '').trim(), groupName: String(d.groupName ?? '').trim(), model: '' });
      }
    }
  } catch {
    /* 設定が無い・読めない場合は空のまま */
  }

  // 2) T&D WebStorage の登録機器（最新のグループ名・機器名。取得できなければ保存済みの名前を使う）
  if (creds) {
    try {
      const res = await wsRequest<WsCurrentResponse>('/devices/current', {
        'api-key': creds.apiKey,
        'login-id': creds.loginId,
        'login-pass': creds.loginPass,
      });
      for (const d of res.data.devices ?? []) {
        const serial = String(d.serial ?? '').trim().toUpperCase();
        if (!/^[0-9A-Z]{8}$/.test(serial)) continue;
        entries.set(serial, { name: String(d.name ?? '').trim(), groupName: String(d.group?.name ?? '').trim(), model: String(d.model ?? '').trim() });
      }
    } catch {
      /* レート制限・未設定などは無視して保存済みの名前で続行する */
    }
  }

  const counts = new Map<string, number>();
  for (const e of entries.values()) {
    const key = `${e.groupName}\u0000${e.name}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const list: DeviceIdentity[] = [...entries.entries()]
    .map(([serial, e]) => ({
      serial,
      name: e.name || serial,
      groupName: e.groupName,
      base: deviceBaseName(e.groupName, e.name, serial, (counts.get(`${e.groupName}\u0000${e.name}`) ?? 0) > 1),
      model: e.model || undefined,
    }))
    .sort((a, b) => a.serial.localeCompare(b.serial));
  const map = new Map(list.map((d) => [d.serial, d]));
  return {
    list,
    settingsSerials,
    get: (serial) => map.get(serial) ?? { serial, name: serial, groupName: '', base: deviceBaseName('', '', serial, false) },
  };
}

/* ================================ 日次索引（バックアップが保存した記録） ================================ */

interface DayIndexLite {
  rows: number;
  fileId: string;
  missing: number;
}

async function readDayIndexLite(store: TokenStore, serial: string, date: string): Promise<DayIndexLite | null> {
  const raw = await store.get(`${DAY_INDEX_PREFIX}${serial}:${date}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { rows?: unknown; fileId?: unknown; missing?: unknown };
    if (!parsed || typeof parsed.fileId !== 'string') return null;
    return { rows: Number(parsed.rows) || 0, fileId: parsed.fileId, missing: Number(parsed.missing) || 0 };
  } catch {
    return null;
  }
}

/* ================================ Box フォルダ操作 ================================ */

async function folderFiles(ctx: AnalysisContext, folderId: string, cache: FolderFileCache): Promise<BoxFileEntry[]> {
  if (cache.files === null) cache.files = await listBoxFiles(ctx.env, ctx.store, folderId);
  return cache.files;
}

/** 解析用Excelの保存先（未設定ならバックアップ先フォルダ直下に「解析用Excel」を作る／既にあれば使う） */
async function ensureExcelFolder(
  ctx: AnalysisContext,
  backupFolder: { id: string; name: string },
  state: AnalysisState,
): Promise<{ id: string; name: string }> {
  if (state.excelFolder) {
    try {
      const info = await getBoxFolder(ctx.env, ctx.store, state.excelFolder.id);
      if (info.id) return { id: info.id, name: info.name || state.excelFolder.name };
    } catch (error) {
      if (!(error instanceof BoxApiError && error.status === 404)) throw error;
    }
  }
  const folders = await listBoxFolders(ctx.env, ctx.store, backupFolder.id);
  let found = folders.find((f) => f.name === EXCEL_FOLDER_NAME) ?? null;
  if (!found) found = await createBoxFolder(ctx.env, ctx.store, backupFolder.id, EXCEL_FOLDER_NAME);
  return { id: found.id, name: found.name };
}

/* ================================ 月次CSV ================================ */

function buildMonthlyCsv(rows: string[][]): string {
  const lines = [DAILY_HEADER.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([r[0] ?? '', r[1] ?? '', r[2] ?? '', r[3] ?? '', r[4] ?? '', r[5] ?? '', r[6] ?? ''].map((v) => csvCell(String(v))).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export async function buildMonthly(
  ctx: AnalysisContext,
  folderId: string,
  ident: DeviceIdentity,
  yyyymm: string,
  prev: MonthlyRef | null,
  cache: FolderFileCache,
  onStage?: (stage: 'generate' | 'save' | 'verify') => Promise<void> | void,
): Promise<{ result: MonthResult; ref: MonthlyRef | null }> {
  await onStage?.('generate');
  const year = Number(yyyymm.slice(0, 4));
  const month = Number(yyyymm.slice(4, 6));
  const monthLabel = `${year}-${pad2(month)}`;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const today = jstDateOf(Math.floor(Date.now() / 1000));
  const fileName = `${ident.base}_${yyyymm}.csv`;
  const missingDays: string[] = [];
  const collected: string[][] = [];
  let daysWithData = 0;

  for (let d = 1; d <= daysInMonth; d += 1) {
    const date = `${year}-${pad2(month)}-${pad2(d)}`;
    if (date > today) break;
    const idx = await readDayIndexLite(ctx.store, ident.serial, date);
    if (!idx || idx.rows === 0 || !idx.fileId) {
      missingDays.push(date);
      continue;
    }
    try {
      const downloaded = await downloadBoxFile(ctx.env, ctx.store, idx.fileId);
      const parsed = parseCsv(downloaded.bytes.toString('utf8'));
      let added = 0;
      for (const r of parsed.slice(1)) {
        if (r.length < 7 || r[2] === '') continue;
        collected.push(r);
        added += 1;
      }
      if (added > 0) daysWithData += 1;
      else missingDays.push(date);
    } catch (error) {
      if (error instanceof BoxApiError && error.status === 404) {
        missingDays.push(date);
        continue;
      }
      throw error;
    }
  }

  // 重複観測（同じ観測日時・同じチャンネル）を除去し、観測日時昇順に並べる
  const channelOrder: string[] = [];
  const merged = new Map<string, string[]>();
  for (const r of collected) {
    const key = `${r[2]}|${r[3]}`;
    if (merged.has(key)) continue;
    merged.set(key, r);
    if (!channelOrder.includes(r[3])) channelOrder.push(r[3]);
  }
  const orderIndex = new Map(channelOrder.map((c, i) => [c, i]));
  const rows = [...merged.values()].sort((a, b) => {
    if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1;
    return (orderIndex.get(a[3]) ?? 0) - (orderIndex.get(b[3]) ?? 0);
  });
  const missingRows = rows.filter((r) => (r[4] ?? '').trim() === '').length;

  if (rows.length === 0) {
    return {
      result: {
        yyyymm,
        month: monthLabel,
        status: 'skipped',
        fileName,
        fileId: '',
        rows: 0,
        bytes: 0,
        missingDays: missingDays.length,
        missingRows: 0,
        verified: false,
        message: `${monthLabel} の日次データがまだありません（日次バックアップの実行後に月次CSVを生成できます）。`,
      },
      ref: null,
    };
  }

  const bytes = Buffer.from(buildMonthlyCsv(rows), 'utf8');
  const localSha = sha256Hex(bytes);
  const now = Date.now();

  if (prev && prev.verified && prev.fileId && prev.sha256 === localSha && prev.fileName === fileName) {
    return {
      result: {
        yyyymm,
        month: monthLabel,
        status: 'unchanged',
        fileName,
        fileId: prev.fileId,
        rows: rows.length,
        bytes: bytes.length,
        missingDays: missingDays.length,
        missingRows,
        verified: true,
        message: '内容に変化がないため再アップロードしませんでした（保存済みの月次CSVと一致）。',
      },
      ref: { ...prev, generatedAt: now },
    };
  }

  // 既存の月次CSV（前回の記録、または Box 上の同名ファイル）は新バージョンとして保存する
  let existingId: string | null = prev?.fileId ?? null;
  let existingSha1: string | null = prev?.sha1 ?? null;
  if (!existingId) {
    const files = await folderFiles(ctx, folderId, cache);
    const found = files.find((f) => f.name === fileName) ?? null;
    if (found) {
      existingId = found.id;
      existingSha1 = found.sha1;
    }
  }

  await onStage?.('save');
  let uploaded: { id: string; sha1: string };
  try {
    if (existingId) {
      uploaded = await uploadBoxFileVersion(ctx.env, ctx.store, {
        fileId: existingId,
        fileName,
        content: bytes,
        contentType: 'text/csv',
        ifMatch: existingSha1 ?? undefined,
      });
    } else {
      uploaded = await uploadBoxFile(ctx.env, ctx.store, { folderId, fileName, content: bytes, contentType: 'text/csv' });
      if (cache.files) cache.files.push({ id: uploaded.id, name: fileName, sha1: uploaded.sha1, size: bytes.length });
    }
  } catch (error) {
    const info = errorInfo(error);
    return {
      result: {
        yyyymm,
        month: monthLabel,
        status: 'failed',
        fileName,
        fileId: existingId ?? '',
        rows: rows.length,
        bytes: 0,
        missingDays: missingDays.length,
        missingRows,
        verified: false,
        message: `月次CSVを保存できませんでした: ${info.message}`,
      },
      ref: null,
    };
  }

  await onStage?.('verify');
  // 保存後に再取得して照合する
  let verified = false;
  let verifyError: string | null = null;
  try {
    const back = await downloadBoxFile(ctx.env, ctx.store, uploaded.id);
    const backRows = parseCsv(back.bytes.toString('utf8')).slice(1).filter((r) => r.length >= 7 && r[2] !== '');
    const checks = {
      checksum: sha256Hex(back.bytes) === localSha,
      bytes: back.bytes.length === bytes.length,
      rows: backRows.length === rows.length,
      first: (backRows[0]?.[2] ?? null) === (rows[0]?.[2] ?? null),
      last: (backRows[backRows.length - 1]?.[2] ?? null) === (rows[rows.length - 1]?.[2] ?? null),
    };
    verified = checks.checksum && checks.bytes && checks.rows && checks.first && checks.last;
    if (!verified) {
      verifyError = `検証不一致（チェックサム:${checks.checksum ? 'OK' : 'NG'} バイト数:${checks.bytes ? 'OK' : 'NG'} 件数:${backRows.length}/${rows.length}）`;
    }
  } catch (error) {
    verifyError = `再取得できませんでした: ${errorInfo(error).message}`;
  }

  const ref: MonthlyRef = {
    serial: ident.serial,
    yyyymm,
    fileName,
    fileId: uploaded.id,
    sha1: uploaded.sha1,
    sha256: localSha,
    bytes: bytes.length,
    rows: rows.length,
    channels: channelOrder.length,
    daysCovered: daysWithData,
    missingDays,
    missingRows,
    verified,
    verifyError,
    generatedAt: now,
    verifiedAt: verified ? now : null,
    version: (prev?.version ?? 0) + 1,
  };
  return {
    result: {
      yyyymm,
      month: monthLabel,
      status: verified ? 'ok' : 'verify_failed',
      fileName,
      fileId: uploaded.id,
      rows: rows.length,
      bytes: bytes.length,
      missingDays: missingDays.length,
      missingRows,
      verified,
      message: verified
        ? `${existingId ? '新バージョンを保存' : '新規保存'} → 再取得して一致（${rows.length}件・${rows[0][2]}〜${rows[rows.length - 1][2]}・欠測日${missingDays.length}日）`
        : `保存しましたが検証に失敗しました: ${verifyError ?? '不明'}`,
    },
    ref,
  };
}

/** v1.5.0: ホームの「月次バックアップ」から月次CSVを生成したときの記録（analysisMonthly と同じ形式で状態へ保存） */
export async function recordMonthlyResult(
  ctx: AnalysisContext,
  ident: DeviceIdentity,
  built: { result: MonthResult; ref: MonthlyRef | null },
): Promise<void> {
  await withLock(ctx.store, LOCK_NAME, async () => {
    const cur = await readAnalysisState(ctx);
    cur.monthly[ident.serial] = cur.monthly[ident.serial] ?? {};
    if (built.ref) cur.monthly[ident.serial][built.ref.yyyymm] = built.ref;
    const r = built.result;
    pushHistory(cur, {
      at: Date.now(),
      kind: 'monthly',
      serial: ident.serial,
      name: ident.name,
      period: r.month,
      status: r.status === 'ok' || r.status === 'unchanged' ? 'success' : r.status === 'skipped' ? 'partial' : 'failed',
      message: r.message,
      files: r.fileId ? [{ fileName: r.fileName, fileId: r.fileId, rows: r.rows, verified: r.verified }] : [],
    });
    await writeAnalysisState(ctx, cur);
  });
}

/** v1.6.0: 月次CSVへ継続統合した結果を「保存データ・解析用Excel」が読む状態へ書き込む（新しいファイルのときだけ履歴に残す） */
export async function upsertMonthlyRef(ctx: AnalysisContext, ident: DeviceIdentity, ref: MonthlyRef): Promise<void> {
  await withLock(ctx.store, LOCK_NAME, async () => {
    const cur = await readAnalysisState(ctx);
    cur.monthly[ident.serial] = cur.monthly[ident.serial] ?? {};
    const prev = cur.monthly[ident.serial][ref.yyyymm] ?? null;
    cur.monthly[ident.serial][ref.yyyymm] = ref;
    if (!prev || prev.fileId !== ref.fileId) {
      pushHistory(cur, {
        at: Date.now(),
        kind: 'monthly',
        serial: ident.serial,
        name: ident.name,
        period: `${ref.yyyymm.slice(0, 4)}-${ref.yyyymm.slice(4, 6)}`,
        status: ref.verified ? 'success' : 'partial',
        message: `${ref.fileName} を作成しました（観測データ ${ref.rows}件）。以後は毎日この月次CSVへ統合します。`,
        files: [{ fileName: ref.fileName, fileId: ref.fileId, rows: ref.rows, verified: ref.verified }],
      });
    }
    await writeAnalysisState(ctx, cur);
  });
}

/* ================================ 解析用Excelのモデル ================================ */

const NUM_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const OBS_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/;

function observedSerial(text: string): number | null {
  const m = OBS_RE.exec(text.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return excelSerial({ y, m: mo, d, hh: Number(m[4] ?? 0), mm: Number(m[5] ?? 0), ss: Number(m[6] ?? 0) });
}

function decimalsOf(text: string): number {
  const i = text.indexOf('.');
  if (i < 0) return 0;
  return Math.min(text.slice(i + 1).replace(/[^0-9]/g, '').length, 4);
}

function channelLabel(name: string, unit: string): string {
  return unit ? `${name}（${unit}）` : name;
}

/**
 * 月次CSVの行（縦長）→ Excelのモデル（横長）。
 * 数値として解釈できる測定値だけを数値セルにし、エラー値（E0 など）は文字列セルのまま残す。
 * 空欄は欠測として空のセル（0 にしない）。
 */
function buildExcelModel(year: number, payloads: MonthPayload[]): ExcelModel {
  const warnings: string[] = [];
  const notGenerated: string[] = [];

  // 測定項目（チャンネル）を出現順に集める
  const channelMap = new Map<string, { name: string; unit: string }>();
  for (const p of payloads) {
    for (const r of p.rows) {
      if (!channelMap.has(r.channel)) channelMap.set(r.channel, { name: r.channel, unit: r.unit });
    }
  }
  const baseList = [...channelMap.values()].map((c) => ({ ...c, base: channelLabel(c.name, c.unit) }));
  const baseCounts = new Map<string, number>();
  for (const c of baseList) baseCounts.set(c.base, (baseCounts.get(c.base) ?? 0) + 1);
  const seen = new Map<string, number>();
  const channels: ChannelInfo[] = baseList.map((c) => {
    let label = c.base;
    if ((baseCounts.get(c.base) ?? 0) > 1) {
      const n = (seen.get(c.base) ?? 0) + 1;
      seen.set(c.base, n);
      label = `${c.base} CH${n}`;
    }
    return { name: c.name, unit: c.unit, label, decimals: 0 };
  });
  const channelIndex = new Map(channels.map((c, i) => [c.name, i]));

  interface Agg {
    sum: number;
    count: number;
    min: number;
    max: number;
  }
  const dayAgg = new Map<string, Array<Agg | null>>();
  const monthSheets: Array<{ name: string; rows: XlsxCell[][] }> = [];
  const monthsUsed: string[] = [];

  for (let m = 1; m <= 12; m += 1) {
    const yyyymm = `${year}${pad2(m)}`;
    const payload = payloads.find((p) => p.yyyymm === yyyymm);
    if (!payload) {
      notGenerated.push(yyyymm);
      continue;
    }
    const byTime = new Map<number, Array<string | undefined>>();
    let skippedRows = 0;
    for (const r of payload.rows) {
      const serial = observedSerial(r.observedAt);
      const ci = channelIndex.get(r.channel);
      if (serial === null || ci === undefined) {
        skippedRows += 1;
        continue;
      }
      let arr = byTime.get(serial);
      if (!arr) {
        arr = new Array<string | undefined>(channels.length).fill(undefined);
        byTime.set(serial, arr);
      }
      arr[ci] = r.value;
    }
    if (skippedRows > 0) warnings.push(`${yyyymm}: 観測日時またはチャンネル名が解釈できない行が ${skippedRows} 行あり、シートに含めていません。`);

    const times = [...byTime.keys()].sort((a, b) => a - b);
    const rows: XlsxCell[][] = [[{ h: '観測日時' }, ...channels.map((c) => ({ h: c.label }))]];
    for (const t of times) {
      const values = byTime.get(t) ?? [];
      const cells: XlsxCell[] = [{ dt: t }];
      const iso = serialToIsoDate(t);
      let agg = dayAgg.get(iso);
      if (!agg) {
        agg = new Array<Agg | null>(channels.length).fill(null);
        dayAgg.set(iso, agg);
      }
      for (let i = 0; i < channels.length; i += 1) {
        const raw = (values[i] ?? '').trim();
        if (raw === '') {
          cells.push(null);
          continue;
        }
        if (NUM_RE.test(raw) && Number.isFinite(Number(raw))) {
          const num = Number(raw);
          cells.push(num);
          channels[i].decimals = Math.max(channels[i].decimals, decimalsOf(raw));
          const cur = agg[i] ?? { sum: 0, count: 0, min: num, max: num };
          cur.sum += num;
          cur.count += 1;
          cur.min = Math.min(cur.min, num);
          cur.max = Math.max(cur.max, num);
          agg[i] = cur;
        } else {
          // 通信エラー・異常値（E0〜E3 など）は数値にせず文字列のまま残す（集計には入れない）
          cells.push({ s: raw });
        }
      }
      rows.push(cells);
    }
    monthSheets.push({ name: yyyymm, rows });
    monthsUsed.push(yyyymm);
  }

  // 解析用シート: 対象年の全日付。有効な測定値が0件の日は空欄
  const header: XlsxCell[] = [{ h: '日付' }];
  channels.forEach((c, i) => {
    const alt = i % 2 === 1;
    header.push({ h: `${c.label} 最高`, alt }, { h: `${c.label} 最低`, alt }, { h: `${c.label} 平均`, alt });
  });
  const analysisRows: XlsxCell[][] = [header];
  const startSerial = excelSerial({ y: year, m: 1, d: 1 });
  const dayCount = ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 366 : 365;
  for (let i = 0; i < dayCount; i += 1) {
    const serial = startSerial + i;
    const iso = serialToIsoDate(serial);
    const agg = dayAgg.get(iso);
    const cells: XlsxCell[] = [{ d: serial }];
    for (let c = 0; c < channels.length; c += 1) {
      const a = agg?.[c] ?? null;
      if (!a || a.count === 0) {
        cells.push(null, null, null);
        continue;
      }
      const dec = Math.min(channels[c].decimals, 4);
      const avgDec = Math.min(Math.max(dec, 2), 4);
      cells.push({ n: a.max, dec }, { n: a.min, dec }, { n: Number((a.sum / a.count).toFixed(4)), dec: avgDec });
    }
    analysisRows.push(cells);
  }

  return { channels, monthSheets, analysisRows, monthsUsed, notGenerated, warnings };
}

/** ワークブックを作る。1シートの行上限を超える月は別ファイルへ分割（解析用シートは各ファイルの先頭） */
function buildWorkbooks(base: string, year: number, model: ExcelModel): BuiltWorkbook[] {
  const groups: Array<Array<{ name: string; rows: XlsxCell[][] }>> = [[]];
  for (const ms of model.monthSheets) {
    const data = ms.rows.slice(1);
    if (data.length <= MAX_ROWS_PER_SHEET) {
      groups[groups.length - 1].push({ name: ms.name, rows: data });
      continue;
    }
    for (let off = 0; off < data.length; off += MAX_ROWS_PER_SHEET) {
      const chunk = data.slice(off, off + MAX_ROWS_PER_SHEET);
      if (off === 0) groups[groups.length - 1].push({ name: ms.name, rows: chunk });
      else groups.push([{ name: ms.name, rows: chunk }]);
    }
  }

  const out: BuiltWorkbook[] = [];
  groups.forEach((group, gi) => {
    if (group.length === 0 && gi > 0) return;
    const analysisSheet: XlsxSheet = {
      name: ANALYSIS_HEAD_SHEET,
      columns: [{ width: 12 }, ...model.channels.flatMap(() => [{ width: 11 }, { width: 11 }, { width: 11 }])],
      rows: model.analysisRows,
    };
    const sheets: XlsxSheet[] = [analysisSheet];
    const summary: ExcelSheetRef[] = [{ name: ANALYSIS_HEAD_SHEET, rows: model.analysisRows.length - 1 }];
    for (const ms of group) {
      sheets.push({
        name: ms.name,
        columns: [{ width: 19 }, ...model.channels.map((c) => ({ width: 11, decimals: Math.min(c.decimals, 4) }))],
        rows: [[{ h: '観測日時' }, ...model.channels.map((c) => ({ h: c.label }))] as XlsxCell[], ...ms.rows],
      });
      summary.push({ name: ms.name, rows: ms.rows.length });
    }
    const bytes = buildXlsx(sheets);
    out.push({
      fileName: gi === 0 ? `${base}_${year}.xlsx` : `${base}_${year}_${gi + 1}.xlsx`,
      bytes,
      sha256: sha256Hex(bytes),
      rows: group.reduce((sum, g) => sum + g.rows.length, 0),
      sheets: summary,
    });
  });
  return out;
}

/* ================================ 月次CSVの読み込み（Excelの入力） ================================ */

interface LoadedMonths {
  payloads: MonthPayload[];
  warnings: string[];
  notGenerated: string[];
}

async function loadYearPayloads(ctx: AnalysisContext, serial: string, year: number, state: AnalysisState): Promise<LoadedMonths> {
  const payloads: MonthPayload[] = [];
  const warnings: string[] = [];
  const notGenerated: string[] = [];
  const months = state.monthly[serial] ?? {};
  for (let m = 1; m <= 12; m += 1) {
    const yyyymm = `${year}${pad2(m)}`;
    const ref = months[yyyymm];
    if (!ref || !ref.fileId) {
      notGenerated.push(yyyymm);
      continue;
    }
    try {
      const downloaded = await downloadBoxFile(ctx.env, ctx.store, ref.fileId);
      const rows = parseCsv(downloaded.bytes.toString('utf8'))
        .slice(1)
        .filter((r) => r.length >= 7 && r[2] !== '')
        .map((r) => ({ observedAt: r[2], channel: r[3], value: r[4] ?? '', unit: r[5] ?? '' }));
      payloads.push({ yyyymm, fileName: ref.fileName, rows });
    } catch (error) {
      warnings.push(`${yyyymm}: 月次CSVを読み込めませんでした（${errorInfo(error).message}）`);
      notGenerated.push(yyyymm);
    }
  }
  return { payloads, warnings, notGenerated };
}

/* ================================ ルート: 状態 ================================ */

export async function analysisStatus(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  try {
    const r = resolveStore();
    const base = {
      configured: r.configured,
      missing: r.missing,
      problems: r.problems,
      storage: r.store ? r.store.kind : null,
    };
    if (!r.store || !r.key) {
      ok(res, {
        ...base,
        box: { connected: false, folder: null, excelFolder: null },
        excelUpdateEnabled: false,
        canEnableUpdate: false,
        devices: [],
        serial: null,
        year: null,
        monthly: [],
        excel: null,
        history: [],
      });
      return;
    }
    const ctx: AnalysisContext = { env: r.env, store: r.store, key: r.key };
    const state = await readAnalysisState(ctx);

    let connected = false;
    let folder: { id: string; name: string } | null = null;
    try {
      const { record } = await readConnection(ctx.env, ctx.store);
      if (record?.tokens) {
        connected = record.status === 'connected' && record.tokens.refreshTokenExpiresAt > Date.now();
        folder = record.folder;
      }
    } catch {
      /* 未接続・未設定は connected=false */
    }

    const credentials = readCredentials();
    const identities = await loadIdentities(ctx, credentials.values);

    const pickerSerials = new Set<string>([
      ...identities.settingsSerials,
      ...Object.keys(state.monthly),
      ...Object.keys(state.excel),
    ]);
    let devices = identities.list.filter((d) => pickerSerials.has(d.serial));
    if (devices.length === 0) devices = identities.list.slice(0, 20);

    const serialParam = typeof req.query.serial === 'string' ? normaliseSerial(req.query.serial) : null;
    const serial = serialParam && serialParam.ok ? serialParam.serial : devices[0]?.serial ?? null;
    const year = readYear(req.query.year) ?? Number(jstDateOf(Math.floor(Date.now() / 1000)).slice(0, 4));

    let monthly: Array<Record<string, unknown>> = [];
    let excel: Record<string, unknown> | null = null;
    let history: AnalysisHistoryEntry[] = [];
    if (serial) {
      let lastBackupAt: number | null = null;
      try {
        const rawBackup = await ctx.store.get(BACKUP_STATE_KEY);
        if (rawBackup) {
          const parsed = decryptJson<{ devices?: Record<string, { lastBackupAt?: number | null }> }>(rawBackup, ctx.key, AAD_BACKUP_STATE);
          lastBackupAt = parsed?.devices?.[serial]?.lastBackupAt ?? null;
        }
      } catch {
        /* バックアップ状態が読めなくても一覧は返す */
      }
      const months = state.monthly[serial] ?? {};
      monthly = Object.values(months)
        .filter((m) => m.yyyymm.startsWith(String(year)))
        .sort((a, b) => a.yyyymm.localeCompare(b.yyyymm))
        .map((m) => ({
          yyyymm: m.yyyymm,
          month: `${m.yyyymm.slice(0, 4)}-${m.yyyymm.slice(4)}`,
          fileName: m.fileName,
          fileId: m.fileId,
          rows: m.rows,
          bytes: m.bytes,
          channels: m.channels,
          daysCovered: m.daysCovered,
          missingDays: Array.isArray(m.missingDays) ? m.missingDays : [],
          missingRows: m.missingRows,
          verified: m.verified,
          verifyError: m.verifyError,
          generatedAt: m.generatedAt,
          verifiedAt: m.verifiedAt,
          stale: Boolean(lastBackupAt && lastBackupAt > m.generatedAt),
        }));
      const ex = state.excel[serial]?.[String(year)] ?? null;
      if (ex) excel = { ...ex };
      history = state.history.filter((h) => h.serial === serial).slice(-20).reverse();
    } else {
      history = state.history.slice(-20).reverse();
    }

    const canEnableUpdate = Object.values(state.excel).some((byYear) => Object.values(byYear).some((e) => e.verified));

    ok(res, {
      ...base,
      box: { connected, folder, excelFolder: state.excelFolder },
      excelUpdateEnabled: state.excelUpdateEnabled,
      canEnableUpdate,
      devices: devices.map((d) => ({ serial: d.serial, name: d.name, groupName: d.groupName })),
      serial,
      year,
      monthly,
      excel,
      history,
    });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '状態を取得できませんでした。' });
  }
}

/* ================================ ルート: 月次CSV生成 ================================ */

export async function analysisMonthly(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const folder = await readyFolder(res, ctx);
  if (!folder) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const serialResult = normaliseSerial(body.serial);
  if (!serialResult.ok) {
    fail(res, 400, { kind: 'validation', message: serialResult.message });
    return;
  }
  const year = readYear(body.year);
  if (year === null) {
    fail(res, 400, { kind: 'validation', message: '対象年は 2000〜2100 の4桁の年で指定してください。' });
    return;
  }
  const credentials = readCredentials();
  if (!credentials.values) {
    fail(res, 500, {
      kind: 'config',
      message: 'T&D API の認証情報が不足しているため実行できません（ONDOTORI_API_KEY / LOGIN_ID / LOGIN_PASS）。',
    });
    return;
  }

  try {
    const identities = await loadIdentities(ctx, credentials.values);
    const ident = identities.get(serialResult.serial);
    const state = await readAnalysisState(ctx);
    const nowJst = jstDateOf(Math.floor(Date.now() / 1000));
    const thisYear = Number(nowJst.slice(0, 4));
    const thisMonth = Number(nowJst.slice(5, 7));

    let months: number[] = [];
    if (Array.isArray(body.months)) {
      months = [...new Set(body.months.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 12))].sort((a, b) => a - b);
    } else {
      for (let m = 1; m <= 12; m += 1) {
        if (year < thisYear || (year === thisYear && m <= thisMonth)) months.push(m);
      }
    }
    if (months.length === 0) {
      fail(res, 400, { kind: 'validation', message: '対象年が未来のため月次CSVを生成できません。' });
      return;
    }

    const cache: FolderFileCache = { files: null };
    const results: MonthResult[] = [];
    const refs: MonthlyRef[] = [];
    for (const m of months) {
      const yyyymm = `${year}${pad2(m)}`;
      const prev = state.monthly[ident.serial]?.[yyyymm] ?? null;
      try {
        if (prev && prev.fileId) {
          // v1.6.0: 月次CSVは常設の原本。作り直さず、再取得して保存記録と照合する
          const verified = await verifyMonthlyCsv(ctx, ident, yyyymm, cache);
          results.push(verified.result);
        } else {
          // 月次CSVがまだ無い月: 旧方式の日次CSV（Boxに残っているもの）から作る（移行）。以後は月次CSVへ継続統合する
          const built = await buildMonthly(ctx, folder.id, ident, yyyymm, prev, cache);
          results.push(built.result);
          if (built.ref) {
            refs.push(built.ref);
            await adoptMonthlyRef(ctx, ident, built.ref);
          }
        }
      } catch (error) {
        const info = errorInfo(error);
        results.push({
          yyyymm,
          month: `${year}-${pad2(m)}`,
          status: 'failed',
          fileName: `${ident.base}_${yyyymm}.csv`,
          fileId: '',
          rows: 0,
          bytes: 0,
          missingDays: 0,
          missingRows: 0,
          verified: false,
          message: info.message,
        });
      }
    }

    const okCount = results.filter((r) => r.status === 'ok' || r.status === 'unchanged').length;
    const failedCount = results.filter((r) => r.status === 'failed' || r.status === 'verify_failed').length;
    const message =
      failedCount === 0
        ? okCount > 0
          ? `${year}年の月次CSVを ${okCount} か月分確認しました（再取得して保存記録と一致 ${results.filter((r) => r.status === 'unchanged' || r.status === 'ok').length} 件）。`
          : `${year}年は確認できる月次CSVがありませんでした（ホームの月次バックアップ、または日次自動回収で作られます）。`
        : `${failedCount} か月で失敗しました: ${results.find((r) => r.status === 'failed' || r.status === 'verify_failed')?.message ?? ''}`;

    await withLock(ctx.store, LOCK_NAME, async () => {
      const cur = await readAnalysisState(ctx);
      cur.monthly[ident.serial] = cur.monthly[ident.serial] ?? {};
      for (const ref of refs) cur.monthly[ident.serial][ref.yyyymm] = ref;
      pushHistory(cur, {
        at: Date.now(),
        kind: 'monthly',
        serial: ident.serial,
        name: ident.name,
        period: `${year}年`,
        status: failedCount === 0 ? (okCount > 0 ? 'success' : 'partial') : okCount > 0 ? 'partial' : 'failed',
        message,
        files: results.filter((r) => r.fileId).map((r) => ({ fileName: r.fileName, fileId: r.fileId, rows: r.rows, verified: r.verified })),
      });
      await writeAnalysisState(ctx, cur);
    });

    ok(res, {
      serial: ident.serial,
      name: ident.name,
      year,
      folder: { id: folder.id, name: folder.name },
      results,
      generated: results.filter((r) => r.status === 'ok').length,
      unchanged: results.filter((r) => r.status === 'unchanged').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      failed: failedCount,
      message,
    });
  } catch (error) {
    if (error instanceof StoreError) {
      fail(res, 503, { kind: 'config', message: error.message, apiCode: error.code });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '月次CSVを生成できませんでした。' });
  }
}

/* ================================ ルート: 解析用Excel（生成・ダウンロード） ================================ */

interface ExcelRequestInput {
  serial: string;
  year: number;
}

function readExcelInput(req: VercelRequest, res: VercelResponse): ExcelRequestInput | null {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawSerial = req.method === 'GET' ? req.query.serial : body.serial;
  const rawYear = req.method === 'GET' ? req.query.year : body.year;
  const serialResult = normaliseSerial(typeof rawSerial === 'string' ? rawSerial : undefined);
  if (!serialResult.ok) {
    fail(res, 400, { kind: 'validation', message: serialResult.message });
    return null;
  }
  const year = readYear(typeof rawYear === 'string' || typeof rawYear === 'number' ? rawYear : undefined);
  if (year === null) {
    fail(res, 400, { kind: 'validation', message: '対象年は 2000〜2100 の4桁の年で指定してください。' });
    return null;
  }
  return { serial: serialResult.serial, year };
}

interface ExcelBuild {
  ident: DeviceIdentity;
  model: ExcelModel;
  workbooks: BuiltWorkbook[];
  warnings: string[];
  notGenerated: string[];
}

/** 月次CSV（Box）を読み、解析用Excelのファイルを作る。月次CSVが1か月も無ければ null（応答済み） */
async function buildExcelFor(
  ctx: AnalysisContext,
  state: AnalysisState,
  input: ExcelRequestInput,
  res: VercelResponse,
): Promise<ExcelBuild | null> {
  const credentials = readCredentials();
  const identities = await loadIdentities(ctx, credentials.values);
  const ident = identities.get(input.serial);
  const loaded = await loadYearPayloads(ctx, input.serial, input.year, state);
  if (loaded.payloads.length === 0) {
    fail(res, 409, {
      kind: 'validation',
      message: '対象年の月次CSVがまだありません。先に「月次CSVを生成」を実行してください。',
      hint: loaded.notGenerated.length > 0 ? `未生成: ${loaded.notGenerated.join(', ')}` : undefined,
    });
    return null;
  }
  const model = buildExcelModel(input.year, loaded.payloads);
  const workbooks = buildWorkbooks(ident.base, input.year, model);
  return { ident, model, workbooks, warnings: [...loaded.warnings, ...model.warnings], notGenerated: loaded.notGenerated };
}

/** POST /api/analysis/excel — 解析用Excelを生成して内容（シート・行数・サイズ）を返す（Boxへは保存しない） */
export async function analysisExcelGenerate(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const input = readExcelInput(req, res);
  if (!input) return;
  try {
    const state = await readAnalysisState(ctx);
    const built = await buildExcelFor(ctx, state, input, res);
    if (!built) return;
    const rows = built.workbooks.reduce((sum, w) => sum + w.rows, 0);
    const warnings = [
      ...built.warnings,
      ...(built.notGenerated.length > 0 ? [`月次CSVが未生成の月は含めていません: ${built.notGenerated.join(', ')}`] : []),
      ...(built.workbooks.length > 1 ? [`1シートの行数上限（${MAX_ROWS_PER_SHEET.toLocaleString()}行）を超えるため ${built.workbooks.length} ファイルに分割しています。`] : []),
    ];
    const message = `${built.ident.name} ${input.year}年: ${built.model.monthsUsed.length} か月分・${rows.toLocaleString()} 行の解析用Excelを生成しました（${built.workbooks.length} ファイル）。`;

    await withLock(ctx.store, LOCK_NAME, async () => {
      const cur = await readAnalysisState(ctx);
      pushHistory(cur, {
        at: Date.now(),
        kind: 'excel_generate',
        serial: built.ident.serial,
        name: built.ident.name,
        period: `${input.year}年`,
        status: 'success',
        message,
        files: built.workbooks.map((w) => ({ fileName: w.fileName, fileId: '', rows: w.rows, verified: false })),
      });
      await writeAnalysisState(ctx, cur);
    });

    ok(res, {
      serial: built.ident.serial,
      name: built.ident.name,
      year: input.year,
      fileName: built.workbooks[0].fileName,
      partCount: built.workbooks.length,
      rows,
      channels: built.model.channels.map((c) => ({ name: c.name, unit: c.unit, label: c.label })),
      monthsUsed: built.model.monthsUsed,
      notGeneratedMonths: built.notGenerated,
      files: built.workbooks.map((w) => ({ fileName: w.fileName, rows: w.rows, bytes: w.bytes.length, sha256: w.sha256, sheets: w.sheets })),
      sheets: built.workbooks[0].sheets,
      warnings,
      message,
      generatedAt: Date.now(),
    });
  } catch (error) {
    if (error instanceof StoreError) {
      fail(res, 503, { kind: 'config', message: error.message, apiCode: error.code });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '解析用Excelを生成できませんでした。' });
  }
}

/** GET /api/analysis/excel/download?serial=&year=&part=1 — 生成した解析用Excelをそのままダウンロードする */
export async function analysisExcelDownload(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const input = readExcelInput(req, res);
  if (!input) return;
  try {
    const state = await readAnalysisState(ctx);
    const built = await buildExcelFor(ctx, state, input, res);
    if (!built) return;
    const rawPart = Array.isArray(req.query.part) ? req.query.part[0] : req.query.part;
    const partIndex = Math.max(1, Math.min(built.workbooks.length, Number(rawPart ?? 1) || 1));
    const wb = built.workbooks[partIndex - 1];
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="ondotori_${input.year}_${partIndex}.xlsx"; filename*=UTF-8''${encodeURIComponent(wb.fileName)}`);
    res.setHeader('Content-Length', String(wb.bytes.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(wb.bytes);
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '解析用Excelをダウンロードできませんでした。' });
  }
}

/* ================================ ルート: 解析用ExcelをBoxへ保存 ================================ */

export async function analysisExcelSave(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const folder = await readyFolder(res, ctx);
  if (!folder) return;
  const input = readExcelInput(req, res);
  if (!input) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const wantUpdate = body.update === true;

  try {
    const state = await readAnalysisState(ctx);
    const built = await buildExcelFor(ctx, state, input, res);
    if (!built) return;
    const excelFolder = await ensureExcelFolder(ctx, folder, state);
    const prev = state.excel[input.serial]?.[String(input.year)] ?? null;
    const prevSame = prev && prev.folderId === excelFolder.id ? prev : null;
    const cache: FolderFileCache = { files: null };
    const rows = built.workbooks.reduce((sum, w) => sum + w.rows, 0);

    if (wantUpdate && !state.excelUpdateEnabled) {
      fail(res, 409, {
        kind: 'validation',
        message: '既存Excelの更新は無効です。テスト用ファイルで保存と検証が完了してから「既存Excelの更新を有効にする」を押してください。',
      });
      return;
    }

    // 内容が保存済みと完全に同じなら何もしない
    if (
      prevSame &&
      prevSame.verified &&
      prevSame.parts.length === built.workbooks.length &&
      prevSame.parts.every((p, i) => p.verified && p.sha256 === built.workbooks[i].sha256 && p.fileName === built.workbooks[i].fileName)
    ) {
      ok(res, {
        saved: false,
        updated: false,
        unchanged: true,
        verified: true,
        folder: excelFolder,
        parts: prevSame.parts.map((p) => ({ fileName: p.fileName, fileId: p.fileId, rows: p.rows, verified: p.verified })),
        rows: prevSame.rows,
        sheets: prevSame.sheets,
        message: 'Box上の解析用Excelと内容が一致しています（更新は不要です）。',
      });
      return;
    }

    if (prevSame && !wantUpdate) {
      fail(res, 409, {
        kind: 'validation',
        message: '既存の解析用Excelがあります。内容を更新するには「既存Excelを更新」を使ってください（テスト保存で検証が完了するまで更新は無効です）。',
        hint: `既存: ${prevSame.fileName}（${prevSame.verified ? '検証一致' : '検証未完了'}）`,
      });
      return;
    }
    if (wantUpdate) {
      if (!prevSame || !prevSame.verified) {
        fail(res, 409, { kind: 'validation', message: '更新できる検証済みの既存Excelがありません。先に「Boxへ保存」で新規保存してください。' });
        return;
      }
    }

    // 先に全パートの既存ファイルを確認する（途中までアップロードして失敗、を避ける）
    const existingList: Array<{ id: string; sha1: string } | null> = [];
    for (const wb of built.workbooks) {
      const prevPart = prevSame?.parts.find((p) => p.fileName === wb.fileName) ?? null;
      let existing: { id: string; sha1: string } | null = prevPart ? { id: prevPart.fileId, sha1: prevPart.sha1 } : null;
      if (!existing) {
        const files = await folderFiles(ctx, excelFolder.id, cache);
        const found = files.find((f) => f.name === wb.fileName) ?? null;
        if (found) existing = { id: found.id, sha1: found.sha1 };
      }
      if (existing && !wantUpdate) {
        fail(res, 409, {
          kind: 'validation',
          message: `保存先フォルダに同名のファイル（${wb.fileName}）が既にあります。無条件には上書きしません。`,
          hint: '既存Excelを更新（有効化後）するか、保存先フォルダを変更してください。',
        });
        return;
      }
      existingList.push(existing);
    }

    const parts: ExcelPartRef[] = [];
    for (let i = 0; i < built.workbooks.length; i += 1) {
      const wb = built.workbooks[i];
      const existing = existingList[i];
      let uploaded: { id: string; sha1: string };
      try {
        uploaded = existing
          ? await uploadBoxFileVersion(ctx.env, ctx.store, {
              fileId: existing.id,
              fileName: wb.fileName,
              content: wb.bytes,
              contentType: XLSX_MIME,
              ifMatch: existing.sha1,
            })
          : await uploadBoxFile(ctx.env, ctx.store, { folderId: excelFolder.id, fileName: wb.fileName, content: wb.bytes, contentType: XLSX_MIME });
      } catch (error) {
        if (error instanceof BoxApiError && error.status === 412) {
          fail(res, 409, {
            kind: 'validation',
            message: 'Box側でファイルが更新されました（更新競合）。時間をおいて再読み込みし、やり直してください。',
            hint: wb.fileName,
          });
          return;
        }
        if (error instanceof BoxApiError && error.status === 409) {
          fail(res, 409, {
            kind: 'validation',
            message: `保存先フォルダに同名のファイル（${wb.fileName}）が既にあります。無条件には上書きしません。`,
          });
          return;
        }
        throw error;
      }
      if (cache.files && !existing) cache.files.push({ id: uploaded.id, name: wb.fileName, sha1: uploaded.sha1, size: wb.bytes.length });

      // 保存後に再取得して、バイト数・SHA-256・シート名・行数を照合する
      let verified = false;
      let verifyError: string | null = null;
      try {
        const back = await downloadBoxFile(ctx.env, ctx.store, uploaded.id);
        const shaOk = sha256Hex(back.bytes) === wb.sha256 && back.bytes.length === wb.bytes.length;
        let sheetOk = false;
        let detail = '';
        try {
          const summary = readXlsxSummary(back.bytes).sheets;
          sheetOk = summary.length === wb.sheets.length && summary.every((s, idx) => s.name === wb.sheets[idx].name && s.rowCount - 1 === wb.sheets[idx].rows);
          if (!sheetOk) detail = `シート構成が一致しません（取得: ${summary.map((s) => `${s.name}:${s.rowCount - 1}行`).join(', ')}）`;
        } catch (error) {
          detail = errorInfo(error).message;
        }
        verified = shaOk && sheetOk;
        if (!verified) verifyError = `検証不一致（${detail || 'SHA-256 または バイト数が一致しません'}）`;
      } catch (error) {
        verifyError = `再取得できませんでした: ${errorInfo(error).message}`;
      }
      const prevPart = prevSame?.parts.find((p) => p.fileName === wb.fileName) ?? null;
      parts.push({
        fileName: wb.fileName,
        fileId: uploaded.id,
        sha1: uploaded.sha1,
        sha256: wb.sha256,
        bytes: wb.bytes.length,
        rows: wb.rows,
        sheets: wb.sheets,
        verified,
        verifyError,
        version: (prevPart?.version ?? 0) + 1,
      });
    }

    const allVerified = parts.every((p) => p.verified);
    const now = Date.now();
    const ref: ExcelRef = {
      serial: built.ident.serial,
      year: input.year,
      fileName: parts[0].fileName,
      folderId: excelFolder.id,
      folderName: excelFolder.name,
      parts,
      rows,
      sheets: parts[0].sheets,
      verified: allVerified,
      generatedAt: now,
      savedAt: now,
      verifiedAt: allVerified ? now : null,
    };
    const message = allVerified
      ? `${built.ident.name} ${input.year}年: 解析用Excelを${excelFolder.name}へ${wantUpdate ? '新しいバージョンとして更新' : '保存'}し、再取得して一致を確認しました（${parts.length}ファイル・${rows.toLocaleString()}行・シート: ${parts[0].sheets.map((s) => s.name).join(', ')}）。`
      : `${built.ident.name} ${input.year}年: 保存しましたが検証に失敗しました: ${parts.find((p) => !p.verified)?.verifyError ?? ''}`;

    await withLock(ctx.store, LOCK_NAME, async () => {
      const cur = await readAnalysisState(ctx);
      cur.excelFolder = { id: excelFolder.id, name: excelFolder.name };
      cur.excel[built.ident.serial] = cur.excel[built.ident.serial] ?? {};
      cur.excel[built.ident.serial][String(input.year)] = ref;
      pushHistory(cur, {
        at: now,
        kind: wantUpdate ? 'excel_update' : 'excel_save',
        serial: built.ident.serial,
        name: built.ident.name,
        period: `${input.year}年`,
        status: allVerified ? 'success' : 'failed',
        message,
        files: parts.map((p) => ({ fileName: p.fileName, fileId: p.fileId, rows: p.rows, verified: p.verified })),
      });
      await writeAnalysisState(ctx, cur);
    });

    ok(res, {
      saved: true,
      updated: Boolean(wantUpdate),
      unchanged: false,
      verified: allVerified,
      folder: excelFolder,
      parts: parts.map((p) => ({ fileName: p.fileName, fileId: p.fileId, rows: p.rows, verified: p.verified, verifyError: p.verifyError })),
      rows,
      sheets: parts[0].sheets,
      message,
    });
  } catch (error) {
    if (error instanceof StoreError) {
      fail(res, 503, { kind: 'config', message: error.message, apiCode: error.code });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '解析用Excelを保存できませんでした。' });
  }
}

/* ================================ ルート: 保存先フォルダ・更新の有効化 ================================ */

/** POST /api/analysis/excel/folder { folderId?: string } — 解析用Excelの保存先を変更する（空なら自動に戻す） */
export async function analysisExcelFolder(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const folderId = typeof body.folderId === 'string' ? body.folderId.trim() : '';
  try {
    if (folderId === '') {
      await withLock(ctx.store, LOCK_NAME, async () => {
        const cur = await readAnalysisState(ctx);
        cur.excelFolder = null;
        await writeAnalysisState(ctx, cur);
      });
      ok(res, { excelFolder: null, message: '保存先を自動（バックアップ先フォルダ直下の「解析用Excel」）に戻しました。' });
      return;
    }
    if (!/^[0-9A-Za-z_-]{1,32}$/.test(folderId)) {
      fail(res, 400, { kind: 'validation', message: 'BoxのフォルダIDの形式が正しくありません。' });
      return;
    }
    const info = await getBoxFolder(ctx.env, ctx.store, folderId);
    if (info.canUpload === false) {
      fail(res, 400, { kind: 'validation', message: 'このフォルダには書き込み権限がありません。別のフォルダを指定してください。' });
      return;
    }
    await withLock(ctx.store, LOCK_NAME, async () => {
      const cur = await readAnalysisState(ctx);
      cur.excelFolder = { id: info.id, name: info.name };
      await writeAnalysisState(ctx, cur);
    });
    ok(res, { excelFolder: { id: info.id, name: info.name }, message: `解析用Excelの保存先を「${info.name}」に変更しました。` });
  } catch (error) {
    if (error instanceof BoxApiError) {
      fail(res, error.status === 404 ? 404 : 502, { kind: 'validation', message: error.message });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '保存先フォルダを変更できませんでした。' });
  }
}

/** POST /api/analysis/update-policy { enabled: boolean } — 既存Excelの更新の有効／無効（検証済みExcelがあるときだけ有効にできる） */
export async function analysisUpdatePolicy(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.enabled !== 'boolean') {
    fail(res, 400, { kind: 'validation', message: 'enabled は true / false で指定してください。' });
    return;
  }
  try {
    const state = await readAnalysisState(ctx);
    const verifiedCount = Object.values(state.excel).reduce((sum, byYear) => sum + Object.values(byYear).filter((e) => e.verified).length, 0);
    if (body.enabled && verifiedCount === 0) {
      fail(res, 409, {
        kind: 'validation',
        message: '先にテスト用の解析用Excelを「Boxへ保存」して、再取得した内容の検証が一致することを確認してください。',
      });
      return;
    }
    await withLock(ctx.store, LOCK_NAME, async () => {
      const cur = await readAnalysisState(ctx);
      cur.excelUpdateEnabled = body.enabled === true;
      await writeAnalysisState(ctx, cur);
    });
    ok(res, {
      excelUpdateEnabled: body.enabled === true,
      verifiedCount,
      message: body.enabled
        ? '既存Excelの更新を有効にしました（Boxの新バージョンとして保存し、旧版はBoxが保持します）。'
        : '既存Excelの更新を無効にしました。',
    });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '更新の設定を保存できませんでした。' });
  }
}

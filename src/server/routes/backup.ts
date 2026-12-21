/**
 * v1.3.0: 日次自動バックアップ（Supabase を使わず Box へ直接保存）
 *
 * 処理の流れ（1台・1日ごとに完結させ、失敗した日だけを次回やり直す）
 *   1. 登録機器の「その日（JST）」の観測データを /v1/devices/data から取得（6万件超は分割取得）
 *   2. Box の既存日次CSV（v1.4.0 以降は グループ名_機器名_yyyymmdd.csv。旧 ondotori_<serial>_<date>.csv も読む）があれば読み込み、
 *      (観測日時, チャンネル名) をキーに照合する（同じ行を二重に保存しない）
 *        - 値が同じ → 何もしない
 *        - 値が違う → 新しい値に更新し、変更履歴（_history.csv）へ追記
 *        - 取得値が空 → 既存の値を消さない
 *   3. 変化がある日だけ Box へ保存（新規 or ファイルの新バージョン）
 *   4. 保存後に再取得して「件数・観測期間・チェックサム（SHA-256）・バイト数」を照合し、
 *      すべて一致したときだけ「バックアップ完了」として状態を更新する
 *   5. 失敗した日は「対象機器と失敗期間」を記録し、次回（または再実行）で必ず再取得する
 *
 * 保存先・状態
 *   - 設定と状態は Upstash Redis に AES-256-GCM で暗号化して保存（BOX_TOKEN_ENCRYPTION_KEY を再利用）
 *   - 日ごとのファイル索引（fileId / SHA-256 / 件数 / 期間）は同じ Upstash に平文 JSON（秘密情報なし）
 *   - Supabase はこの経路では一切使用しない（既存の Supabase コード・データは変更しない）
 */
import { createHash } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, normaliseSerial, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { chainSelf, cronAuthorized, cronSecretMissing } from './cron.js';
import { readCredentials, WebStorageError, wsRequest } from '../lib/webstorage.js';
import {
  BoxApiError,
  downloadBoxFile,
  listBoxFiles,
  uploadBoxFile,
  uploadBoxFileVersion,
  type BoxFileEntry,
} from '../lib/box/client.js';
import {
  boxConfigStatus,
  boxEnv,
  decryptJson,
  encryptJson,
  parseEncryptionKey,
  type BoxEnv,
} from '../lib/box/config.js';
import { readConnection } from '../lib/box/oauth.js';
import { resolveTokenStore, StoreError, withLock, type TokenStore } from '../lib/box/store.js';
import { accumulateDay, readMonthlyCsvState, verifyMonthlyCsv, yyyymmOf, type MonthlyCsvRef } from './monthlyCsv.js';

/* ================================ 定数 ================================ */

const SETTINGS_KEY = 'ondotori:backup:settings:v1';
const STATE_KEY = 'ondotori:backup:state:v1';
const AAD_SETTINGS = 'ondotori-backup-settings-v1';
const AAD_STATE = 'ondotori-backup-state-v1';
const INDEX_PREFIX = 'ondotori:backup:file:v1:';
const RUN_LOCK_NAME = 'ondotori:backup:lock:run';
const STATE_LOCK_NAME = 'ondotori:backup:lock:state';

/** Vercel Cron（Hobby）のスケジュール。UTC 21:00 = 翌日 06:00 JST（Hobby は ±59 分ずれる） */
export const BACKUP_CRON_SCHEDULE = '0 21 * * *';
export const BACKUP_CRON_LABEL = '毎日 06:00 JST（Hobby プランは 06:00〜06:59 の間に実行）';

const JST_OFFSET_SEC = 9 * 3600;
const DAY_SEC = 86400;
const MAX_CHANNELS = 8;
const MAX_NUMBER = 65535;
const MAX_PAGES_PER_DAY = 6;
const MAX_RUN_DAYS_PER_DEVICE = 62;
const RATE_GAP_MS = 3200;
const MAX_STORED_FAILURES = 20;
const MAX_RUN_HISTORY = 30;
const MAX_RECENT_FILES = 120;
const HISTORY_SUFFIX = '_history.csv';

const DEFAULT_INTERVAL_HOURS = 24;
const DEFAULT_OVERLAP_HOURS = 48;
const DEFAULT_INITIAL_LOOKBACK_HOURS = 72;
const MIN_INTERVAL_HOURS = 1;
const MAX_INTERVAL_HOURS = 168;
const MIN_OVERLAP_HOURS = 1;
const MAX_OVERLAP_HOURS = 336;
const MAX_LOOKBACK_HOURS = 720;

const DAILY_HEADER = ['観測機器名', 'シリアル番号', '観測日時', 'チャンネル名', '測定値', '単位', '取得日時'];

/* ================================ 型 ================================ */

export interface BackupTargetDevice {
  serial: string;
  name: string;
  /** T&D WebStorage のグループ名（ファイル名 グループ名_機器名_yyyymmdd.csv に使う） */
  groupName?: string;
  enabled: boolean;
  /** 機器ごとの取得間隔（省略時は設定の intervalHours） */
  intervalHours: number | null;
}

export interface BackupSettings {
  version: 1;
  enabled: boolean;
  intervalHours: number;
  overlapHours: number;
  initialLookbackHours: number;
  devices: BackupTargetDevice[];
  updatedAt: number;
}

export interface BackupFailure {
  /** 取得できなかった期間（UNIX秒） */
  from: number;
  to: number;
  code: string;
  message: string;
  at: number;
  attempts: number;
}

export interface DeviceBackupState {
  serial: string;
  name: string;
  intervalHours: number;
  lastAttemptAt: number | null;
  /** 最後に観測データを取得できた日時 */
  lastFetchAt: number | null;
  /** 最後に Box への保存と検証が完了した日時 */
  lastBackupAt: number | null;
  /** この時刻までのデータが Box に保存・検証済み（UNIX秒） */
  coveredUntil: number | null;
  /** 時間予算で中断したときの再開位置（UNIX秒）。null なら通常の開始位置 */
  resumeAt: number | null;
  nextRunAt: number | null;
  savedRows: number;
  correctedRows: number;
  missingRows: number;
  daysWithoutData: number;
  lastError: { code: string; message: string; at: number; from?: number; to?: number } | null;
  failures: BackupFailure[];
}

export interface RecentFileRef {
  serial: string;
  date: string;
  fileId: string;
  fileName: string;
  sha256: string;
  rows: number;
  bytes: number;
  firstAt: string | null;
  lastAt: string | null;
  verifiedAt: number;
}

export interface BackupState {
  version: 1;
  running: boolean;
  runStartedAt: number | null;
  lastRunAt: number | null;
  lastRunStatus: 'success' | 'partial' | 'failed' | 'skipped' | null;
  lastRunMessage: string | null;
  lastFetchAt: number | null;
  lastBackupAt: number | null;
  lastError: { code: string; message: string; at: number } | null;
  totals: { savedRows: number; correctedRows: number; missingRows: number };
  devices: Record<string, DeviceBackupState>;
  recentFiles: RecentFileRef[];
  /** v1.3.0: バックアップ履歴（実行ごとの結果。最大 MAX_RUN_HISTORY 件） */
  runs: RunRecord[];
  updatedAt: number;
}

/** 実行1回の中の、保存・検証した1ファイル分 */
export interface RunRecordFile {
  serial: string;
  date: string;
  fileName: string;
  fileId: string;
  rows: number;
  verified: boolean;
  verifyError: string | null;
  verifiedAt: number | null;
}

export interface RunRecordDevice {
  serial: string;
  name: string;
  status: 'ok' | 'partial' | 'failed' | 'skipped';
  daysProcessed: number;
  rowsAdded: number;
  rowsCorrected: number;
  missingRows: number;
  message: string;
  files: RunRecordFile[];
}

export interface RunRecord {
  at: number;
  finishedAt: number;
  trigger: 'cron' | 'manual' | 'retry';
  status: 'success' | 'partial' | 'failed' | 'skipped';
  message: string;
  devices: RunRecordDevice[];
}

interface DayIndex {
  version: 1;
  serial: string;
  date: string;
  fileName: string;
  fileId: string;
  sha256: string;
  sha1: string;
  bytes: number;
  rows: number;
  missing: number;
  firstAt: string | null;
  lastAt: string | null;
  versionNumber: number;
  verified: boolean;
  verifyError: string | null;
  historyFileId: string | null;
  historySha256: string | null;
  historyRows: number;
  updatedAt: number;
  verifiedAt: number | null;
}

interface CsvRow {
  deviceName: string;
  serial: string;
  observedAt: string;
  channel: string;
  value: string;
  unit: string;
  fetchedAt: string;
  /** 並び順用（既存CSVから読んだ行は -1） */
  chIndex: number;
}

interface HistoryChange {
  observedAt: string;
  channel: string;
  revision: number;
  oldValue: string;
  newValue: string;
  oldFetchedAt: string;
  newFetchedAt: string;
}

export interface BackupContext {
  env: BoxEnv;
  store: TokenStore;
  key: Buffer;
}

export interface DeviceRunResult {
  serial: string;
  name: string;
  status: 'ok' | 'partial' | 'failed' | 'skipped';
  daysProcessed: number;
  rowsAdded: number;
  rowsCorrected: number;
  missingRows: number;
  message: string;
  failures: Array<{ from: number; to: number; code: string; message: string }>;
  /** v1.3.0: この実行で保存・検証した日次ファイル */
  files: RunRecordFile[];
}

export interface BackupRunSummary {
  status: 'success' | 'partial' | 'failed' | 'skipped' | 'busy';
  trigger: 'cron' | 'manual' | 'retry';
  startedAt: number;
  finishedAt: number;
  message: string;
  devices: DeviceRunResult[];
  needsResume: boolean;
  totals: { savedRows: number; correctedRows: number; missingRows: number };
  lastBackupAt: number | null;
  lastFetchAt: number | null;
}

/* ================================ 小道具 ================================ */

const sha256Hex = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** UNIX秒 → JST の YYYY-MM-DD HH:mm:ss（測定値は文字列のまま扱い、数値に直さない） */
export function jstDateTime(epochSec: number): string {
  return new Date((epochSec + JST_OFFSET_SEC) * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

export function jstDateOf(epochSec: number): string {
  return new Date((epochSec + JST_OFFSET_SEC) * 1000).toISOString().slice(0, 10);
}

/** JST の日付（YYYY-MM-DD）の 00:00:00 を UNIX秒で返す */
export function jstDayStartSec(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000) - JST_OFFSET_SEC;
}

function nextDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + 1);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function parseCsv(text: string): string[][] {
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

function buildDailyCsv(rows: CsvRow[]): string {
  const lines = [DAILY_HEADER.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([r.deviceName, r.serial, r.observedAt, r.channel, r.value, r.unit, r.fetchedAt].map(csvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function sortRows(rows: CsvRow[]): CsvRow[] {
  return [...rows].sort((a, b) => {
    if (a.observedAt !== b.observedAt) return a.observedAt < b.observedAt ? -1 : 1;
    if (a.chIndex !== b.chIndex) return a.chIndex - b.chIndex;
    return a.channel.localeCompare(b.channel, 'ja');
  });
}

/** ファイル名に使えない文字を安全に置換する（v1.4.0: 解析用Excel・月次CSVと共通の規則） */
export function sanitizeFileNamePart(raw: string, fallback: string): string {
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

/** 原本CSVのファイル名のベース: グループ名_機器名（同名機器がある場合は _シリアル番号） */
export function dailyFileNameBase(groupName: string, name: string, serial: string, collide: boolean): string {
  const group = sanitizeFileNamePart(groupName, '未分類');
  const label = sanitizeFileNamePart(name, serial);
  return `${group}_${label}${collide ? `_${serial}` : ''}`;
}

interface DeviceDirectoryEntry {
  serial: string;
  name: string;
  groupName: string;
}

/** T&D WebStorage の登録機器（グループ名・機器名）。取得できない場合は null（保存済みの名前で続行） */
async function fetchDeviceDirectory(
  creds: { apiKey: string; loginId: string; loginPass: string },
): Promise<Map<string, DeviceDirectoryEntry> | null> {
  try {
    const result = await wsRequest<{ devices?: Array<{ serial?: string; name?: string; group?: { name?: string } }> }>('/devices/current', {
      'api-key': creds.apiKey,
      'login-id': creds.loginId,
      'login-pass': creds.loginPass,
    });
    const map = new Map<string, DeviceDirectoryEntry>();
    for (const d of result.data.devices ?? []) {
      const serial = String(d.serial ?? '').trim().toUpperCase();
      if (!/^[0-9A-Z]{8}$/.test(serial)) continue;
      map.set(serial, { serial, name: String(d.name ?? '').trim(), groupName: String(d.group?.name ?? '').trim() });
    }
    return map;
  } catch {
    return null;
  }
}

export function errorInfo(error: unknown): { code: string; message: string } {
  if (error instanceof BoxApiError) return { code: `box_${error.code}`, message: error.message };
  if (error instanceof WebStorageError) return { code: `webstorage_${error.kind}`, message: error.message };
  if (error instanceof StoreError) return { code: error.code, message: error.message };
  if (error instanceof Error) return { code: 'error', message: error.message };
  return { code: 'error', message: '予期しないエラーが発生しました。' };
}

/* ================================ 設定・状態の保存 ================================ */

function defaultSettings(): BackupSettings {
  return {
    version: 1,
    enabled: false,
    intervalHours: DEFAULT_INTERVAL_HOURS,
    overlapHours: DEFAULT_OVERLAP_HOURS,
    initialLookbackHours: DEFAULT_INITIAL_LOOKBACK_HOURS,
    devices: [],
    updatedAt: 0,
  };
}

function defaultState(): BackupState {
  return {
    version: 1,
    running: false,
    runStartedAt: null,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunMessage: null,
    lastFetchAt: null,
    lastBackupAt: null,
    lastError: null,
    totals: { savedRows: 0, correctedRows: 0, missingRows: 0 },
    devices: {},
    recentFiles: [],
    runs: [],
    updatedAt: Date.now(),
  };
}

function emptyDeviceState(serial: string, name: string, intervalHours: number): DeviceBackupState {
  return {
    serial,
    name,
    intervalHours,
    lastAttemptAt: null,
    lastFetchAt: null,
    lastBackupAt: null,
    coveredUntil: null,
    resumeAt: null,
    nextRunAt: null,
    savedRows: 0,
    correctedRows: 0,
    missingRows: 0,
    daysWithoutData: 0,
    lastError: null,
    failures: [],
  };
}

export async function readSettings(
  env: BoxEnv,
  store: TokenStore,
  key: Buffer,
): Promise<{ settings: BackupSettings; corrupt: boolean }> {
  const raw = await store.get(SETTINGS_KEY);
  if (!raw) return { settings: defaultSettings(), corrupt: false };
  try {
    const parsed = decryptJson<BackupSettings>(raw, key, AAD_SETTINGS);
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.devices)) return { settings: defaultSettings(), corrupt: true };
    void env;
    return { settings: { ...defaultSettings(), ...parsed }, corrupt: false };
  } catch {
    return { settings: defaultSettings(), corrupt: true };
  }
}

async function writeSettings(env: BoxEnv, store: TokenStore, key: Buffer, settings: BackupSettings): Promise<void> {
  void env;
  settings.updatedAt = Date.now();
  await store.set(SETTINGS_KEY, encryptJson(settings, key, AAD_SETTINGS));
}

export async function readState(env: BoxEnv, store: TokenStore, key: Buffer): Promise<BackupState> {
  const raw = await store.get(STATE_KEY);
  if (!raw) return defaultState();
  try {
    const parsed = decryptJson<BackupState>(raw, key, AAD_STATE);
    if (!parsed || parsed.version !== 1 || typeof parsed.devices !== 'object' || parsed.devices === null) return defaultState();
    void env;
    return { ...defaultState(), ...parsed, totals: { ...defaultState().totals, ...(parsed.totals ?? {}) }, devices: parsed.devices, runs: Array.isArray(parsed.runs) ? parsed.runs : [] };
  } catch {
    return defaultState();
  }
}

async function writeState(env: BoxEnv, store: TokenStore, key: Buffer, state: BackupState): Promise<void> {
  void env;
  state.updatedAt = Date.now();
  await store.set(STATE_KEY, encryptJson(state, key, AAD_STATE));
}

/** v1.5.0: ホームの月次バックアップが保存・検証した日次CSVを、自動バックアップと同じ「最近のファイル」へ記録する */
export async function recordRecentDailyFile(ctx: BackupContext, entry: RecentFileRef): Promise<void> {
  await withLock(ctx.store, STATE_LOCK_NAME, async () => {
    const state = await readState(ctx.env, ctx.store, ctx.key);
    state.recentFiles = [
      ...state.recentFiles.filter((f) => !(f.serial === entry.serial && f.date === entry.date)),
      entry,
    ].slice(-MAX_RECENT_FILES);
    state.updatedAt = Date.now();
    await writeState(ctx.env, ctx.store, ctx.key, state);
  });
}

async function persistState(ctx: BackupContext, state: BackupState): Promise<void> {
  await withLock(ctx.store, STATE_LOCK_NAME, async () => {
    await writeState(ctx.env, ctx.store, ctx.key, state);
  });
}

function indexKey(serial: string, date: string): string {
  return `${INDEX_PREFIX}${serial}:${date}`;
}

async function readIndex(store: TokenStore, serial: string, date: string): Promise<DayIndex | null> {
  const raw = await store.get(indexKey(serial, date));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as DayIndex;
    if (!parsed || parsed.version !== 1 || typeof parsed.fileId !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeIndex(store: TokenStore, index: DayIndex): Promise<void> {
  await store.set(indexKey(index.serial, index.date), JSON.stringify(index));
}

/* ================================ T&D WebStorage 取得 ================================ */

interface WsDataResponse {
  serial?: string;
  model?: string;
  name?: string;
  channel?: Array<{ num?: string; name?: string; unit?: string }>;
  data?: Array<Record<string, string | undefined>>;
}

export interface ApiDayData {
  name: string;
  model: string;
  channels: Array<{ name: string; unit: string }>;
  points: Array<{ t: number; values: string[] }>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let lastDataCallAt = 0;
async function pace(): Promise<void> {
  const wait = lastDataCallAt + RATE_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastDataCallAt = Date.now();
}

/** 1日（JST の 00:00〜23:59:59）分の観測データを取得する。65,535件を超える場合は古い方向へ分割。 */
export async function fetchDay(
  creds: { apiKey: string; loginId: string; loginPass: string },
  serial: string,
  fromSec: number,
  toSec: number,
): Promise<ApiDayData> {
  const collected = new Map<number, string[]>();
  let channels: Array<{ name: string; unit: string }> | null = null;
  let name = '';
  let model = '';
  let maxCh = 0;
  let cursorTo = toSec;

  for (let page = 0; page < MAX_PAGES_PER_DAY; page += 1) {
    await pace();
    const result = await wsRequest<WsDataResponse>('/devices/data', {
      'api-key': creds.apiKey,
      'login-id': creds.loginId,
      'login-pass': creds.loginPass,
      'remote-serial': serial,
      'unixtime-from': fromSec,
      'unixtime-to': cursorTo,
      number: MAX_NUMBER,
      type: 'json',
    });
    const payload = result.data;
    if (payload.name) name = String(payload.name);
    if (payload.model) model = String(payload.model);
    if (Array.isArray(payload.channel) && payload.channel.length > 0) {
      channels = payload.channel.map((ch, index) => ({
        name: String(ch.name ?? '').trim() || `CH${index + 1}`,
        unit: String(ch.unit ?? '').trim(),
      }));
    }
    const rows = payload.data ?? [];
    let oldest: number | null = null;
    for (const row of rows) {
      const t = Number(row.unixtime);
      if (!Number.isFinite(t)) continue;
      if (oldest === null || t < oldest) oldest = t;
      const values: string[] = [];
      for (let i = 1; i <= MAX_CHANNELS; i += 1) {
        const raw = row[`ch${i}`];
        values.push(raw === undefined || raw === null ? '' : String(raw).trim());
      }
      let lastNonEmpty = 0;
      for (let i = 0; i < values.length; i += 1) if (values[i] !== '') lastNonEmpty = i + 1;
      if (lastNonEmpty > maxCh) maxCh = lastNonEmpty;
      collected.set(t, values);
    }
    if (rows.length < MAX_NUMBER || oldest === null || oldest <= fromSec) break;
    cursorTo = oldest - 1;
  }

  const channelCount = Math.max(channels?.length ?? 0, maxCh);
  const finalChannels: Array<{ name: string; unit: string }> = [];
  for (let i = 0; i < channelCount; i += 1) {
    finalChannels.push(channels?.[i] ?? { name: `CH${i + 1}`, unit: '' });
  }
  const points = [...collected.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, values]) => ({ t, values: values.slice(0, channelCount) }));
  return { name, model, channels: finalChannels, points };
}

/* ================================ Box ファイル操作 ================================ */

export interface FolderFileCache {
  files: BoxFileEntry[] | null;
}

async function findBoxFileByName(
  ctx: BackupContext,
  folderId: string,
  name: string,
  cache: FolderFileCache,
): Promise<BoxFileEntry | null> {
  if (cache.files === null) {
    cache.files = await listBoxFiles(ctx.env, ctx.store, folderId);
  }
  return cache.files.find((f) => f.name === name) ?? null;
}

async function uploadFolderFile(
  ctx: BackupContext,
  folderId: string,
  input: { fileName: string; content: Buffer; contentType: string; existingFileId: string | null },
  cache: FolderFileCache,
): Promise<{ id: string; sha1: string; size: number; created: boolean }> {
  if (input.existingFileId) {
    const res = await uploadBoxFileVersion(ctx.env, ctx.store, {
      fileId: input.existingFileId,
      fileName: input.fileName,
      content: input.content,
      contentType: input.contentType,
    });
    return { id: res.id, sha1: res.sha1, size: res.size, created: false };
  }
  const res = await uploadBoxFile(ctx.env, ctx.store, {
    folderId,
    fileName: input.fileName,
    content: input.content,
    contentType: input.contentType,
  });
  if (cache.files) cache.files.push({ id: res.id, name: res.name, sha1: res.sha1, size: res.size });
  return { id: res.id, sha1: res.sha1, size: res.size, created: true };
}

interface StoredSnapshot {
  sha256: string;
  bytes: number;
  rows: number;
  missing: number;
  firstAt: string | null;
  lastAt: string | null;
}

/** 保存済みCSVを再取得して、件数・観測期間・チェックサム・バイト数を照合する */
async function verifyStoredFile(
  ctx: BackupContext,
  fileId: string,
  localBytes: Buffer,
  expected: { rows: number; firstAt: string | null; lastAt: string | null },
): Promise<{ ok: boolean; checks: { checksum: boolean; bytes: boolean; rows: boolean; period: boolean }; snapshot: StoredSnapshot; detail: string }> {
  const downloaded = await downloadBoxFile(ctx.env, ctx.store, fileId);
  const sha256 = sha256Hex(downloaded.bytes);
  const parsed = parseCsv(downloaded.bytes.toString('utf8'));
  const body = parsed.slice(1).filter((r) => r.length >= 7 && r[2] !== '');
  const times = body.map((r) => r[2]).sort();
  const snapshot: StoredSnapshot = {
    sha256,
    bytes: downloaded.bytes.length,
    rows: body.length,
    missing: body.filter((r) => (r[4] ?? '') === '').length,
    firstAt: times.length > 0 ? times[0] : null,
    lastAt: times.length > 0 ? times[times.length - 1] : null,
  };
  const checks = {
    checksum: sha256 === sha256Hex(localBytes),
    bytes: downloaded.bytes.length === localBytes.length,
    rows: snapshot.rows === expected.rows,
    period: snapshot.firstAt === expected.firstAt && snapshot.lastAt === expected.lastAt,
  };
  const okAll = checks.checksum && checks.bytes && checks.rows && checks.period;
  const detail = okAll
    ? `再取得したCSVが一致（${snapshot.rows}件・${snapshot.firstAt ?? '-'}〜${snapshot.lastAt ?? '-'}・SHA-256 ${sha256.slice(0, 12)}…）`
    : `検証不一致（チェックサム:${checks.checksum ? 'OK' : 'NG'} バイト数:${checks.bytes ? 'OK' : 'NG'} 件数:${snapshot.rows}/${expected.rows} 期間:${snapshot.firstAt ?? '-'}〜${snapshot.lastAt ?? '-'}）`;
  return { ok: okAll, checks, snapshot, detail };
}

/* ================================ 1日分の処理 ================================ */

export interface DayOutcome {
  index: DayIndex;
  added: number;
  corrected: number;
  missingDelta: number;
  uploaded: boolean;
  verified: boolean;
  message: string;
}

export async function processDay(
  ctx: BackupContext,
  folderId: string,
  target: BackupTargetDevice,
  date: string,
  api: ApiDayData,
  fetchedAtJst: string,
  fileBase: string,
  cache: FolderFileCache,
): Promise<DayOutcome> {
  const serial = target.serial;
  // v1.4.0: 原本CSVの名前は「グループ名_機器名_yyyymmdd.csv」。旧形式（ondotori_<serial>_<date>.csv）も探す
  const fileName = `${fileBase}_${date.replace(/-/g, '')}.csv`;
  const legacyName = `ondotori_${serial}_${date}.csv`;
  let index = await readIndex(ctx.store, serial, date);
  let existingFileId: string | null = index?.fileId ?? null;

  // 索引が無い（初回・索引消失）場合は Box の同名ファイルを探す（二重作成・409 を避ける）
  if (!existingFileId) {
    const found = (await findBoxFileByName(ctx, folderId, fileName, cache)) ?? (await findBoxFileByName(ctx, folderId, legacyName, cache));
    if (found) existingFileId = found.id;
  }

  const existingRows = new Map<string, CsvRow>();
  if (existingFileId) {
    try {
      const downloaded = await downloadBoxFile(ctx.env, ctx.store, existingFileId);
      const parsed = parseCsv(downloaded.bytes.toString('utf8'));
      for (const r of parsed.slice(1)) {
        if (r.length < 7 || r[2] === '') continue;
        const row: CsvRow = {
          deviceName: r[0] ?? '',
          serial: r[1] ?? serial,
          observedAt: r[2] ?? '',
          channel: r[3] ?? '',
          value: r[4] ?? '',
          unit: r[5] ?? '',
          fetchedAt: r[6] ?? '',
          chIndex: -1,
        };
        existingRows.set(`${row.observedAt}|${row.channel}`, row);
      }
    } catch (error) {
      if (error instanceof BoxApiError && error.status === 404) {
        existingFileId = null; // Box 側で消されている → 新規作成として扱う
      } else {
        throw error;
      }
    }
  }

  const deviceName = api.name.trim() || target.name || index?.fileName || serial;
  const merged = new Map<string, CsvRow>(existingRows);
  const changes: HistoryChange[] = [];
  let added = 0;
  let corrected = 0;

  for (const point of api.points) {
    const observedAt = jstDateTime(point.t);
    for (let i = 0; i < api.channels.length; i += 1) {
      const channel = api.channels[i];
      const value = point.values[i] ?? '';
      const key = `${observedAt}|${channel.name}`;
      const prev = merged.get(key);
      if (!prev) {
        merged.set(key, {
          deviceName,
          serial,
          observedAt,
          channel: channel.name,
          value,
          unit: channel.unit,
          fetchedAt: fetchedAtJst,
          chIndex: i,
        });
        added += 1;
        continue;
      }
      if (prev.value === value) continue;
      if (value === '') continue; // 取得値が空 → 既存の値を消さない
      changes.push({
        observedAt,
        channel: channel.name,
        revision: 0,
        oldValue: prev.value,
        newValue: value,
        oldFetchedAt: prev.fetchedAt,
        newFetchedAt: fetchedAtJst,
      });
      merged.set(key, { ...prev, deviceName: prev.deviceName || deviceName, value, unit: prev.unit || channel.unit, fetchedAt: fetchedAtJst });
      corrected += 1;
    }
  }

  const rows = sortRows([...merged.values()]);
  const missing = rows.filter((r) => r.value === '').length;

  // 変化なし → アップロードせず、既存の検証状態だけを更新する
  if (existingFileId && added === 0 && corrected === 0 && index && index.verified) {
    index.updatedAt = Date.now();
    await writeIndex(ctx.store, index);
    return {
      index,
      added: 0,
      corrected: 0,
      missingDelta: 0,
      uploaded: false,
      verified: true,
      message: '既存データと一致（変化なし・アップロード不要）',
    };
  }

  // 空の日（データ0件）で既存ファイルも無い → ファイルを作らない
  if (rows.length === 0) {
    const emptyIndex: DayIndex = {
      version: 1,
      serial,
      date,
      fileName,
      fileId: '',
      sha256: '',
      sha1: '',
      bytes: 0,
      rows: 0,
      missing: 0,
      firstAt: null,
      lastAt: null,
      versionNumber: 0,
      verified: true,
      verifyError: null,
      historyFileId: index?.historyFileId ?? null,
      historySha256: index?.historySha256 ?? null,
      historyRows: index?.historyRows ?? 0,
      updatedAt: Date.now(),
      verifiedAt: Date.now(),
    };
    await writeIndex(ctx.store, emptyIndex);
    return { index: emptyIndex, added: 0, corrected: 0, missingDelta: 0, uploaded: false, verified: true, message: 'この日の観測データは0件でした' };
  }

  // 変更履歴（値の訂正があった日だけ _history.csv を作る。追記のみ・再実行しても重複しない）
  let historyFileId: string | null = index?.historyFileId ?? null;
  let historySha256: string | null = index?.historySha256 ?? null;
  let historyRows: number = index?.historyRows ?? 0;
  if (changes.length > 0) {
    const h = await appendHistory(ctx, folderId, serial, date, changes, cache, historyFileId);
    historyFileId = h.fileId;
    historySha256 = h.sha256;
    historyRows = h.rows;
  }

  const csvText = buildDailyCsv(rows);
  const localBytes = Buffer.from(csvText, 'utf8');
  const localSha256 = sha256Hex(localBytes);
  const firstAt = rows[0]?.observedAt ?? null;
  const lastAt = rows[rows.length - 1]?.observedAt ?? null;

  const uploaded = await uploadFolderFile(
    ctx,
    folderId,
    { fileName, content: localBytes, contentType: 'text/csv', existingFileId },
    cache,
  );
  const verify = await verifyStoredFile(ctx, uploaded.id, localBytes, { rows: rows.length, firstAt, lastAt });
  const now = Date.now();
  const newIndex: DayIndex = {
    version: 1,
    serial,
    date,
    fileName,
    fileId: uploaded.id,
    sha256: localSha256,
    sha1: uploaded.sha1,
    bytes: localBytes.length,
    rows: rows.length,
    missing,
    firstAt,
    lastAt,
    versionNumber: (index?.versionNumber ?? 0) + 1,
    verified: verify.ok,
    verifyError: verify.ok ? null : verify.detail,
    historyFileId,
    historySha256,
    historyRows,
    updatedAt: now,
    verifiedAt: verify.ok ? now : null,
  };
  await writeIndex(ctx.store, newIndex);

  if (!verify.ok) {
    return {
      index: newIndex,
      added: 0,
      corrected: 0,
      missingDelta: 0,
      uploaded: true,
      verified: false,
      message: `アップロード後の検証に失敗しました: ${verify.detail}`,
    };
  }

  return {
    index: newIndex,
    added,
    corrected,
    missingDelta: missing - (index?.missing ?? 0),
    uploaded: true,
    verified: true,
    message: `${uploaded.created ? '新規保存' : '新バージョンを保存'} → ${verify.detail}`,
  };
}

const HISTORY_HEADER = ['シリアル番号', '観測日時', 'チャンネル名', '変更回数', '変更前の測定値', '変更後の測定値', '変更前の取得日時', '変更後の取得日時'];

async function appendHistory(
  ctx: BackupContext,
  folderId: string,
  serial: string,
  date: string,
  changes: HistoryChange[],
  cache: FolderFileCache,
  knownFileId: string | null,
): Promise<{ fileId: string; sha256: string; rows: number }> {
  const fileName = `ondotori_${serial}_${date}${HISTORY_SUFFIX}`;
  let fileId = knownFileId;
  if (!fileId) {
    const found = await findBoxFileByName(ctx, folderId, fileName, cache);
    if (found) fileId = found.id;
  }
  const existingLines: string[][] = [];
  let revisionByKey = new Map<string, number>();
  if (fileId) {
    try {
      const downloaded = await downloadBoxFile(ctx.env, ctx.store, fileId);
      const parsed = parseCsv(downloaded.bytes.toString('utf8'));
      for (const r of parsed.slice(1)) {
        if (r.length < 8 || r[1] === '') continue;
        existingLines.push(r);
        const key = `${r[1]}|${r[2]}`;
        const rev = Number(r[3]) || 0;
        revisionByKey.set(key, Math.max(revisionByKey.get(key) ?? 0, rev));
      }
    } catch (error) {
      if (error instanceof BoxApiError && error.status === 404) {
        fileId = null;
      } else {
        throw error;
      }
    }
  }
  const lines = existingLines.map((r) => r.map(csvCell).join(','));
  for (const c of changes) {
    const key = `${c.observedAt}|${c.channel}`;
    const nextRevision = (revisionByKey.get(key) ?? 0) + 1;
    revisionByKey.set(key, nextRevision);
    lines.push(
      [serial, c.observedAt, c.channel, String(nextRevision), c.oldValue, c.newValue, c.oldFetchedAt, c.newFetchedAt]
        .map(csvCell)
        .join(','),
    );
  }
  const text = `\uFEFF${[HISTORY_HEADER.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
  const bytes = Buffer.from(text, 'utf8');
  const sha256 = sha256Hex(bytes);
  const uploaded = await uploadFolderFile(ctx, folderId, { fileName, content: bytes, contentType: 'text/csv', existingFileId: fileId }, cache);
  const downloaded = await downloadBoxFile(ctx.env, ctx.store, uploaded.id);
  if (sha256Hex(downloaded.bytes) !== sha256) {
    throw new Error('変更履歴ファイルの検証に失敗しました（再取得した内容が一致しません）。');
  }
  return { fileId: uploaded.id, sha256, rows: lines.length };
}

/* ================================ エンジン ================================ */

function isDeviceDue(dev: DeviceBackupState | undefined, settings: BackupSettings, nowMs: number): boolean {
  if (!dev) return true;
  if (dev.failures.length > 0) return true;
  if (dev.resumeAt !== null) return true;
  if (dev.lastAttemptAt === null) return true;
  const intervalMs = (dev.intervalHours || settings.intervalHours) * 3600_000;
  const tolerance = Math.min(3600_000, intervalMs * 0.2);
  return nowMs - dev.lastAttemptAt >= intervalMs - tolerance;
}

function creditTotals(state: BackupState, dev: DeviceBackupState, added: number, corrected: number, missingDelta: number): void {
  const prevSaved = dev.savedRows;
  const prevCorrected = dev.correctedRows;
  const prevMissing = dev.missingRows;
  dev.savedRows = prevSaved + added;
  dev.correctedRows = prevCorrected + corrected;
  dev.missingRows = Math.max(0, prevMissing + missingDelta);
  state.totals.savedRows += added;
  state.totals.correctedRows += corrected;
  state.totals.missingRows = Math.max(0, state.totals.missingRows + missingDelta);
}

async function processDevice(
  ctx: BackupContext,
  folderId: string,
  settings: BackupSettings,
  state: BackupState,
  target: BackupTargetDevice,
  creds: { apiKey: string; loginId: string; loginPass: string },
  fileBase: string,
  startedAt: number,
  budgetMs: number,
  cache: FolderFileCache,
): Promise<{ result: DeviceRunResult; needsResume: boolean }> {
  const serial = target.serial;
  const intervalHours = target.intervalHours ?? settings.intervalHours;
  const dev = state.devices[serial] ?? emptyDeviceState(serial, target.name || serial, intervalHours);
  state.devices[serial] = dev;
  dev.name = target.name || dev.name;
  dev.intervalHours = intervalHours;

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  dev.lastAttemptAt = nowMs;

  const overlapSec = settings.overlapHours * 3600;
  let startSec: number;
  if (dev.resumeAt !== null) startSec = dev.resumeAt;
  else if (dev.coveredUntil !== null) startSec = dev.coveredUntil - overlapSec;
  else startSec = nowSec - settings.initialLookbackHours * 3600;
  for (const f of dev.failures) if (f.from < startSec) startSec = f.from;
  startSec = Math.max(0, Math.floor(startSec));

  let date = jstDateOf(startSec);
  const endDate = jstDateOf(nowSec);
  let daysProcessed = 0;
  let added = 0;
  let corrected = 0;
  let missingDelta = 0;
  const failures: DeviceRunResult['failures'] = [];
  const files: RunRecordFile[] = [];
  let budgetHit = false;
  let completedToNow = false;
  let lastMessage = '';

  for (let guard = 0; guard < MAX_RUN_DAYS_PER_DEVICE; guard += 1) {
    if (Date.now() - startedAt > budgetMs) {
      budgetHit = true;
      break;
    }
    if (date > endDate) {
      completedToNow = true;
      break;
    }
    const dayStart = jstDayStartSec(date);
    const dayEnd = dayStart + DAY_SEC;
    const windowEnd = Math.min(dayEnd, nowSec);
    try {
      const api = await fetchDay(creds, serial, dayStart, windowEnd - 1);
      const fetchedAtJst = jstDateTime(Math.floor(Date.now() / 1000));
      // v1.6.0: 日次CSVは作らず、その月の月次CSV（グループ名_機器名_yyyymm.csv）へ統合して新バージョンとして保存・検証する
      const outcome = await accumulateDay(ctx, folderId, { serial, name: target.name, groupName: target.groupName ?? '', fileBase }, date, api, fetchedAtJst, cache);
      if (!outcome.verified) {
        files.push({
          serial,
          date,
          fileName: outcome.fileName,
          fileId: outcome.fileId,
          rows: outcome.rows,
          verified: false,
          verifyError: outcome.message,
          verifiedAt: null,
        });
        const f: BackupFailure = {
          from: dayStart,
          to: windowEnd,
          code: 'verify_failed',
          message: outcome.message,
          at: Date.now(),
          attempts: (dev.failures.find((x) => x.from === dayStart)?.attempts ?? 0) + 1,
        };
        dev.failures = [...dev.failures.filter((x) => x.from !== dayStart), f].slice(-MAX_STORED_FAILURES);
        dev.lastError = { code: f.code, message: f.message, at: f.at, from: f.from, to: f.to };
        dev.resumeAt = null;
        failures.push({ from: f.from, to: f.to, code: f.code, message: f.message });
        break;
      }
      daysProcessed += 1;
      creditTotals(state, dev, outcome.added, outcome.corrected, outcome.missingDelta);
      if (outcome.fileId) {
        files.push({
          serial,
          date,
          fileName: outcome.fileName,
          fileId: outcome.fileId,
          rows: outcome.rows,
          verified: true,
          verifyError: null,
          verifiedAt: outcome.verifiedAt ?? Date.now(),
        });
      }
      added += outcome.added;
      corrected += outcome.corrected;
      missingDelta += outcome.missingDelta;
      lastMessage = outcome.message;
      if (!outcome.uploaded && outcome.rows === 0) dev.daysWithoutData += 1;
      dev.lastFetchAt = Date.now();
      dev.lastBackupAt = Date.now();
      const cover = Math.min(dayEnd, nowSec);
      dev.coveredUntil = dev.coveredUntil !== null ? Math.max(dev.coveredUntil, cover) : cover;
      dev.failures = dev.failures.filter((x) => !(x.from >= dayStart && x.from < dayEnd));
      dev.lastError = null;
      if (dayEnd >= nowSec) {
        completedToNow = true;
        dev.resumeAt = null;
        break;
      }
      date = nextDate(date);
      dev.resumeAt = dayEnd; // 時間予算で止まった場合はここから再開
    } catch (error) {
      const info = errorInfo(error);
      const f: BackupFailure = {
        from: dayStart,
        to: windowEnd,
        code: info.code,
        message: info.message,
        at: Date.now(),
        attempts: (dev.failures.find((x) => x.from === dayStart)?.attempts ?? 0) + 1,
      };
      dev.failures = [...dev.failures.filter((x) => x.from !== dayStart), f].slice(-MAX_STORED_FAILURES);
      dev.lastError = { code: f.code, message: f.message, at: f.at, from: f.from, to: f.to };
      dev.resumeAt = null;
      failures.push({ from: f.from, to: f.to, code: f.code, message: f.message });
      break;
    }
  }

  if (completedToNow) {
    dev.coveredUntil = nowSec;
    dev.resumeAt = null;
  }
  const intervalMs = intervalHours * 3600_000;
  const tolerance = Math.min(3600_000, intervalMs * 0.2);
  dev.nextRunAt = Date.now() + intervalMs - tolerance;

  let status: DeviceRunResult['status'];
  if (failures.length === 0 && budgetHit) status = 'partial';
  else if (failures.length === 0) status = daysProcessed > 0 ? 'ok' : 'skipped';
  else status = daysProcessed > 0 ? 'partial' : 'failed';

  const message =
    status === 'ok'
      ? `${daysProcessed}日分を月次CSVへ統合・検証済み（新規${added}件 / 訂正${corrected}件）: ${lastMessage}`
      : status === 'skipped'
        ? lastMessage || '取得対象の日がありませんでした'
        : status === 'partial'
          ? budgetHit
            ? `${daysProcessed}日分を月次CSVへ統合。時間予算のため残りは次回に続行します`
            : `${daysProcessed}日分を月次CSVへ統合後、失敗: ${failures[0]?.message ?? ''}`
          : `失敗: ${failures[0]?.message ?? '不明なエラー'}`;

  return {
    result: {
      serial,
      name: dev.name,
      status,
      daysProcessed,
      rowsAdded: added,
      rowsCorrected: corrected,
      missingRows: dev.missingRows,
      message,
      failures,
      files,
    },
    needsResume: budgetHit,
  };
}

function backupTimeBudgetMs(): number {
  const raw = Number(process.env.BACKUP_TIME_BUDGET_MS);
  if (Number.isFinite(raw) && raw >= 10_000) return Math.min(Math.floor(raw), 250_000);
  return 200_000;
}

interface RunInput {
  trigger: 'cron' | 'manual' | 'retry';
  budgetMs?: number;
  /** cron の続き（時間予算で中断した実行を再開する） */
  resumed?: boolean;
}

function appendRunRecord(
  state: BackupState,
  trigger: RunRecord['trigger'],
  status: RunRecord['status'],
  message: string,
  startedAt: number,
  devices: DeviceRunResult[],
): void {
  const record: RunRecord = {
    at: startedAt,
    finishedAt: Date.now(),
    trigger,
    status,
    message,
    devices: devices.map((d) => ({
      serial: d.serial,
      name: d.name,
      status: d.status,
      daysProcessed: d.daysProcessed,
      rowsAdded: d.rowsAdded,
      rowsCorrected: d.rowsCorrected,
      missingRows: d.missingRows,
      message: d.message,
      files: d.files ?? [],
    })),
  };
  state.runs = [...(state.runs ?? []), record].slice(-MAX_RUN_HISTORY);
}

async function runBackup(ctx: BackupContext, folderId: string, input: RunInput): Promise<BackupRunSummary> {
  const startedAt = Date.now();
  const budgetMs = input.budgetMs ?? backupTimeBudgetMs();
  const busy = (): BackupRunSummary => ({
    status: 'busy',
    trigger: input.trigger,
    startedAt,
    finishedAt: Date.now(),
    message: 'バックアップが実行中です。完了してから再試行してください。',
    devices: [],
    needsResume: false,
    totals: { savedRows: 0, correctedRows: 0, missingRows: 0 },
    lastBackupAt: null,
    lastFetchAt: null,
  });

  const lockToken = await ctx.store.acquireLock(RUN_LOCK_NAME, budgetMs + 90_000);
  if (!lockToken) return busy();

  try {
    const { settings } = await readSettings(ctx.env, ctx.store, ctx.key);
    const state = await readState(ctx.env, ctx.store, ctx.key);
    const nowMs = Date.now();
    const summarize = (status: BackupRunSummary['status'], message: string, devices: DeviceRunResult[], needsResume: boolean): BackupRunSummary => ({
      status,
      trigger: input.trigger,
      startedAt,
      finishedAt: Date.now(),
      message,
      devices,
      needsResume,
      totals: { ...state.totals },
      lastBackupAt: state.lastBackupAt,
      lastFetchAt: state.lastFetchAt,
    });

    if (!settings.enabled && input.trigger === 'cron') {
      const result = summarize('skipped', '自動バックアップは無効です（画面で有効にすると実行されます）。', [], false);
      state.lastRunAt = Date.now();
      state.lastRunStatus = 'skipped';
      state.lastRunMessage = result.message;
      appendRunRecord(state, input.trigger, 'skipped', result.message, startedAt, []);
      await persistState(ctx, state);
      return result;
    }

    const credentials = readCredentials();
    if (!credentials.values) {
      const message = 'T&D API の認証情報が不足しているため実行できません（ONDOTORI_API_KEY / LOGIN_ID / LOGIN_PASS）。';
      state.lastRunAt = Date.now();
      state.lastRunStatus = 'failed';
      state.lastRunMessage = message;
      state.lastError = { code: 'config', message, at: Date.now() };
      appendRunRecord(state, input.trigger, 'failed', message, startedAt, []);
      await persistState(ctx, state);
      return summarize('failed', message, [], false);
    }

    // v1.4.0: ファイル名にグループ名・機器名を使う（登録機器の最新名を優先し、取れなければ保存済みの名前）
    const rawTargets = settings.devices.filter((d) => d.enabled !== false);
    const directory = await fetchDeviceDirectory(credentials.values);
    const targets: BackupTargetDevice[] = rawTargets.map((t) => {
      const live = directory?.get(t.serial);
      const name = (live?.name || t.name || state.devices[t.serial]?.name || t.serial).trim();
      const groupName = (live?.groupName ?? t.groupName ?? '').trim();
      return { ...t, name, groupName };
    });
    const nameCounts = new Map<string, number>();
    for (const t of targets) {
      const key = `${t.groupName ?? ''}\u0000${t.name}`;
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    const fileBaseOf = (t: BackupTargetDevice): string =>
      dailyFileNameBase(t.groupName ?? '', t.name, t.serial, (nameCounts.get(`${t.groupName ?? ''}\u0000${t.name}`) ?? 0) > 1);
    if (targets.length === 0) {
      const message = '対象機器が未設定です。自動バックアップ画面で対象機器を選んでください。';
      state.lastRunAt = Date.now();
      state.lastRunStatus = 'skipped';
      state.lastRunMessage = message;
      appendRunRecord(state, input.trigger, 'skipped', message, startedAt, []);
      await persistState(ctx, state);
      return summarize('skipped', message, [], false);
    }

    state.running = true;
    state.runStartedAt = startedAt;
    await persistState(ctx, state);

    const results: DeviceRunResult[] = [];
    let needsResume = false;
    const cache: FolderFileCache = { files: null };

    for (const target of targets) {
      if (Date.now() - startedAt > budgetMs) {
        needsResume = true;
        results.push({
          serial: target.serial,
          name: target.name,
          status: 'skipped',
          daysProcessed: 0,
          rowsAdded: 0,
          rowsCorrected: 0,
          missingRows: state.devices[target.serial]?.missingRows ?? 0,
          message: '時間予算のため次回の実行に持ち越しました。',
          failures: [],
          files: [],
        });
        break;
      }
      if (input.trigger === 'cron' && !input.resumed && !isDeviceDue(state.devices[target.serial], settings, nowMs)) {
        results.push({
          serial: target.serial,
          name: target.name,
          status: 'skipped',
          daysProcessed: 0,
          rowsAdded: 0,
          rowsCorrected: 0,
          missingRows: state.devices[target.serial]?.missingRows ?? 0,
          message: '取得間隔内のため今回はスキップしました。',
          failures: [],
          files: [],
        });
        continue;
      }
      const outcome = await processDevice(ctx, folderId, settings, state, target, credentials.values, fileBaseOf(target), startedAt, budgetMs, cache);
      results.push(outcome.result);
      if (outcome.needsResume) needsResume = true;
      const okAny = results.some((r) => r.status === 'ok' || r.status === 'partial');
      if (okAny) {
        state.lastFetchAt = Math.max(state.lastFetchAt ?? 0, Date.now());
        state.lastBackupAt = Math.max(state.lastBackupAt ?? 0, Date.now());
      }
      await persistState(ctx, state);
    }

    const failed = results.filter((r) => r.status === 'failed' || r.status === 'partial');
    const okCount = results.filter((r) => r.status === 'ok').length;
    let status: BackupRunSummary['status'];
    let message: string;
    if (needsResume) {
      status = 'partial';
      message = '時間予算のため途中まで実行しました。続きは自動で再開します（手動の場合は再実行してください）。';
    } else if (failed.length === 0 && okCount === 0) {
      status = 'skipped';
      message = '実行対象の機器はありませんでした（取得間隔内、または対象機器なし）。';
    } else if (failed.length === 0) {
      status = 'success';
      message = `${okCount}台のバックアップが完了しました。`;
    } else if (okCount === 0) {
      status = 'failed';
      message = `${failed.length}台で失敗しました: ${failed[0].message}`;
    } else {
      status = 'partial';
      message = `${okCount}台成功 / ${failed.length}台失敗: ${failed[0].message}`;
    }

    state.running = false;
    state.runStartedAt = null;
    state.lastRunAt = Date.now();
    state.lastRunStatus = status;
    state.lastRunMessage = message;
    state.lastError = failed.length > 0 ? { code: 'run_failed', message: failed[0].message, at: Date.now() } : null;
    appendRunRecord(state, input.trigger, status, message, startedAt, results);
    await persistState(ctx, state);
    return summarize(status, message, results, needsResume);
  } finally {
    try {
      await ctx.store.releaseLock(RUN_LOCK_NAME, lockToken);
    } catch {
      /* TTL で自動解放される */
    }
  }
}

/* ================================ ルート：文脈解決 ================================ */

interface StoreResolution {
  env: BoxEnv;
  store: TokenStore | null;
  localFile: boolean;
  key: Buffer | null;
  configured: boolean;
  missing: string[];
  problems: string[];
}

export function resolveStore(): StoreResolution {
  const env = boxEnv();
  const { store, localFile } = resolveTokenStore();
  const status = boxConfigStatus(env, store !== null, localFile);
  const key = parseEncryptionKey(env.encryptionKeyRaw);
  return {
    env,
    store,
    localFile,
    key,
    configured: status.configured && store !== null && key !== null,
    missing: status.missing,
    problems: status.problems,
  };
}

export function readyContext(res: VercelResponse): BackupContext | null {
  const r = resolveStore();
  if (!r.configured || !r.store || !r.key) {
    fail(res, 503, {
      kind: 'config',
      message: '自動バックアップの設定が完了していないため実行できません。',
      hint: `未設定: ${r.missing.join(', ') || '（なし）'}${r.problems.length > 0 ? ` / ${r.problems.join(' ')}` : ''}`,
    });
    return null;
  }
  return { env: r.env, store: r.store, key: r.key };
}

/** Box に接続済みで保存先フォルダが選ばれていることを確認する（勝手にフォルダを変えない） */
export async function readyFolder(res: VercelResponse, ctx: BackupContext): Promise<{ id: string; name: string } | null> {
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
      fail(res, 409, { kind: 'validation', message: 'バックアップ先フォルダが未選択です。Box連携画面で保存先フォルダを選んでください。' });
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

/* ================================ ルート：状態 ================================ */

export async function backupStatus(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  try {
    const r = resolveStore();
    let settings = defaultSettings();
    let state = defaultState();
    let corrupt = false;
    let connected = false;
    let folder: { id: string; name: string } | null = null;
    if (r.store && r.key) {
      try {
        const s = await readSettings(r.env, r.store, r.key);
        settings = s.settings;
        corrupt = corrupt || s.corrupt;
      } catch {
        corrupt = true;
      }
      try {
        state = await readState(r.env, r.store, r.key);
      } catch {
        corrupt = true;
      }
      try {
        const { record } = await readConnection(r.env, r.store);
        if (record?.tokens) {
          connected = record.status === 'connected' && record.tokens.refreshTokenExpiresAt > Date.now();
          folder = record.folder;
        }
      } catch {
        /* Box 未設定などは connection=false として返す */
      }
    }
    const targets = settings.devices;
    let nextRunAt: number | null = null;
    if (settings.enabled && targets.length > 0) {
      const candidates = targets
        .filter((t) => t.enabled !== false)
        .map((t) => state.devices[t.serial]?.nextRunAt ?? null);
      if (candidates.every((c) => c === null)) nextRunAt = null;
      else nextRunAt = Math.min(...candidates.map((c) => c ?? Date.now()));
    }
    ok(res, {
      configured: r.configured,
      missing: r.missing,
      problems: r.problems,
      storage: r.store ? r.store.kind : null,
      corrupt,
      box: { connected, folder },
      cron: {
        secretConfigured: !cronSecretMissing(),
        schedule: BACKUP_CRON_SCHEDULE,
        scheduleLabel: BACKUP_CRON_LABEL,
        hobbyNote: 'Vercel Hobby の Cron は 1 プロジェクトあたり 1 日 1 回・実行時刻は指定の1時間内（±59分）。1日より短い間隔は手動実行または外部スケジューラが必要です。',
      },
      settings: {
        enabled: settings.enabled,
        intervalHours: settings.intervalHours,
        overlapHours: settings.overlapHours,
        initialLookbackHours: settings.initialLookbackHours,
        devices: targets,
        updatedAt: settings.updatedAt,
      },
      nextRunAt,
      running: state.running,
      lastRunAt: state.lastRunAt,
      lastRunStatus: state.lastRunStatus,
      lastRunMessage: state.lastRunMessage,
      lastFetchAt: state.lastFetchAt,
      lastBackupAt: state.lastBackupAt,
      lastError: state.lastError,
      totals: state.totals,
      devices: targets.map((t) => {
        const d = state.devices[t.serial];
        return {
          serial: t.serial,
          name: t.name || d?.name || t.serial,
          enabled: t.enabled !== false,
          intervalHours: t.intervalHours ?? settings.intervalHours,
          lastAttemptAt: d?.lastAttemptAt ?? null,
          lastFetchAt: d?.lastFetchAt ?? null,
          lastBackupAt: d?.lastBackupAt ?? null,
          coveredUntil: d?.coveredUntil ?? null,
          nextRunAt: d?.nextRunAt ?? null,
          savedRows: d?.savedRows ?? 0,
          correctedRows: d?.correctedRows ?? 0,
          missingRows: d?.missingRows ?? 0,
          daysWithoutData: d?.daysWithoutData ?? 0,
          lastError: d?.lastError ?? null,
          failures: d?.failures ?? [],
        };
      }),
      recentFiles: state.recentFiles.slice(-10).reverse(),
      runs: Array.isArray(state.runs) ? state.runs.slice(-20).reverse() : [],
    });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '状態を取得できませんでした。' });
  }
}

/* ================================ ルート：設定の保存 ================================ */

function readInt(value: unknown, min: number, max: number): number | null | 'invalid' {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return 'invalid';
  return n;
}

export async function backupSaveSettings(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = await readSettings(ctx.env, ctx.store, ctx.key);
    if (current.corrupt) {
      fail(res, 500, {
        kind: 'config',
        message: '保存済みの自動バックアップ設定を読み取れませんでした（暗号化キーの変更など）。上書き保存してください。',
      });
      return;
    }
    const next: BackupSettings = { ...current.settings, devices: current.settings.devices.map((d) => ({ ...d })) };

    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') {
        fail(res, 400, { kind: 'validation', message: 'enabled は true / false で指定してください。' });
        return;
      }
      next.enabled = body.enabled;
    }
    const interval = readInt(body.intervalHours, MIN_INTERVAL_HOURS, MAX_INTERVAL_HOURS);
    if (interval === 'invalid') {
      fail(res, 400, { kind: 'validation', message: `取得間隔は ${MIN_INTERVAL_HOURS}〜${MAX_INTERVAL_HOURS} 時間の整数で指定してください。` });
      return;
    }
    if (interval !== null) next.intervalHours = interval;

    const overlap = readInt(body.overlapHours, MIN_OVERLAP_HOURS, MAX_OVERLAP_HOURS);
    if (overlap === 'invalid') {
      fail(res, 400, { kind: 'validation', message: `重複取得期間は ${MIN_OVERLAP_HOURS}〜${MAX_OVERLAP_HOURS} 時間の整数で指定してください。` });
      return;
    }
    if (overlap !== null) next.overlapHours = overlap;

    const lookback = readInt(body.initialLookbackHours, 1, MAX_LOOKBACK_HOURS);
    if (lookback === 'invalid') {
      fail(res, 400, { kind: 'validation', message: `初回取得期間は 1〜${MAX_LOOKBACK_HOURS} 時間の整数で指定してください。` });
      return;
    }
    if (lookback !== null) next.initialLookbackHours = lookback;

    if (body.devices !== undefined) {
      if (!Array.isArray(body.devices)) {
        fail(res, 400, { kind: 'validation', message: 'devices は配列で指定してください。' });
        return;
      }
      if (body.devices.length > 50) {
        fail(res, 400, { kind: 'validation', message: '対象機器は 50 台以下にしてください。' });
        return;
      }
      const devices: BackupTargetDevice[] = [];
      for (const item of body.devices) {
        if (!item || typeof item !== 'object') {
          fail(res, 400, { kind: 'validation', message: '対象機器の指定が正しくありません。' });
          return;
        }
        const raw = item as Record<string, unknown>;
        const serialResult = normaliseSerial(raw.serial);
        if (!serialResult.ok) {
          fail(res, 400, { kind: 'validation', message: serialResult.message });
          return;
        }
        const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 64) : '';
        const groupName = typeof raw.groupName === 'string' ? raw.groupName.trim().slice(0, 64) : '';
        const devInterval = readInt(raw.intervalHours, MIN_INTERVAL_HOURS, MAX_INTERVAL_HOURS);
        if (devInterval === 'invalid') {
          fail(res, 400, { kind: 'validation', message: `機器ごとの取得間隔は ${MIN_INTERVAL_HOURS}〜${MAX_INTERVAL_HOURS} 時間の整数で指定してください。` });
          return;
        }
        if (devices.some((d) => d.serial === serialResult.serial)) continue;
        devices.push({
          serial: serialResult.serial,
          name,
          groupName,
          enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
          intervalHours: devInterval,
        });
      }
      next.devices = devices;
    }

    if (next.enabled) {
      const folder = await readyFolder(res, ctx);
      if (!folder) return;
      if (next.devices.filter((d) => d.enabled !== false).length === 0) {
        fail(res, 400, { kind: 'validation', message: '自動バックアップを有効にするには、対象機器を1台以上選んでください。' });
        return;
      }
    }

    await withLock(ctx.store, STATE_LOCK_NAME, async () => {
      await writeSettings(ctx.env, ctx.store, ctx.key, next);
      const state = await readState(ctx.env, ctx.store, ctx.key);
      for (const d of next.devices) {
        if (!state.devices[d.serial]) state.devices[d.serial] = emptyDeviceState(d.serial, d.name || d.serial, d.intervalHours ?? next.intervalHours);
        state.devices[d.serial].name = d.name || state.devices[d.serial].name;
        state.devices[d.serial].intervalHours = d.intervalHours ?? next.intervalHours;
      }
      await writeState(ctx.env, ctx.store, ctx.key, state);
    });

    ok(res, {
      saved: true,
      settings: {
        enabled: next.enabled,
        intervalHours: next.intervalHours,
        overlapHours: next.overlapHours,
        initialLookbackHours: next.initialLookbackHours,
        devices: next.devices,
        updatedAt: next.updatedAt,
      },
    });
  } catch (error) {
    if (error instanceof StoreError) {
      fail(res, 503, { kind: 'config', message: error.message, apiCode: error.code });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '設定を保存できませんでした。' });
  }
}

/* ================================ ルート：実行 ================================ */

async function runHandler(req: VercelRequest, res: VercelResponse, trigger: 'manual' | 'retry'): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const folder = await readyFolder(res, ctx);
  if (!folder) return;
  try {
    const result = await runBackup(ctx, folder.id, { trigger });
    let chained = false;
    if (result.needsResume && !cronSecretMissing()) {
      chained = await chainSelf(req, '/api/cron/backup', { resume: '1', depth: '0' });
    }
    ok(res, { ...result, chained, folder });
  } catch (error) {
    if (error instanceof StoreError) {
      fail(res, 503, { kind: 'config', message: error.message, apiCode: error.code });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : 'バックアップの実行に失敗しました。' });
  }
}

/** POST /api/backup/run — 手動バックアップ実行（無効中でも実行できる） */
export async function backupRun(req: VercelRequest, res: VercelResponse): Promise<void> {
  await runHandler(req, res, 'manual');
}

/** POST /api/backup/retry — 失敗分の再実行（未完了の期間・失敗した機器を対象に再取得） */
export async function backupRetry(req: VercelRequest, res: VercelResponse): Promise<void> {
  await runHandler(req, res, 'retry');
}

/* ================================ ルート：保存状態の確認 ================================ */

export async function backupVerify(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : null;
    const { settings } = await readSettings(ctx.env, ctx.store, ctx.key);
    const state = await readState(ctx.env, ctx.store, ctx.key);

    // v1.6.0: 月次CSVへ継続統合する方式。保存状態の確認は月次CSVの再取得照合で行う
    const mcsv = await readMonthlyCsvState(ctx);
    const monthlyTargets: Array<{ serial: string; yyyymm: string }> = [];
    if (date) {
      const targetMonth = yyyymmOf(date);
      for (const [serial, byMonth] of Object.entries(mcsv.months)) {
        if (byMonth?.[targetMonth]?.fileId) monthlyTargets.push({ serial, yyyymm: targetMonth });
      }
    } else {
      for (const [serial, byMonth] of Object.entries(mcsv.months)) {
        const latest = (Object.values(byMonth ?? {}) as MonthlyCsvRef[])
          .filter((m) => m && m.fileId)
          .sort((a, b) => a.yyyymm.localeCompare(b.yyyymm))
          .slice(-1)[0];
        if (latest) monthlyTargets.push({ serial, yyyymm: latest.yyyymm });
      }
    }
    if (monthlyTargets.length > 0) {
      const out = [];
      let passed = 0;
      let failed = 0;
      for (const t of monthlyTargets) {
        const ref = mcsv.months[t.serial]?.[t.yyyymm] ?? null;
        const configured = settings.devices.find((d) => d.serial === t.serial) ?? null;
        const known = configured ?? state.devices[t.serial] ?? null;
        const ident = {
          serial: t.serial,
          name: known?.name || ref?.fileBase || t.serial,
          groupName: configured?.groupName ?? '',
          base: ref?.fileBase ?? t.serial,
        };
        const verified = await verifyMonthlyCsv(ctx, ident, t.yyyymm);
        const r = verified.result;
        if (r.verified) passed += 1;
        else failed += 1;
        out.push({
          serial: t.serial,
          date: t.yyyymm,
          fileId: r.fileId,
          fileName: r.fileName,
          ok: r.verified,
          checks: { checksum: r.verified, rows: r.verified, period: r.verified },
          rows: r.rows,
          message: r.message,
        });
      }
      ok(res, { checked: out.length, passed, failed, results: out });
      return;
    }

    const targets: Array<{ serial: string; date: string }> = [];
    if (date) {
      for (const d of settings.devices) targets.push({ serial: d.serial, date });
    } else {
      const seen = new Set<string>();
      for (const f of [...state.recentFiles].reverse()) {
        const key = `${f.serial}:${f.date}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({ serial: f.serial, date: f.date });
        if (targets.length >= 10) break;
      }
      if (targets.length === 0) {
        for (const d of settings.devices) {
          const key = indexKey(d.serial, jstDateOf(Math.floor(Date.now() / 1000)));
          void key;
        }
      }
    }
    if (targets.length === 0) {
      ok(res, { checked: 0, passed: 0, failed: 0, results: [], message: '確認できる保存済みファイルがまだありません（バックアップを実行すると確認できます）。' });
      return;
    }

    const results = [];
    let passed = 0;
    let failed = 0;
    for (const t of targets) {
      const idx = await readIndex(ctx.store, t.serial, t.date);
      if (!idx || !idx.fileId || idx.rows === 0) {
        results.push({ serial: t.serial, date: t.date, fileId: idx?.fileId ?? null, fileName: idx?.fileName ?? '', ok: idx ? true : false, checks: null, message: idx ? '観測データ0件のため対象ファイルはありません。' : 'この日の保存記録がありません。' });
        if (idx) passed += 1;
        else failed += 1;
        continue;
      }
      try {
        const downloaded = await downloadBoxFile(ctx.env, ctx.store, idx.fileId);
        const sha256 = sha256Hex(downloaded.bytes);
        const parsed = parseCsv(downloaded.bytes.toString('utf8'));
        const rows = parsed.slice(1).filter((r) => r.length >= 7 && r[2] !== '');
        const times = rows.map((r) => r[2]).sort();
        const firstAt = times.length > 0 ? times[0] : null;
        const lastAt = times.length > 0 ? times[times.length - 1] : null;
        const checks = {
          checksum: sha256 === idx.sha256,
          rows: rows.length === idx.rows,
          period: firstAt === idx.firstAt && lastAt === idx.lastAt,
        };
        const allOk = checks.checksum && checks.rows && checks.period;
        if (allOk) passed += 1;
        else failed += 1;
        results.push({
          serial: t.serial,
          date: t.date,
          fileId: idx.fileId,
          fileName: idx.fileName,
          ok: allOk,
          checks,
          rows: rows.length,
          expectedRows: idx.rows,
          firstAt,
          lastAt,
          message: allOk
            ? `一致（${rows.length}件・${firstAt ?? '-'}〜${lastAt ?? '-'}・SHA-256 ${sha256.slice(0, 12)}…）`
            : `不一致（チェックサム:${checks.checksum ? 'OK' : 'NG'} 件数:${rows.length}/${idx.rows} 期間:${firstAt ?? '-'}〜${lastAt ?? '-'}）`,
        });
      } catch (error) {
        failed += 1;
        const info = errorInfo(error);
        results.push({ serial: t.serial, date: t.date, fileId: idx.fileId, fileName: idx.fileName, ok: false, checks: null, message: `${info.code}: ${info.message}` });
      }
    }
    ok(res, { checked: results.length, passed, failed, results });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '保存状態を確認できませんでした。' });
  }
}

/* ================================ ルート：Cron ================================ */

/** GET /api/cron/backup — Vercel Cron（毎日 06:00 JST 頃）から呼ばれる。Bearer CRON_SECRET 必須。 */
export async function cronBackup(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (cronSecretMissing()) {
    fail(res, 503, { kind: 'config', message: 'CRON_SECRET が未設定のため自動バックアップは実行できません。' });
    return;
  }
  if (!cronAuthorized(req)) {
    fail(res, 401, { kind: 'session', message: '自動実行の認証に失敗しました。' });
    return;
  }
  const ctx = readyContext(res);
  if (!ctx) return;
  const folder = await readyFolder(res, ctx);
  if (!folder) return;
  try {
    const depth = Math.max(Number(req.query.depth ?? 0) || 0, 0);
    const resumed = req.query.resume === '1';
    const result = await runBackup(ctx, folder.id, { trigger: 'cron', resumed });
    let chained = false;
    if (result.needsResume && depth < 12) {
      chained = await chainSelf(req, '/api/cron/backup', { resume: '1', depth: String(depth + 1) });
    }
    ok(res, { ...result, chained, depth });
  } catch (error) {
    if (error instanceof StoreError) {
      fail(res, 503, { kind: 'config', message: error.message, apiCode: error.code });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '自動バックアップに失敗しました。' });
  }
}

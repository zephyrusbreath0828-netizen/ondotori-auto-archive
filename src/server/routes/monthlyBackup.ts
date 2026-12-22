/**
 * v1.5.0: ホーム画面「月次バックアップ」の実行エンジン
 *
 * 既存の処理をそのまま再利用し、二重実装しない。
 *   - 1日分の取得・既存バックアップの照合・重複検出・未保存分の補完・原本CSVの保存（新規/新バージョン）・
 *     保存後の再取得照合: backup.ts の fetchDay / processDay
 *   - 月次CSVの生成・Boxへ保存・再取得照合・生成履歴: analysis.ts の buildMonthly / recordMonthlyResult
 *
 * 実行は分割できる: 1回の呼び出しで時間予算（既定45秒）まで処理し、進捗を Upstash に暗号化して保存して返す。
 * 画面は同じ jobId で繰り返し呼び出し、完了まで続ける（途中で画面を閉じても続きから再開できる）。
 * 同じ処理が二重に走らないよう、実行中は専用ロックを取得できた場合だけ処理する。
 * 原本の日次CSVは削除・無条件上書きしない（既存の processDay の規則に従う）。
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, normaliseSerial, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { readCredentials } from '../lib/webstorage.js';
import { decryptJson, encryptJson } from '../lib/box/config.js';
import { readConnection } from '../lib/box/oauth.js';
import { StoreError, type TokenStore } from '../lib/box/store.js';
import { loadIdentities, type DeviceIdentity, type FolderFileCache } from './analysis.js';
import {
  errorInfo,
  fetchDay,
  jstDateOf,
  jstDateTime,
  jstDayStartSec,
  readyContext,
  readyFolder,
  resolveStore,
  type BackupContext,
} from './backup.js';
import {
  accumulateDay,
  planMissingDates,
  readMonthlyCsvState,
  verifyMonthlyCsv,
  type MonthlyCsvState,
} from './monthlyCsv.js';
import {
  fetchRtr500Range,
  readRtr500State,
  resolveDeviceRoute,
  type Rtr500State,
} from '../lib/rtr500.js';

/* ================================ 定数 ================================ */

const JOB_KEY = 'ondotori:backup:monthly:v1';
const AAD_JOB = 'ondotori-backup-monthly-v1';
const MONTHLY_LOCK = 'ondotori:backup:lock:monthly';
const MAX_JOBS = 30;
const DAY_SEC = 86400;
const MAX_SERIALS = 50;
/** 実行中なのに更新が止まったジョブを「中断」とみなすまでの時間 */
const STALE_MS = 6 * 60_000;
const DEFAULT_BUDGET_MS = 45_000;

export type MonthlyStage = 'fetch' | 'generate' | 'save' | 'verify' | 'done';

export interface MonthlyDeviceView {
  serial: string;
  /** ファイル名のベース（グループ名_機器名） */
  fileBase: string;
  name: string;
  groupName: string;
  phase: 'days' | 'monthly' | 'done';
  stage: MonthlyStage;
  startDate: string;
  endDate: string;
  nextDate: string | null;
  /** この実行で取り込む日（月次CSVにまだ観測データが無い日。今月は今日を含む） */
  dates: string[];
  /** dates のうち処理済みの件数 */
  dayCursor: number;
  daysTotal: number;
  daysDone: number;
  daysFailed: number;
  fetchedRows: number;
  rowsAdded: number;
  rowsCorrected: number;
  missingRows: number;
  filesSaved: number;
  filesVerified: number;
  /** データ取得の成否（失敗した日がない） */
  fetchOk: boolean;
  /** Box保存と再取得照合の成否 */
  saveOk: boolean;
  monthly: {
    status: string;
    fileName: string;
    fileId: string;
    rows: number;
    verified: boolean;
    missingDays: number;
    missingRows: number;
    message: string;
  } | null;
  status: 'running' | 'ok' | 'partial' | 'failed' | 'skipped';
  message: string;
  errors: string[];
  /** v1.7.0: 取得経路の判定結果（tr7 = 既存API / rtr500 = RTR500B専用API / unsupported = 取得できない） */
  apiRoute: 'tr7' | 'rtr500' | 'unsupported';
  baseSerial: string | null;
  childModel: string | null;
  apiLabel: string;
  apiReason: string;
  startedAt: number;
  finishedAt: number | null;
}

export interface MonthlyJobView {
  jobId: string;
  trigger: 'manual' | 'retry';
  retryOf: string | null;
  year: number;
  month: number;
  yyyymm: string;
  status: 'running' | 'completed' | 'partial' | 'failed';
  startedAt: number;
  finishedAt: number | null;
  updatedAt: number;
  folder: { id: string; name: string } | null;
  devices: MonthlyDeviceView[];
  message: string;
}

interface MonthlyJobStore {
  version: 1;
  currentJobId: string | null;
  jobs: MonthlyJobView[];
  updatedAt: number;
}

/* ================================ 小道具 ================================ */

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function monthlyBudgetMs(): number {
  const raw = Number(process.env.MONTHLY_BACKUP_BUDGET_MS);
  if (Number.isFinite(raw) && raw >= 10_000) return Math.min(Math.floor(raw), 240_000);
  return DEFAULT_BUDGET_MS;
}

function newJobId(): string {
  return `mb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/* ================================ 状態の保存 ================================ */

function emptyJobStore(): MonthlyJobStore {
  return { version: 1, currentJobId: null, jobs: [], updatedAt: 0 };
}

async function readJobStore(ctx: BackupContext): Promise<MonthlyJobStore> {
  const raw = await ctx.store.get(JOB_KEY);
  if (!raw) return emptyJobStore();
  try {
    const parsed = decryptJson<MonthlyJobStore>(raw, ctx.key, AAD_JOB);
    if (!parsed || parsed.version !== 1) return emptyJobStore();
    return {
      version: 1,
      currentJobId: typeof parsed.currentJobId === 'string' ? parsed.currentJobId : null,
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs.slice(-MAX_JOBS) : [],
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return emptyJobStore();
  }
}

async function writeJobStore(ctx: BackupContext, store: MonthlyJobStore): Promise<void> {
  store.updatedAt = Date.now();
  await ctx.store.set(JOB_KEY, encryptJson(store, ctx.key, AAD_JOB));
}

async function persist(ctx: BackupContext, store: MonthlyJobStore, job: MonthlyJobView): Promise<void> {
  job.updatedAt = Date.now();
  await writeJobStore(ctx, store);
}

/** 月次CSVに観測データがあるか（取得を伴わない再実行で「データ取得成功」と表示するための判定） */
function veriyHasCoverage(dev: MonthlyDeviceView): boolean {
  return Boolean(dev.monthly && dev.monthly.rows > 0);
}

/** 実行中なのに更新が止まったジョブ（時間切れ・中断）を「要確認」に落とす */
function sweepStale(store: MonthlyJobStore): boolean {
  const cur = store.jobs.find((j) => j.jobId === store.currentJobId) ?? null;
  if (!cur) {
    if (store.currentJobId) {
      store.currentJobId = null;
      return true;
    }
    return false;
  }
  if (cur.status !== 'running' || Date.now() - cur.updatedAt <= STALE_MS) return false;
  let ok = 0;
  let failed = 0;
  for (const d of cur.devices) {
    if (d.status === 'running') {
      d.status = d.filesSaved > 0 || d.daysDone > 0 ? 'partial' : 'failed';
      d.stage = 'done';
      d.finishedAt = Date.now();
      d.message = '実行が途中で止まりました。「再実行」で続きから実行できます。';
    }
    if (d.status === 'ok') ok += 1;
    if (d.status === 'failed') failed += 1;
  }
  cur.status = ok === cur.devices.length ? 'completed' : ok === 0 && failed === cur.devices.length ? 'failed' : 'partial';
  cur.finishedAt = Date.now();
  cur.message = '実行が途中で止まりました（時間切れ）。要確認の機器は「再実行」で続きから実行できます。';
  store.currentJobId = null;
  return true;
}

/* ================================ ジョブの作成 ================================ */

async function createJob(
  ctx: BackupContext,
  creds: { apiKey: string; loginId: string; loginPass: string },
  serials: string[],
  year: number,
  month: number,
  folder: { id: string; name: string },
  units: Rtr500State,
): Promise<MonthlyJobView> {
  const identities = await loadIdentities(ctx, creds);
  const today = jstDateOf(Math.floor(Date.now() / 1000));
  const yyyymm = `${year}${pad2(month)}`;
  const startDate = `${year}-${pad2(month)}-01`;
  const endDate = `${year}-${pad2(month)}-${pad2(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
  // v1.6.0: 月次CSVへ継続統合する方式。既に月次CSVにある日は取り込まず、不足している日だけを対象にする
  const mcsv = await readMonthlyCsvState(ctx);
  const devices: MonthlyDeviceView[] = serials.map((serial) => {
    const ident = identities.get(serial);
    const dates = planMissingDates(mcsv.months[serial]?.[yyyymm] ?? null, year, month, today);
    const route = resolveDeviceRoute(units, serial, ident.model ?? null);
    return {
      serial,
      fileBase: ident.base,
      name: ident.name || serial,
      groupName: ident.groupName || '',
      phase: dates.length > 0 ? 'days' : 'monthly',
      stage: dates.length > 0 ? 'fetch' : 'generate',
      startDate,
      endDate,
      nextDate: dates[0] ?? null,
      dates,
      dayCursor: 0,
      daysTotal: dates.length,
      daysDone: 0,
      daysFailed: 0,
      fetchedRows: 0,
      rowsAdded: 0,
      rowsCorrected: 0,
      missingRows: 0,
      filesSaved: 0,
      filesVerified: 0,
      fetchOk: false,
      saveOk: false,
      monthly: null,
      status: 'running',
      message: '開始待ち',
      errors: [],
      apiRoute: route.kind,
      baseSerial: route.baseSerial,
      childModel: route.childModel,
      apiLabel: route.apiLabel,
      apiReason: route.apiReason,
      startedAt: 0,
      finishedAt: null,
    };
  });
  return {
    jobId: newJobId(),
    trigger: 'manual',
    retryOf: null,
    year,
    month,
    yyyymm,
    status: 'running',
    startedAt: Date.now(),
    finishedAt: null,
    updatedAt: Date.now(),
    folder,
    devices,
    message: '実行中',
  };
}

/**
 * 要確認・失敗の機器だけを再実行するジョブ。
 * v1.6.0: 月次CSVに観測データが無い日（失敗した日を含む）を計画し直して取り込む。不足が無ければ月次CSVの再検証だけを行う。
 */
function retryJob(
  src: MonthlyJobView,
  targets: MonthlyDeviceView[],
  folder: { id: string; name: string },
  mcsv: MonthlyCsvState,
  today: string,
  units: Rtr500State,
): MonthlyJobView {
  const devices: MonthlyDeviceView[] = targets.map((d) => {
    const dates = planMissingDates(mcsv.months[d.serial]?.[src.yyyymm] ?? null, src.year, src.month, today);
    // 親機の登録・関連付けが直っている場合に備えて、再実行のたびに取得経路を判定し直す
    const route = resolveDeviceRoute(units, d.serial, d.childModel ?? null);
    return {
      ...d,
      apiRoute: route.kind,
      baseSerial: route.baseSerial,
      childModel: route.childModel,
      apiLabel: route.apiLabel,
      apiReason: route.apiReason,
      phase: dates.length > 0 ? 'days' : 'monthly',
      stage: dates.length > 0 ? 'fetch' : 'generate',
      nextDate: dates[0] ?? null,
      dates,
      dayCursor: 0,
      daysTotal: dates.length,
      daysDone: 0,
      daysFailed: 0,
      fetchedRows: 0,
      rowsAdded: 0,
      rowsCorrected: 0,
      missingRows: 0,
      filesSaved: 0,
      filesVerified: 0,
      fetchOk: false,
      saveOk: false,
      monthly: null,
      status: 'running',
      message: '再実行中',
      errors: d.errors.slice(-5),
      startedAt: Date.now(),
      finishedAt: null,
    };
  });
  return {
    jobId: newJobId(),
    trigger: 'retry',
    retryOf: src.jobId,
    year: src.year,
    month: src.month,
    yyyymm: src.yyyymm,
    status: 'running',
    startedAt: Date.now(),
    finishedAt: null,
    updatedAt: Date.now(),
    folder,
    devices,
    message: '再実行中',
  };
}

function finalizeJob(store: MonthlyJobStore, job: MonthlyJobView): void {
  const pending = job.devices.filter((d) => d.status === 'running');
  const ok = job.devices.filter((d) => d.status === 'ok').length;
  if (pending.length > 0) {
    job.status = 'running';
    job.message = `実行中（${ok}/${job.devices.length}台 完了）`;
    return;
  }
  job.finishedAt = Date.now();
  const failed = job.devices.filter((d) => d.status === 'failed').length;
  if (ok === job.devices.length) {
    job.status = 'completed';
    job.message = `${ok}台の月次バックアップが完了しました（Boxへ保存・確認済み）。`;
  } else if (ok === 0 && failed === job.devices.length) {
    job.status = 'failed';
    job.message = `${failed}台すべてで失敗しました。エラー内容を確認して「再実行」してください。`;
  } else {
    job.status = 'partial';
    job.message = `${ok}/${job.devices.length}台が保存・確認済み。残りは要確認です —「再実行」で失敗した日から続けられます。`;
  }
  if (store.currentJobId === job.jobId) store.currentJobId = null;
}

/* ================================ 実行 ================================ */

async function processJob(
  ctx: BackupContext,
  store: MonthlyJobStore,
  job: MonthlyJobView,
  creds: { apiKey: string; loginId: string; loginPass: string },
): Promise<void> {
  const startedAt = Date.now();
  const budgetMs = monthlyBudgetMs();
  const folderId = job.folder?.id ?? '';
  if (!folderId) {
    job.status = 'failed';
    job.finishedAt = Date.now();
    job.message = '保存先フォルダが未設定です。設定画面でBoxの保存先フォルダを選んでください。';
    for (const d of job.devices) {
      if (d.status === 'running') {
        d.status = 'failed';
        d.stage = 'done';
        d.finishedAt = Date.now();
        d.message = job.message;
      }
    }
    if (store.currentJobId === job.jobId) store.currentJobId = null;
    await persist(ctx, store, job);
    return;
  }
  const cache: FolderFileCache = { files: null };
  const nowSec = (): number => Math.floor(Date.now() / 1000);

  for (const dev of job.devices) {
    if (dev.phase === 'done') continue;
    if (!dev.startedAt) dev.startedAt = Date.now();

    /* ---- 0. API非対応（FTP送信・RTR500BC・旧RTR-500シリーズ親機・親機未設定）は API を呼ばず、理由を表示して失敗にする ---- */
    if ((dev.apiRoute ?? 'tr7') === 'unsupported') {
      dev.phase = 'done';
      dev.stage = 'done';
      dev.finishedAt = Date.now();
      dev.status = 'failed';
      dev.fetchOk = false;
      dev.saveOk = false;
      dev.message = `取得できません（${dev.apiLabel || 'API非対応'}）: ${dev.apiReason || '専用APIの対象外です。'}`;
      dev.errors.push(dev.message);
      await persist(ctx, store, job);
      continue;
    }

    /* ---- 1. T&D WebStorage から取得 → 既存照合・重複検出・不足補完 → 原本CSV保存 → 再取得照合 ---- */
    if (dev.phase === 'days') {
      dev.stage = 'fetch';
      dev.status = 'running';
      let stopped = false;
      while (dev.dayCursor < dev.dates.length) {
        if (Date.now() - startedAt > budgetMs) {
          await persist(ctx, store, job);
          return;
        }
        const date = dev.dates[dev.dayCursor];
        const dayStart = jstDayStartSec(date);
        const dayEnd = dayStart + DAY_SEC;
        const windowEnd = Math.min(dayEnd, nowSec());
        try {
          // v1.7.0: RTR500B専用API（HTTPS・RTR500BW/RTR500BMが親機）と TR7 シリーズの取得処理を分岐する
          const api =
            (dev.apiRoute ?? 'tr7') === 'rtr500'
              ? (
                  await fetchRtr500Range(creds, {
                    serial: dev.serial,
                    baseSerial: dev.baseSerial ?? '',
                    fromSec: dayStart,
                    toSec: windowEnd - 1,
                  })
                ).data
              : await fetchDay(creds, dev.serial, dayStart, windowEnd - 1);
          const fetchedAtJst = jstDateTime(nowSec());
          // v1.6.0: 日次CSVを個別に作らず、その月の月次CSVへ統合して新バージョンとして保存・検証する
          const outcome = await accumulateDay(
            ctx,
            folderId,
            { serial: dev.serial, name: dev.name, groupName: dev.groupName, fileBase: dev.fileBase },
            date,
            api,
            fetchedAtJst,
            cache,
          );
          dev.fetchedRows += api.points.length * Math.max(api.channels.length, 1);
          if (outcome.verified) {
            dev.dayCursor += 1;
            dev.daysDone += 1;
            dev.rowsAdded += outcome.added;
            dev.rowsCorrected += outcome.corrected;
            dev.missingRows = outcome.missing;
            if (outcome.uploaded) dev.filesSaved += 1;
            dev.filesVerified += 1;
            dev.nextDate = dev.dates[dev.dayCursor] ?? null;
            await persist(ctx, store, job);
          } else {
            dev.daysFailed += 1;
            dev.errors.push(`${date}: ${outcome.message}`);
            dev.nextDate = date;
            dev.phase = 'done';
            dev.stage = 'done';
            dev.finishedAt = Date.now();
            dev.status = dev.daysDone > 0 ? 'partial' : 'failed';
            dev.saveOk = false;
            dev.fetchOk = false;
            dev.message = `月次CSVへ統合した内容を確認できませんでした（${date}）: ${outcome.message}`;
            stopped = true;
            break;
          }
        } catch (error) {
          const info = errorInfo(error);
          dev.daysFailed += 1;
          dev.errors.push(`${date}: ${info.message}`);
          dev.nextDate = date;
          dev.phase = 'done';
          dev.stage = 'done';
          dev.finishedAt = Date.now();
          dev.status = dev.daysDone > 0 ? 'partial' : 'failed';
          dev.saveOk = false;
          dev.fetchOk = false;
          dev.message = `データ取得に失敗しました（${date}）: ${info.message}`;
          stopped = true;
          break;
        }
      }
      if (stopped) {
        await persist(ctx, store, job);
        continue;
      }
      dev.phase = 'monthly';
      dev.nextDate = null;
      dev.stage = 'generate';
      dev.message = '月次CSVの保存内容を確認しています';
      await persist(ctx, store, job);
    }

    /* ---- 2. 月次CSVの生成 → Boxへ保存 → 保存内容を確認（既存の buildMonthly を再利用） ---- */
    if (dev.phase === 'monthly') {
      if (Date.now() - startedAt > budgetMs) {
        await persist(ctx, store, job);
        return;
      }
      dev.stage = 'generate';
      dev.status = 'running';
      try {
        const ident: DeviceIdentity = { serial: dev.serial, name: dev.name, groupName: dev.groupName, base: dev.fileBase };
        dev.stage = 'verify';
        await persist(ctx, store, job);
        // v1.6.0: 月次CSVは1日ごとの統合時に保存・検証済み。最後に再取得して保存記録と照合する
        const verified = await verifyMonthlyCsv(ctx, ident, job.yyyymm, cache);
        const m = verified.result;
        dev.monthly = {
          status: m.status,
          fileName: m.fileName,
          fileId: m.fileId,
          rows: m.rows,
          verified: m.verified,
          missingDays: m.missingDays,
          missingRows: m.missingRows,
          message: m.message,
        };
        dev.phase = 'done';
        dev.stage = 'done';
        dev.finishedAt = Date.now();
        dev.fetchOk = dev.daysFailed === 0 && (dev.daysDone > 0 || veriyHasCoverage(dev));
        if ((m.status === 'ok' || m.status === 'unchanged') && m.verified) {
          dev.status = 'ok';
          dev.saveOk = true;
          dev.message = `月次CSVへ統合・確認済み（${m.rows}件・${m.missingDays}日は観測データなし）。この実行で${dev.daysDone}日分を統合（新規${dev.rowsAdded}件 / 訂正${dev.rowsCorrected}件）`;
          if (dev.daysDone > 0 && dev.fetchedRows === 0) {
            dev.message = `対象期間に観測データがありませんでした（API応答0件・${dev.daysDone}日分を確認）。Boxへの保存内容は変更していません。`;
          }
          if (dev.apiRoute === 'rtr500') dev.message = `［RTR500B専用API｜親機 ${dev.baseSerial ?? '-'}］${dev.message}`;
        } else if (m.status === 'skipped') {
          dev.status = 'skipped';
          dev.saveOk = false;
          dev.message = dev.fetchedRows === 0 ? `観測データが0件でした: ${m.message}` : m.message;
          if (dev.apiRoute === 'rtr500') dev.message = `［RTR500B専用API｜親機 ${dev.baseSerial ?? '-'}］${dev.message}`;
        } else {
          dev.status = dev.filesSaved > 0 || dev.filesVerified > 0 ? 'partial' : 'failed';
          dev.saveOk = false;
          dev.errors.push(`月次CSV: ${m.message}`);
          dev.message = `月次CSVの保存内容を確認できませんでした: ${m.message}`;
        }
      } catch (error) {
        const info = errorInfo(error);
        dev.errors.push(`月次CSV: ${info.message}`);
        dev.phase = 'done';
        dev.stage = 'done';
        dev.finishedAt = Date.now();
        dev.status = dev.filesSaved > 0 || dev.filesVerified > 0 ? 'partial' : 'failed';
        dev.saveOk = false;
        dev.fetchOk = dev.daysFailed === 0;
        dev.message = `月次CSVを確認できませんでした: ${info.message}`;
      }
      await persist(ctx, store, job);
    }
  }

  finalizeJob(store, job);
  await persist(ctx, store, job);
}

/* ================================ ルート ================================ */

/** GET /api/monthly-backup/status — ホームの「前回のバックアップ結果」「過去の実行履歴」用 */
export async function monthlyBackupStatus(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  try {
    const r = resolveStore();
    const base = { configured: r.configured, missing: r.missing, problems: r.problems };
    if (!r.store || !r.key) {
      ok(res, { ...base, box: { connected: false, folder: null }, running: false, job: null, history: [] });
      return;
    }
    const ctx: BackupContext = { env: r.env, store: r.store, key: r.key };
    const store = await readJobStore(ctx);
    if (sweepStale(store)) await writeJobStore(ctx, store);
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
    const current = store.currentJobId ? store.jobs.find((j) => j.jobId === store.currentJobId) ?? null : null;
    const latest = current ?? (store.jobs.length > 0 ? store.jobs[store.jobs.length - 1] : null);
    ok(res, {
      ...base,
      box: { connected, folder },
      running: Boolean(current && current.status === 'running'),
      job: latest,
      history: [...store.jobs].reverse(),
    });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '月次バックアップの状態を取得できませんでした。' });
  }
}

function failWithStore(res: VercelResponse, error: unknown, fallback: string): void {
  if (error instanceof StoreError) {
    fail(res, 503, { kind: 'config', message: error.message, apiCode: error.code });
    return;
  }
  fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : fallback });
}

/**
 * POST /api/monthly-backup/run
 *   { year, month, serials }              … 新しく実行する
 *   { jobId }                             … 実行中のジョブの続きを実行する（時間予算で区切られた続き）
 *   { retryOf, serials? }                 … 要確認・失敗の機器だけを再実行する
 */
export async function monthlyBackupRun(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const creds = readCredentials();
  if (!creds.values) {
    fail(res, 500, {
      kind: 'config',
      message: 'T&D API の認証情報が不足しているため実行できません（ONDOTORI_API_KEY / LOGIN_ID / LOGIN_PASS）。',
    });
    return;
  }

  const budgetMs = monthlyBudgetMs();
  let lockToken: string | null = null;
  try {
    lockToken = await ctx.store.acquireLock(MONTHLY_LOCK, budgetMs + 120_000);
    if (!lockToken) {
      fail(res, 409, { kind: 'validation', message: '月次バックアップが実行中です。完了してからもう一度お試しください。' });
      return;
    }
    const store = await readJobStore(ctx);
    if (sweepStale(store)) await writeJobStore(ctx, store);

    let job: MonthlyJobView | null = null;

    if (typeof body.jobId === 'string' && body.jobId) {
      /* ---- 実行中のジョブの続き ---- */
      job = store.jobs.find((j) => j.jobId === body.jobId) ?? null;
      if (!job) {
        fail(res, 404, {
          kind: 'validation',
          message: '実行中の月次バックアップが見つかりませんでした。もう一度「月次バックアップを実行」を押してください。',
        });
        return;
      }
      if (job.status !== 'running') {
        ok(res, job);
        return;
      }
    } else if (typeof body.retryOf === 'string' && body.retryOf) {
      /* ---- 要確認・失敗の機器だけ再実行 ---- */
      const src = store.jobs.find((j) => j.jobId === body.retryOf) ?? null;
      if (!src) {
        fail(res, 404, { kind: 'validation', message: '再実行の対象となる実行履歴が見つかりませんでした。' });
        return;
      }
      if (store.currentJobId) {
        fail(res, 409, { kind: 'validation', message: '月次バックアップが実行中です。完了してからもう一度お試しください。' });
        return;
      }
      const only = Array.isArray(body.serials) ? body.serials.map((s) => String(s).trim().toUpperCase()) : null;
      const targets = src.devices.filter((d) => (d.status === 'partial' || d.status === 'failed') && (!only || only.includes(d.serial)));
      if (targets.length === 0) {
        fail(res, 409, { kind: 'validation', message: '再実行が必要な機器はありません（すべて保存・確認済みです）。' });
        return;
      }
      const folder = await readyFolder(res, ctx);
      if (!folder) return;
      const mcsv = await readMonthlyCsvState(ctx);
      const unitsForRetry = await readRtr500State(ctx);
      const todayJst = jstDateOf(Math.floor(Date.now() / 1000));
      job = retryJob(src, targets, folder, mcsv, todayJst, unitsForRetry);
      store.jobs = [...store.jobs, job].slice(-MAX_JOBS);
      store.currentJobId = job.jobId;
      await writeJobStore(ctx, store);
    } else {
      /* ---- 新しい実行 ---- */
      const year = Number(body.year);
      const month = Number(body.month);
      if (!Number.isInteger(year) || year < 2000 || year > 2100) {
        fail(res, 400, { kind: 'validation', message: '対象年は 2000〜2100 の4桁の年で指定してください。' });
        return;
      }
      if (!Number.isInteger(month) || month < 1 || month > 12) {
        fail(res, 400, { kind: 'validation', message: '対象月は 1〜12 で指定してください。' });
        return;
      }
      const today = jstDateOf(Math.floor(Date.now() / 1000));
      const curYyyymm = Number(`${today.slice(0, 4)}${today.slice(5, 7)}`);
      if (year * 100 + month > curYyyymm) {
        fail(res, 400, { kind: 'validation', message: '未来の年月は選択できません。今月以前の年月を選んでください。' });
        return;
      }
      const rawSerials = Array.isArray(body.serials) ? body.serials : [];
      const serials: string[] = [];
      for (const raw of rawSerials) {
        const parsed = normaliseSerial(raw);
        if (!parsed.ok) {
          fail(res, 400, { kind: 'validation', message: parsed.message });
          return;
        }
        if (!serials.includes(parsed.serial)) serials.push(parsed.serial);
      }
      if (serials.length === 0) {
        fail(res, 400, { kind: 'validation', message: '機器を1台以上選んでください。' });
        return;
      }
      if (serials.length > MAX_SERIALS) {
        fail(res, 400, { kind: 'validation', message: `一度に実行できるのは${MAX_SERIALS}台までです。` });
        return;
      }
      if (store.currentJobId) {
        const cur = store.jobs.find((j) => j.jobId === store.currentJobId);
        if (cur && cur.status === 'running') {
          fail(res, 409, { kind: 'validation', message: '月次バックアップが実行中です。完了してからもう一度お試しください。' });
          return;
        }
      }
      const folder = await readyFolder(res, ctx);
      if (!folder) return;
      job = await createJob(ctx, creds.values, serials, year, month, folder, await readRtr500State(ctx));
      store.jobs = [...store.jobs, job].slice(-MAX_JOBS);
      store.currentJobId = job.jobId;
      await writeJobStore(ctx, store);
    }

    await processJob(ctx, store, job, creds.values);
    ok(res, job);
  } catch (error) {
    failWithStore(res, error, '月次バックアップを実行できませんでした。');
  } finally {
    if (lockToken) {
      try {
        await ctx.store.releaseLock(MONTHLY_LOCK, lockToken);
      } catch {
        /* TTL で自動解放される */
      }
    }
  }
}

/** 上の関数で使う TokenStore 型（型チェック用の参照） */
export type MonthlyBackupStore = TokenStore;

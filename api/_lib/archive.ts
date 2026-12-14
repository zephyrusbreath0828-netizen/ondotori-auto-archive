/**
 * 月次アーカイブのコア処理（サーバー専用）
 *
 * - 対象年月（JST）の観測データを機器ごとに /v1/devices/data から取得
 * - 月初・月末の取りこぼしを防ぐため前後1時間の重複取得を行い、対象月でフィルタ
 * - 1リクエストの上限（65,535件）に達した場合は、返ってきた最古の時刻を次の終端にして
 *   古い方向へ分割取得する（取りこぼしなし）
 * - Supabase へは (device_id, observed_at) の一意制約 + UPSERT で重複登録しない
 * - 実行時間の上限に達したら進捗（cursor_to）を保存して中断し、次回呼び出しで再開する
 */

import { readCredentials, wsRequest, WebStorageError } from './webstorage.js';
import { sbCount, sbInsert, sbPatch, sbSelect, sbUpsert, SupabaseError } from './supabase.js';
import { monthRange } from './month.js';

const MAX_NUMBER = 65535;
const OVERLAP_SECONDS = 3600;
const WINDOW_SECONDS = 32 * 24 * 3600;
const RATE_GAP_MS = 3200;
const BATCH_ROWS = 800;

export type JobStatus = 'pending' | 'running' | 'completed' | 'partial' | 'failed';
export type DeviceJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface DeviceRow {
  id: string;
  serial_number: string;
  device_name: string;
  location: string;
  ch1_name: string;
  ch2_name: string;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface JobRow {
  id: string;
  target_year: number;
  target_month: number;
  trigger: string;
  status: JobStatus;
  started_at: string;
  finished_at: string | null;
  total_records: number;
  saved_records: number;
  error_message: string | null;
}

export interface JobDeviceRow {
  id: string;
  job_id: string;
  device_id: string | null;
  serial_number: string;
  device_name: string;
  status: DeviceJobStatus;
  fetched_count: number;
  saved_count: number;
  cursor_to: number | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface JobDeviceView {
  serialNumber: string;
  deviceName: string;
  status: DeviceJobStatus;
  fetchedCount: number;
  savedCount: number;
  errorMessage: string | null;
}

export interface JobView {
  id: string;
  year: number;
  month: number;
  trigger: string;
  status: JobStatus;
  startedAt: string;
  finishedAt: string | null;
  totalRecords: number;
  savedRecords: number;
  errorMessage: string | null;
  devices: JobDeviceView[];
}

export interface JobSummary {
  job: JobView;
  hasPending: boolean;
}

export function timeBudgetMs(): number {
  const raw = Number(process.env.ARCHIVE_TIME_BUDGET_MS);
  if (Number.isFinite(raw) && raw >= 10_000) return Math.min(raw, 240_000);
  return 50_000;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let lastDataCallAt = 0;
async function pace(): Promise<void> {
  const wait = lastDataCallAt + RATE_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastDataCallAt = Date.now();
}

interface DataResponse {
  channel?: Array<{ num?: string; name?: string; unit?: string }>;
  data?: Array<{ unixtime?: string; 'data-id'?: string; ch1?: string; ch2?: string }>;
}

interface Point {
  unixtime: number;
  ch1?: string;
  ch2?: string;
}

/** 1期間分の取得。429 は1回だけ待って再試行する。 */
async function fetchWindow(
  credentials: { apiKey: string; loginId: string; loginPass: string },
  serial: string,
  from: number,
  to: number,
): Promise<{ points: Point[]; httpStatus: number }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await pace();
    try {
      const result = await wsRequest<DataResponse>('/devices/data', {
        'api-key': credentials.apiKey,
        'login-id': credentials.loginId,
        'login-pass': credentials.loginPass,
        'remote-serial': serial,
        'unixtime-from': from,
        'unixtime-to': to,
        number: MAX_NUMBER,
        type: 'json',
      });
      const points = (result.data.data ?? [])
        .map((row) => ({
          unixtime: Number(row.unixtime),
          ch1: row.ch1,
          ch2: row.ch2,
        }))
        .filter((row) => Number.isFinite(row.unixtime));
      return { points, httpStatus: result.httpStatus };
    } catch (error) {
      if (error instanceof WebStorageError && error.httpStatus === 429 && attempt === 0) {
        await sleep(15_000);
        continue;
      }
      throw error;
    }
  }
  throw new WebStorageError('rate', 'APIのレートリミットが解除されませんでした。');
}

const toNumber = (value: string | undefined): number | null => {
  if (!value) return null;
  if (/^E\d/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

interface SyncResult {
  pending: boolean;
  fetched: number;
  saved: number;
  cursorTo: number | null;
}

/** 1機器分の同期。時間切れなら cursorTo を残して pending。 */
async function syncDevice(
  credentials: { apiKey: string; loginId: string; loginPass: string },
  device: JobDeviceRow,
  start: number,
  end: number,
  deadline: number,
): Promise<SyncResult> {
  if (!device.device_id) {
    throw new Error('この機器は削除されています。機器管理から再登録してください。');
  }

  const lower = start - OVERLAP_SECONDS;
  let to = device.cursor_to ?? end + OVERLAP_SECONDS;
  let fetched = device.fetched_count;
  let saved = device.saved_count;

  while (to > lower) {
    if (Date.now() > deadline - 4_000) {
      return { pending: true, fetched, saved, cursorTo: to };
    }
    const from = Math.max(lower, to - WINDOW_SECONDS);
    const { points } = await fetchWindow(credentials, device.serial_number, from, to);
    if (points.length === 0) break;

    const inMonth = points.filter((point) => point.unixtime >= start && point.unixtime < end);
    fetched += inMonth.length;

    const payload = inMonth.map((point) => ({
      device_id: device.device_id,
      observed_at: new Date(point.unixtime * 1000).toISOString(),
      ch1_temperature: toNumber(point.ch1),
      ch2_temperature: toNumber(point.ch2),
    }));
    for (const batch of chunk(payload, BATCH_ROWS)) {
      await sbUpsert('observations', batch, 'device_id,observed_at');
    }
    saved += payload.length;

    const oldest = Math.min(...points.map((point) => point.unixtime));
    // 上限に達していなければ、その期間のデータは全て取得済み
    if (points.length < MAX_NUMBER) break;
    if (!Number.isFinite(oldest) || oldest >= to) break;
    to = oldest;
  }

  return { pending: false, fetched, saved, cursorTo: null };
}

function toJobView(job: JobRow, devices: JobDeviceRow[]): JobView {
  return {
    id: job.id,
    year: job.target_year,
    month: job.target_month,
    trigger: job.trigger,
    status: job.status,
    startedAt: job.started_at,
    finishedAt: job.finished_at,
    totalRecords: job.total_records,
    savedRecords: job.saved_records,
    errorMessage: job.error_message,
    devices: devices.map((device) => ({
      serialNumber: device.serial_number,
      deviceName: device.device_name,
      status: device.status,
      fetchedCount: device.fetched_count,
      savedCount: device.saved_count,
      errorMessage: device.error_message,
    })),
  };
}

export async function getJobSummary(jobId: string): Promise<JobSummary | null> {
  const jobs = await sbSelect<JobRow>('archive_jobs', `id=eq.${jobId}&limit=1`);
  if (jobs.length === 0) return null;
  const devices = await sbSelect<JobDeviceRow>(
    'archive_job_devices',
    `job_id=eq.${jobId}&order=serial_number.asc`,
  );
  return {
    job: toJobView(jobs[0], devices),
    hasPending: devices.some((device) => device.status === 'pending' || device.status === 'running'),
  };
}

/** 対象年月の実行中ジョブ（二重起動防止用） */
export async function findActiveJob(year: number, month: number): Promise<JobRow | null> {
  const rows = await sbSelect<JobRow>(
    'archive_jobs',
    `target_year=eq.${year}&target_month=eq.${month}&status=in.(pending,running)&limit=1`,
  );
  return rows[0] ?? null;
}

export async function createJob(options: {
  year: number;
  month: number;
  trigger: 'manual' | 'cron' | 'retry';
  deviceIds?: string[];
}): Promise<{ job: JobRow; reused: boolean }> {
  const active = await findActiveJob(options.year, options.month);
  if (active) return { job: active, reused: true };

  const filter = options.deviceIds && options.deviceIds.length > 0
    ? `enabled=eq.true&id=in.(${options.deviceIds.join(',')})`
    : 'enabled=eq.true';
  const devices = await sbSelect<DeviceRow>('devices', `${filter}&order=created_at.asc`);
  if (devices.length === 0) throw new Error('有効な機器が登録されていません。');

  let job: JobRow;
  try {
    const inserted = await sbInsert<JobRow>('archive_jobs', [
      {
        target_year: options.year,
        target_month: options.month,
        trigger: options.trigger,
        status: 'pending',
      },
    ]);
    job = inserted[0];
  } catch (error) {
    // unique index（二重起動防止）に衝突した場合は既存ジョブを返す
    if (error instanceof SupabaseError && error.code === '23505') {
      const existing = await findActiveJob(options.year, options.month);
      if (existing) return { job: existing, reused: true };
    }
    throw error;
  }

  await sbInsert(
    'archive_job_devices',
    devices.map((device) => ({
      job_id: job.id,
      device_id: device.id,
      serial_number: device.serial_number,
      device_name: device.device_name,
      status: 'pending',
    })),
    'return=minimal',
  );

  return { job, reused: false };
}

/** ジョブを進められる分だけ進める（時間予算で打ち切り） */
export async function runJob(jobId: string, budgetMs = timeBudgetMs()): Promise<JobSummary> {
  const deadline = Date.now() + budgetMs;
  const jobs = await sbSelect<JobRow>('archive_jobs', `id=eq.${jobId}&limit=1`);
  if (jobs.length === 0) throw new Error('指定された取得ジョブが見つかりません。');
  const job = jobs[0];

  if (job.status === 'completed' || job.status === 'failed') {
    const summary = await getJobSummary(jobId);
    return summary ?? { job: toJobView(job, []), hasPending: false };
  }

  const credentials = readCredentials();
  if (!credentials.values) {
    const message = credentials.problems.map((problem) => `${problem.name}: ${problem.reason}`).join(' / ');
    await sbPatch('archive_jobs', `id=eq.${jobId}`, {
      status: 'failed',
      finished_at: new Date().toISOString(),
      error_message: `T&D APIの認証情報が不足しています。 ${message}`,
    });
    const summary = await getJobSummary(jobId);
    return summary ?? { job: toJobView(job, []), hasPending: false };
  }

  await sbPatch('archive_jobs', `id=eq.${jobId}`, { status: 'running' });

  const devices = await sbSelect<JobDeviceRow>(
    'archive_job_devices',
    `job_id=eq.${jobId}&order=serial_number.asc`,
  );
  const { start, end } = monthRange(job.target_year, job.target_month);

  for (const device of devices) {
    if (device.status === 'completed' || device.status === 'failed' || device.status === 'skipped') continue;
    if (Date.now() > deadline - 4_000) break;

    await sbPatch('archive_job_devices', `id=eq.${device.id}`, {
      status: 'running',
      started_at: device.started_at ?? new Date().toISOString(),
    });

    try {
      const result = await syncDevice(credentials.values, device, start, end, deadline);
      await sbPatch('archive_job_devices', `id=eq.${device.id}`, {
        status: result.pending ? 'pending' : 'completed',
        fetched_count: result.fetched,
        saved_count: result.saved,
        cursor_to: result.cursorTo,
        error_message: null,
        finished_at: result.pending ? null : new Date().toISOString(),
      });
      if (result.pending) break;
    } catch (error) {
      const message =
        error instanceof WebStorageError
          ? [error.message, error.hint].filter(Boolean).join(' ')
          : error instanceof Error
            ? error.message
            : '不明なエラーが発生しました。';
      await sbPatch('archive_job_devices', `id=eq.${device.id}`, {
        status: 'failed',
        error_message: message.slice(0, 500),
        finished_at: new Date().toISOString(),
      });
    }
  }

  const after = await sbSelect<JobDeviceRow>('archive_job_devices', `job_id=eq.${jobId}`);
  const pending = after.some((device) => device.status === 'pending' || device.status === 'running');
  const failed = after.filter((device) => device.status === 'failed');
  const total = after.reduce((sum, device) => sum + device.fetched_count, 0);
  const saved = after.reduce((sum, device) => sum + device.saved_count, 0);

  let status: JobStatus;
  if (pending) status = 'running';
  else if (failed.length === 0) status = 'completed';
  else if (failed.length === after.length) status = 'failed';
  else status = 'partial';

  await sbPatch('archive_jobs', `id=eq.${jobId}`, {
    status,
    total_records: total,
    saved_records: saved,
    finished_at: pending ? null : new Date().toISOString(),
    error_message:
      failed.length > 0
        ? failed.map((device) => `${device.serial_number}: ${device.error_message ?? '失敗'}`).join(' / ').slice(0, 900)
        : null,
  });

  const summary = await getJobSummary(jobId);
  return summary ?? { job: toJobView(job, []), hasPending: pending };
}

export async function listJobs(limit = 20): Promise<JobView[]> {
  const jobs = await sbSelect<JobRow>(
    'archive_jobs',
    `order=started_at.desc&limit=${limit}`,
  );
  if (jobs.length === 0) return [];
  const ids = jobs.map((job) => job.id).join(',');
  const devices = await sbSelect<JobDeviceRow>(
    'archive_job_devices',
    `job_id=in.(${ids})&order=serial_number.asc`,
  );
  return jobs.map((job) => toJobView(job, devices.filter((device) => device.job_id === job.id)));
}

/** 失敗した機器だけを対象に、同じ年月の再実行ジョブを作る */
export async function createRetryJob(jobId: string): Promise<{ job: JobRow; reused: boolean }> {
  const jobs = await sbSelect<JobRow>('archive_jobs', `id=eq.${jobId}&limit=1`);
  if (jobs.length === 0) throw new Error('指定された取得ジョブが見つかりません。');
  const job = jobs[0];
  const devices = await sbSelect<JobDeviceRow>('archive_job_devices', `job_id=eq.${jobId}`);
  const failed = devices.filter((device) => device.status === 'failed');
  if (failed.length === 0) throw new Error('再実行が必要な機器（失敗）はありません。');
  const deviceIds = failed.map((device) => device.device_id).filter((id): id is string => Boolean(id));
  if (deviceIds.length === 0) throw new Error('失敗した機器が削除されているため再実行できません。');
  return createJob({
    year: job.target_year,
    month: job.target_month,
    trigger: 'retry',
    deviceIds,
  });
}

export interface MonthSummary {
  year: number;
  month: number;
  deviceCount: number;
  enabledCount: number;
  totalRows: number;
  perDevice: Array<{
    deviceId: string;
    serialNumber: string;
    deviceName: string;
    enabled: boolean;
    count: number;
  }>;
}

export async function monthSummary(year: number, month: number): Promise<MonthSummary> {
  const { start, end } = monthRange(year, month);
  const startIso = new Date(start * 1000).toISOString();
  const endIso = new Date(end * 1000).toISOString();
  const devices = await sbSelect<DeviceRow>('devices', 'order=created_at.asc');

  const counts = await Promise.all(
    devices.map(async (device) => {
      const count = await sbCount(
        'observations',
        `device_id=eq.${device.id}&observed_at=gte.${encodeURIComponent(startIso)}&observed_at=lt.${encodeURIComponent(endIso)}`,
      );
      return { device, count };
    }),
  );

  return {
    year,
    month,
    deviceCount: devices.length,
    enabledCount: devices.filter((device) => device.enabled).length,
    totalRows: counts.reduce((sum, item) => sum + item.count, 0),
    perDevice: counts.map((item) => ({
      deviceId: item.device.id,
      serialNumber: item.device.serial_number,
      deviceName: item.device.device_name,
      enabled: item.device.enabled,
      count: item.count,
    })),
  };
}

/** 最後に完了したジョブ（ダッシュボード用） */
export async function lastFinishedJob(): Promise<JobView | null> {
  const jobs = await sbSelect<JobRow>(
    'archive_jobs',
    `status=in.(completed,partial,failed)&order=finished_at.desc&limit=1`,
  );
  if (jobs.length === 0) return null;
  const devices = await sbSelect<JobDeviceRow>('archive_job_devices', `job_id=eq.${jobs[0].id}`);
  return toJobView(jobs[0], devices);
}

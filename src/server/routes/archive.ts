import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import {
  createJob,
  createRetryJob,
  getJobSummary,
  lastFinishedJob,
  listJobs,
  monthSummary,
  runJob,
  timeBudgetMs,
} from '../lib/archive.js';
import { isSupabaseConfigured, sbCount, sbSelect, supabaseMissingVars } from '../lib/supabase.js';
import {
  isValidYearMonth,
  jstYearMonth,
  monthRange,
  nextScheduledRun,
  previousMonth,
  recentMonths,
} from '../lib/month.js';

interface ObservationRow {
  observed_at: string;
  ch1_temperature: number | null;
  ch2_temperature: number | null;
  devices:
    | { serial_number: string; device_name: string; ch1_name: string; ch2_name: string }
    | Array<{ serial_number: string; device_name: string; ch1_name: string; ch2_name: string }>
    | null;
}

/** 認証 + Supabase設定の入口チェック（利用者操作のみ。Cron は通らない） */
function guard(req: VercelRequest, res: VercelResponse): boolean {
  if (!requireSession(req, res)) return false;
  if (!isSupabaseConfigured()) {
    fail(res, 500, {
      kind: 'config',
      message: 'Supabase の環境変数が未設定です。',
      hint: `未設定: ${supabaseMissingVars().join(', ')}`,
    });
    return false;
  }
  return true;
}

/** GET /api/archive?action=summary — ダッシュボード集計 */
export async function archiveSummary(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!guard(req, res)) return;

  const now = Date.now();
  const current = jstYearMonth(now);
  const fallback = previousMonth(current.year, current.month);
  const year = Number(req.query.year ?? fallback.year);
  const month = Number(req.query.month ?? fallback.month);
  if (!isValidYearMonth(year, month)) {
    fail(res, 400, { kind: 'validation', message: '対象年と対象月を指定してください。' });
    return;
  }

  try {
    const [summary, lastJob] = await Promise.all([monthSummary(year, month), lastFinishedJob()]);
    ok(res, {
      summary,
      lastJob,
      nextRun: nextScheduledRun(now),
      months: recentMonths(12, now),
      cronConfigured: Boolean((process.env.CRON_SECRET ?? '').trim()),
      timeBudgetMs: timeBudgetMs(),
    });
  } catch (error) {
    fail(res, 500, {
      kind: 'upstream',
      message: error instanceof Error ? error.message : '集計に失敗しました。',
    });
  }
}

/** GET /api/archive?action=jobs — 取得履歴（&jobId= で単一ジョブ） */
export async function archiveJobs(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!guard(req, res)) return;

  try {
    const jobId = typeof req.query.jobId === 'string' ? req.query.jobId : '';
    if (jobId) {
      const summary = await getJobSummary(jobId);
      if (!summary) {
        fail(res, 404, { kind: 'validation', message: '指定された取得履歴が見つかりません。' });
        return;
      }
      ok(res, summary);
      return;
    }

    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 50) : 20;
    const [jobs, last] = await Promise.all([listJobs(limit), lastFinishedJob()]);
    ok(res, { jobs, lastFinished: last });
  } catch (error) {
    fail(res, 500, {
      kind: 'upstream',
      message: error instanceof Error ? error.message : '取得履歴の読み込みに失敗しました。',
    });
  }
}

/** GET /api/archive?action=rows — CSV生成用の明細ページング */
export async function archiveRows(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!guard(req, res)) return;

  const year = Number(req.query.year);
  const month = Number(req.query.month);
  if (!isValidYearMonth(year, month)) {
    fail(res, 400, { kind: 'validation', message: '対象年と対象月を指定してください。' });
    return;
  }

  const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId : 'all';
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const limit = Math.min(Math.max(Number(req.query.limit) || 2000, 1), 5000);

  const { start, end } = monthRange(year, month);
  const filters = [
    `observed_at=gte.${encodeURIComponent(new Date(start * 1000).toISOString())}`,
    `observed_at=lt.${encodeURIComponent(new Date(end * 1000).toISOString())}`,
  ];
  if (deviceId !== 'all') filters.push(`device_id=eq.${encodeURIComponent(deviceId)}`);
  const filter = filters.join('&');

  try {
    const total = await sbCount('observations', filter);
    const rows = await sbSelect<ObservationRow>(
      'observations',
      `${filter}&select=observed_at,ch1_temperature,ch2_temperature,devices(serial_number,device_name,ch1_name,ch2_name)&order=observed_at.asc&offset=${offset}&limit=${limit}`,
    );

    ok(res, {
      total,
      offset,
      limit,
      hasMore: offset + rows.length < total,
      rows: rows.map((row) => {
        const device = Array.isArray(row.devices) ? row.devices[0] : row.devices;
        return {
          observedAt: row.observed_at,
          serialNumber: device?.serial_number ?? '',
          deviceName: device?.device_name ?? '',
          ch1: row.ch1_temperature,
          ch2: row.ch2_temperature,
        };
      }),
    });
  } catch (error) {
    fail(res, 500, {
      kind: 'upstream',
      message: error instanceof Error ? error.message : '観測データの読み込みに失敗しました。',
    });
  }
}

/** POST /api/archive?action=run — 月次取得の開始・継続 */
export async function archiveRun(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!guard(req, res)) return;

  const body = (req.body ?? {}) as Record<string, unknown>;

  try {
    if (typeof body.jobId === 'string' && body.jobId) {
      const summary = await runJob(body.jobId);
      ok(res, summary);
      return;
    }

    const year = Number(body.year);
    const month = Number(body.month);
    if (!isValidYearMonth(year, month)) {
      fail(res, 400, { kind: 'validation', message: '対象年（2000〜2100）と対象月（1〜12）を指定してください。' });
      return;
    }

    const deviceIds = Array.isArray(body.deviceIds)
      ? body.deviceIds.filter((id): id is string => typeof id === 'string')
      : undefined;

    const { job, reused } = await createJob({ year, month, trigger: 'manual', deviceIds });
    const summary = await runJob(job.id);
    ok(res, { ...summary, reused });
  } catch (error) {
    fail(res, 500, {
      kind: 'upstream',
      message: error instanceof Error ? error.message : '月次データ取得に失敗しました。',
    });
  }
}

/** POST /api/archive?action=retry — 失敗した機器だけ再実行 */
export async function archiveRetry(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!guard(req, res)) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const jobId = typeof body.jobId === 'string' ? body.jobId : '';
  if (!jobId) {
    fail(res, 400, { kind: 'validation', message: '再実行する取得履歴（jobId）を指定してください。' });
    return;
  }

  try {
    const { job } = await createRetryJob(jobId);
    const summary = await runJob(job.id);
    ok(res, summary);
  } catch (error) {
    fail(res, 400, {
      kind: 'validation',
      message: error instanceof Error ? error.message : '再実行に失敗しました。',
    });
  }
}

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, ok } from '../lib/http.js';
import { createJob, runJob } from '../lib/archive.js';
import { isSupabaseConfigured, sbSelect } from '../lib/supabase.js';
import { isValidYearMonth, jstYearMonth, monthLabel, previousMonth } from '../lib/month.js';

/**
 * Cron 専用の経路。アプリのセッションCookieでは実行できない（Bearer 認証のみ）。
 * 利用者操作（/api/archive など）とは関数内でも経路を分けている。
 */
function cronGuard(req: VercelRequest, res: VercelResponse): boolean {
  if (cronSecretMissing()) {
    fail(res, 503, {
      kind: 'config',
      message: 'CRON_SECRET が未設定のため、自動取得は実行できません。',
      hint: 'Vercel の環境変数 CRON_SECRET を設定して再デプロイしてください。',
    });
    return false;
  }
  if (!cronAuthorized(req)) {
    fail(res, 401, { kind: 'session', message: '自動実行の認証に失敗しました。' });
    return false;
  }
  if (!isSupabaseConfigured()) {
    fail(res, 503, { kind: 'config', message: 'Supabase の環境変数が未設定です。' });
    return false;
  }
  return true;
}

/**
 * GET /api/cron/monthly（毎月1日 09:00 JST）
 *   ?dryRun=1 / ?year=&month= / ?job=<id> / ?depth=n
 */
export async function cronMonthly(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!cronGuard(req, res)) return;

  const now = Date.now();
  const current = jstYearMonth(now);
  const fallback = previousMonth(current.year, current.month);
  const year = Number(req.query.year ?? fallback.year);
  const month = Number(req.query.month ?? fallback.month);
  if (!isValidYearMonth(year, month)) {
    fail(res, 400, { kind: 'validation', message: '対象年月が正しくありません。' });
    return;
  }

  try {
    if (req.query.dryRun === '1') {
      ok(res, {
        dryRun: true,
        target: { year, month, label: monthLabel(year, month) },
        timeBudgetMs: Number(process.env.ARCHIVE_TIME_BUDGET_MS ?? 50000),
      });
      return;
    }

    const jobId = typeof req.query.job === 'string' ? req.query.job : '';
    const depth = Math.max(Number(req.query.depth ?? 0) || 0, 0);

    let targetJobId = jobId;
    if (!targetJobId) {
      const { job, reused } = await createJob({ year, month, trigger: 'cron' });
      targetJobId = job.id;
      if (reused) {
        ok(res, { message: '同一対象年月の処理が実行中のため、そのジョブを継続します。', jobId: job.id });
        return;
      }
    }

    const summary = await runJob(targetJobId);
    let chained = false;
    if (summary.hasPending && depth < 12) {
      chained = await chainSelf(req, '/api/cron/monthly', {
        job: targetJobId,
        depth: String(depth + 1),
      });
    }
    ok(res, { ...summary, chained, depth });
  } catch (error) {
    fail(res, 500, {
      kind: 'upstream',
      message: error instanceof Error ? error.message : '自動取得に失敗しました。',
    });
  }
}

/** GET /api/cron/resume（毎日 12:00 JST の保険。中断ジョブを再開） */
export async function cronResume(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!cronGuard(req, res)) return;

  try {
    const pending = await sbSelect<{ id: string }>(
      'archive_jobs',
      'status=in.(pending,running)&order=started_at.asc&limit=3',
    );
    if (pending.length === 0) {
      ok(res, { resumed: [], message: '再開が必要なジョブはありません。' });
      return;
    }

    const results = [];
    for (const job of pending) {
      const summary = await runJob(job.id);
      results.push({ jobId: job.id, status: summary.job.status, hasPending: summary.hasPending });
      if (summary.hasPending) {
        await chainSelf(req, '/api/cron/resume', { depth: String(Number(req.query.depth ?? 0) + 1) });
        break;
      }
    }
    ok(res, { resumed: results });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '再開に失敗しました。' });
  }
}

// ---- cron.ts を統合（ファイル数削減・機能は同じ） ----
/** Vercel Cron の認証と、処理継続のための自己呼び出し */


export function cronSecretMissing(): boolean {
  return !(process.env.CRON_SECRET ?? '').trim();
}

/**
 * Vercel Cron は CRON_SECRET を設定すると
 * `Authorization: Bearer <CRON_SECRET>` を付けて関数を呼び出す。
 * クエリ文字列でのシークレット受け取りは行わない（URLログへの漏洩防止）。
 */
export function cronAuthorized(req: VercelRequest): boolean {
  const secret = (process.env.CRON_SECRET ?? '').trim();
  if (!secret) return false;
  const header = req.headers.authorization ?? '';
  return header === `Bearer ${secret}`;
}

/**
 * 時間予算内に終わらなかった処理を次の呼び出しへ引き継ぐ（ベストエフォート）。
 * 応答を待たずに2秒で打ち切るため、呼び出し元の実行時間を圧迫しない。
 */
export async function chainSelf(req: VercelRequest, path: string, params: Record<string, string>): Promise<boolean> {
  const secret = (process.env.CRON_SECRET ?? '').trim();
  const host = req.headers.host;
  if (!secret || !host) return false;
  const query = new URLSearchParams(params).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    await fetch(`https://${host}${path}?${query}`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

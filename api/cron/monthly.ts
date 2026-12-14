import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './../_lib/http.js';
import { chainSelf, cronAuthorized, cronSecretMissing } from './../_lib/cron.js';
import { createJob, runJob } from './../_lib/archive.js';
import { isSupabaseConfigured } from './../_lib/supabase.js';
import { isValidYearMonth, jstYearMonth, monthLabel, previousMonth } from './../_lib/month.js';

/**
 * 毎月1日 09:00 JST（= 00:00 UTC）に Vercel Cron から呼ばれる。
 * CRON_SECRET の Bearer 認証がなければ何もしない（公開URLを開いても実行されない）。
 *
 * クエリ:
 *   ?dryRun=1        … 対象年月と対象機器数だけを返す（テスト用・API呼び出しなし）
 *   ?year=&month=    … 対象年月の上書き（テスト用）
 *   ?job=<id>        … 中断したジョブの継続
 *   ?depth=n         … 自己呼び出しの深さ（暴走防止）
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['GET'])) return;

  if (cronSecretMissing()) {
    fail(res, 503, {
      kind: 'config',
      message: 'CRON_SECRET が未設定のため、自動取得は実行できません。',
      hint: 'Vercel の環境変数 CRON_SECRET を設定して再デプロイしてください。',
    });
    return;
  }
  if (!cronAuthorized(req)) {
    fail(res, 401, { kind: 'session', message: '自動実行の認証に失敗しました。' });
    return;
  }
  if (!isSupabaseConfigured()) {
    fail(res, 503, { kind: 'config', message: 'Supabase の環境変数が未設定です。' });
    return;
  }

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

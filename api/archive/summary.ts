import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './../_lib/http.js';
import { requireSession } from './../_lib/auth.js';
import { lastFinishedJob, monthSummary, timeBudgetMs } from './../_lib/archive.js';
import { isSupabaseConfigured, supabaseMissingVars } from './../_lib/supabase.js';
import { isValidYearMonth, jstYearMonth, nextScheduledRun, previousMonth, recentMonths } from './../_lib/month.js';

/** ダッシュボード用の集計（対象月の機器別件数・最終実行・次回予定） */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['GET'])) return;
  if (!requireSession(req, res)) return;

  if (!isSupabaseConfigured()) {
    fail(res, 500, {
      kind: 'config',
      message: 'Supabase の環境変数が未設定です。',
      hint: `未設定: ${supabaseMissingVars().join(', ')}`,
    });
    return;
  }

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

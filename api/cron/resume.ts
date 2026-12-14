import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './../_lib/http.js';
import { chainSelf, cronAuthorized, cronSecretMissing } from './../_lib/cron.js';
import { getJobSummary, runJob } from './../_lib/archive.js';
import { isSupabaseConfigured, sbSelect } from './../_lib/supabase.js';

/** 毎日 12:00 JST に走る保険。中断したジョブ（pending/running）を再開する。 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['GET'])) return;
  if (cronSecretMissing()) {
    fail(res, 503, { kind: 'config', message: 'CRON_SECRET が未設定です。' });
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

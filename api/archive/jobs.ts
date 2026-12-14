import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './../_lib/http.js';
import { requireSession } from './../_lib/auth.js';
import { getJobSummary, listJobs, lastFinishedJob } from './../_lib/archive.js';
import { isSupabaseConfigured } from './../_lib/supabase.js';

/** 取得履歴の一覧 / 単一ジョブの進捗 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['GET'])) return;
  if (!requireSession(req, res)) return;
  if (!isSupabaseConfigured()) {
    fail(res, 500, { kind: 'config', message: 'Supabase の環境変数が未設定です。' });
    return;
  }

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

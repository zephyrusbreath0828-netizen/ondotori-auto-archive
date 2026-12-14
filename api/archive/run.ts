import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './../_lib/http.js';
import { requireSession } from './../_lib/auth.js';
import { createJob, getJobSummary, runJob } from './../_lib/archive.js';
import { isSupabaseConfigured } from './../_lib/supabase.js';
import { isValidYearMonth } from './../_lib/month.js';

/** 手動の月次データ取得（開始 → 以降は jobId を渡して進捗を進める） */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['POST'])) return;
  if (!requireSession(req, res)) return;
  if (!isSupabaseConfigured()) {
    fail(res, 500, {
      kind: 'config',
      message: 'Supabase の環境変数が未設定です。',
      hint: 'SUPABASE_URL と SUPABASE_SERVICE_ROLE_KEY を Vercel に設定してください。',
    });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;

  try {
    // 継続実行（画面が進捗をポーリングする）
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

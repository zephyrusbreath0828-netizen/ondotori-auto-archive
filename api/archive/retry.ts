import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './../_lib/http.js';
import { requireSession } from './../_lib/auth.js';
import { createRetryJob, runJob } from './../_lib/archive.js';
import { isSupabaseConfigured } from './../_lib/supabase.js';

/** 失敗した機器だけを再実行する */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['POST'])) return;
  if (!requireSession(req, res)) return;
  if (!isSupabaseConfigured()) {
    fail(res, 500, { kind: 'config', message: 'Supabase の環境変数が未設定です。' });
    return;
  }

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

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, ok } from './_lib/http.js';
import {
  isAccessControlConfigured,
  isAuthenticated,
  sessionExpiry,
} from './_lib/auth.js';
import { readCredentials } from './_lib/webstorage.js';
import { isSupabaseConfigured, supabaseMissingVars } from './_lib/supabase.js';

/**
 * セッション状態と「環境変数が設定済みか」だけを返す。
 * 値そのもの（APIキー等）は絶対に返さない。
 */
export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (!allowMethods(res, req.method, ['GET'])) return;

  const credentials = readCredentials();
  // 「設定済みか」は形式の正否と切り離して判定する（形式違いは envProblems で別途報告）
  const env = credentials.present;

  ok(res, {
    authenticated: isAuthenticated(req),
    configured: isAccessControlConfigured(),
    expiresAt: sessionExpiry(req),
    env,
    // 「未設定」と「形式違い」を区別して返す。値は含めない。
    envProblems: credentials.problems.map((problem) => `${problem.name}: ${problem.reason}`),
    setup: {
      supabase: isSupabaseConfigured(),
      supabaseMissing: supabaseMissingVars(),
      cron: Boolean((process.env.CRON_SECRET ?? '').trim()),
    },
  });
}

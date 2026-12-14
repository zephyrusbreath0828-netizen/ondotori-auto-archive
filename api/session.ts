import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './_lib/http.js';
import {
  checkLoginRate,
  clearLoginFailures,
  clearSessionCookie,
  clientIp,
  isAccessControlConfigured,
  isAuthenticated,
  issueSession,
  recordLoginFailure,
  sessionExpiry,
  verifyPassword,
} from './_lib/auth.js';
import { readCredentials } from './_lib/webstorage.js';
import { isSupabaseConfigured, supabaseMissingVars } from './_lib/supabase.js';

/**
 * 認証・セッション管理を1つのServerless Functionに集約した。
 *   GET    … セッション状態と「環境変数が設定済みか」を返す（値は返さない）
 *   POST   … パスワードでログイン（HMAC署名Cookieを発行）
 *   DELETE … ログアウト（Cookieを失効）
 */
export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (!allowMethods(res, req.method, ['GET', 'POST', 'DELETE'])) return;

  if (req.method === 'GET') {
    const credentials = readCredentials();
    // 「設定済みか」は形式の正否と切り離して判定する（形式違いは envProblems で別途報告）
    ok(res, {
      authenticated: isAuthenticated(req),
      configured: isAccessControlConfigured(),
      expiresAt: sessionExpiry(req),
      env: credentials.present,
      envProblems: credentials.problems.map((problem) => `${problem.name}: ${problem.reason}`),
      setup: {
        supabase: isSupabaseConfigured(),
        supabaseMissing: supabaseMissingVars(),
        cron: Boolean((process.env.CRON_SECRET ?? '').trim()),
      },
    });
    return;
  }

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', clearSessionCookie());
    ok(res, { authenticated: false });
    return;
  }

  // ---- POST: ログイン（従来の /api/login と同一の処理） ----
  if (!isAccessControlConfigured()) {
    fail(res, 500, {
      kind: 'config',
      message: 'サーバーのアクセス制御が未設定です。ログインできません。',
      hint: 'Vercelの環境変数 APP_LOGIN_PASSWORD と SESSION_SECRET を設定してください。',
    });
    return;
  }

  const ip = clientIp(req);
  const rate = checkLoginRate(ip);
  if (!rate.allowed) {
    fail(res, 429, {
      kind: 'rate',
      message: `ログイン試行回数の上限に達しました。約${rate.retryAfter}秒後に再試行してください。`,
    });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const password = typeof body.password === 'string' ? body.password : '';

  if (!password) {
    fail(res, 400, { kind: 'validation', message: 'パスワードを入力してください。' });
    return;
  }

  if (!verifyPassword(password)) {
    recordLoginFailure(ip);
    fail(res, 401, { kind: 'auth', message: 'パスワードが正しくありません。' });
    return;
  }

  clearLoginFailures(ip);
  const session = issueSession();
  res.setHeader('Set-Cookie', session.cookie);
  ok(res, { authenticated: true, expiresAt: session.expiresAt });
}

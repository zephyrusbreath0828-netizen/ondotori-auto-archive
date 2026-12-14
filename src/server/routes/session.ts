import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, ok } from '../lib/http.js';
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
} from '../lib/auth.js';
import { readCredentials } from '../lib/webstorage.js';
import { isSupabaseConfigured, supabaseMissingVars } from '../lib/supabase.js';

/** GET: セッション状態 / POST: ログイン / DELETE: ログアウト */
export function sessionStatus(req: VercelRequest, res: VercelResponse): void {
  const credentials = readCredentials();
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
}

export function login(req: VercelRequest, res: VercelResponse): void {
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

export function logout(_req: VercelRequest, res: VercelResponse): void {
  res.setHeader('Set-Cookie', clearSessionCookie());
  ok(res, { authenticated: false });
}

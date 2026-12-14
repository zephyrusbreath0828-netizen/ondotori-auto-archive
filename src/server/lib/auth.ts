import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail } from './http.js';

/**
 * アプリ自体のアクセス制御。
 * - パスワード認証 → HMAC署名付き HttpOnly Cookie（8時間）
 * - 全データAPIは requireSession() を通過しないと実行できない
 * - 認証情報はブラウザへ一切返さない
 */

const COOKIE_NAME = 'ondotori_session';
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const MAX_LOGIN_ATTEMPTS = 8;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

export function isAccessControlConfigured(): boolean {
  return Boolean(process.env.APP_LOGIN_PASSWORD && process.env.SESSION_SECRET);
}

function sign(payload: string): string {
  return createHmac('sha256', process.env.SESSION_SECRET ?? '')
    .update(payload)
    .digest('base64url');
}

function readCookie(req: VercelRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

export function issueSession(): { cookie: string; expiresAt: number } {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = String(expiresAt);
  const token = `${payload}.${sign(payload)}`;
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return {
    cookie: `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure}`,
    expiresAt,
  };
}

export function clearSessionCookie(): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

export function isAuthenticated(req: VercelRequest): boolean {
  const raw = readCookie(req, COOKIE_NAME);
  if (!raw) return false;

  const separator = raw.lastIndexOf('.');
  if (separator <= 0) return false;

  const payload = raw.slice(0, separator);
  const signature = raw.slice(separator + 1);
  const expected = sign(payload);

  const given = Buffer.from(signature);
  const want = Buffer.from(expected);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return false;

  const expiresAt = Number(payload);
  return Number.isFinite(expiresAt) && expiresAt * 1000 > Date.now();
}

export function sessionExpiry(req: VercelRequest): number | undefined {
  const raw = readCookie(req, COOKIE_NAME);
  if (!raw) return undefined;
  const expiresAt = Number(raw.split('.')[0]);
  return Number.isFinite(expiresAt) ? expiresAt : undefined;
}

function sameOrigin(req: VercelRequest): boolean {
  const origin = req.headers.origin;
  // Origin が付かないリクエスト（curl等の非ブラウザ）はCookie認証のみで判定する
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** 認証済みでなければ401を返して false。呼び出し側は即 return する。 */
export function requireSession(req: VercelRequest, res: VercelResponse): boolean {
  if (!isAccessControlConfigured()) {
    fail(res, 500, {
      kind: 'config',
      message: 'アプリのアクセス制御が未設定のため、APIを実行できません。',
      hint: 'Vercelの環境変数 APP_LOGIN_PASSWORD と SESSION_SECRET を設定して再デプロイしてください。',
    });
    return false;
  }

  if (!isAuthenticated(req)) {
    fail(res, 401, {
      kind: 'session',
      message: 'ログインが必要です。セッションの有効期限が切れた場合は再ログインしてください。',
    });
    return false;
  }

  if (req.method !== 'GET' && !sameOrigin(req)) {
    fail(res, 403, {
      kind: 'session',
      message: '外部サイトからのリクエストは受け付けません。',
    });
    return false;
  }

  return true;
}

export function clientIp(req: VercelRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return (raw ?? 'unknown').split(',')[0].trim() || 'unknown';
}

export function checkLoginRate(ip: string): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  const record = loginAttempts.get(ip);
  if (!record || record.resetAt <= now) {
    loginAttempts.delete(ip);
    return { allowed: true, retryAfter: 0 };
  }
  if (record.count >= MAX_LOGIN_ATTEMPTS) {
    return { allowed: false, retryAfter: Math.ceil((record.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfter: 0 };
}

export function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const record = loginAttempts.get(ip);
  if (!record || record.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return;
  }
  record.count += 1;
}

export function clearLoginFailures(ip: string): void {
  loginAttempts.delete(ip);
}

export function verifyPassword(input: string): boolean {
  const expected = process.env.APP_LOGIN_PASSWORD ?? '';
  if (!expected) return false;
  const given = createHash('sha256').update(input, 'utf8').digest();
  const want = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(given, want);
}

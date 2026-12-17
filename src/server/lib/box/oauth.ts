import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { BoxEnv } from './config.js';
import { AAD_OAUTH_STATE, decryptJson, encryptJson, parseEncryptionKey } from './crypto.js';
import type { TokenStore } from './store.js';

/**
 * Box OAuth 2.0（Authorization Code + PKCE）のサーバー側処理。
 * - state は 32 バイトのランダム値。サーバー側（暗号化・10分TTL・一度きり）と
 *   HttpOnly Cookie（HMAC で state に束縛）の両方で検証する（CSRF 対策）。
 * - code_verifier は state レコードにだけ暗号化して保存する（ブラウザへ出さない）。
 * - 認証コード・トークン・Client Secret はログにも画面にも出さない。
 */

export const STATE_COOKIE = 'ondotori_box_oauth';
const STATE_TTL_SECONDS = 600;
const STATE_KEY_PREFIX = 'ondotori:box:oauth:';
const STATE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export class BoxOAuthError extends Error {
  readonly status: number;
  readonly error: string;
  constructor(status: number, error: string, message: string) {
    super(message);
    this.name = 'BoxOAuthError';
    this.status = status;
    this.error = error;
  }
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
}

export interface BoxTokens {
  accessToken: string;
  refreshToken: string;
  /** ミリ秒（UNIX epoch） */
  accessTokenExpiresAt: number;
  /** ミリ秒（UNIX epoch）。Box のリフレッシュトークンは60日・1回限り */
  refreshTokenExpiresAt: number;
}

export function tokensFromResponse(payload: TokenResponse, now: number, fallbackRefreshToken: string): BoxTokens {
  const expiresIn = typeof payload.expires_in === 'number' && payload.expires_in > 0 ? payload.expires_in : 3600;
  const refreshToken = typeof payload.refresh_token === 'string' && payload.refresh_token ? payload.refresh_token : fallbackRefreshToken;
  return {
    accessToken: payload.access_token,
    refreshToken,
    accessTokenExpiresAt: now + expiresIn * 1000,
    // Box のリフレッシュトークン有効期間は60日。少し余裕を見て59日で期限切れ扱いにする。
    refreshTokenExpiresAt: now + 59 * 24 * 60 * 60 * 1000,
  };
}

/** POST /oauth2/token（認証コード交換・リフレッシュの両方で使う） */
export async function requestToken(env: BoxEnv, params: Record<string, string>): Promise<TokenResponse> {
  const body = new URLSearchParams({ ...params, client_id: env.clientId, client_secret: env.clientSecret });
  let response: Response;
  try {
    response = await fetch(`${env.apiBaseUrl}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new BoxOAuthError(0, 'network', 'Boxの認証サーバーに接続できませんでした。通信環境を確認して再試行してください。');
  }

  let json: Record<string, unknown> | null = null;
  try {
    json = (await response.json()) as Record<string, unknown>;
  } catch {
    json = null;
  }

  if (!response.ok || !json || typeof json.access_token !== 'string') {
    const error = json && typeof json.error === 'string' ? json.error : `http_${response.status}`;
    throw new BoxOAuthError(response.status, error, `Boxの認証に失敗しました（${error}）。`);
  }

  return {
    access_token: json.access_token,
    refresh_token: typeof json.refresh_token === 'string' ? json.refresh_token : undefined,
    expires_in: typeof json.expires_in === 'number' ? json.expires_in : undefined,
    token_type: typeof json.token_type === 'string' ? json.token_type : undefined,
  };
}

/** POST /oauth2/revoke（接続解除時にトークンを無効化。失敗しても解除は続行する） */
export async function revokeToken(env: BoxEnv, token: string): Promise<boolean> {
  try {
    const response = await fetch(`${env.apiBaseUrl}/oauth2/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ client_id: env.clientId, client_secret: env.clientSecret, token }),
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export interface OAuthStateRecord {
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

function stateKey(state: string): string {
  return STATE_KEY_PREFIX + createHash('sha256').update(state).digest('hex');
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export async function createOAuthState(
  env: BoxEnv,
  store: TokenStore,
  redirectUri: string,
): Promise<{ state: string; challenge: string }> {
  const key = parseEncryptionKey(env.encryptionKeyRaw);
  if (!key) throw new BoxOAuthError(0, 'config', 'BOX_TOKEN_ENCRYPTION_KEY が正しく設定されていません。');
  const state = randomBytes(32).toString('base64url');
  const { verifier, challenge } = pkcePair();
  const record: OAuthStateRecord = { codeVerifier: verifier, redirectUri, createdAt: Date.now() };
  await store.set(stateKey(state), encryptJson(record, key, AAD_OAUTH_STATE), STATE_TTL_SECONDS);
  return { state, challenge };
}

/** state を一度きりで取り出す（期限切れ・改ざん・再利用は null） */
export async function consumeOAuthState(
  env: BoxEnv,
  store: TokenStore,
  state: string,
): Promise<OAuthStateRecord | null> {
  if (!STATE_PATTERN.test(state)) return null;
  const key = parseEncryptionKey(env.encryptionKeyRaw);
  if (!key) return null;
  const raw = await store.take(stateKey(state));
  if (!raw) return null;
  try {
    const record = decryptJson<OAuthStateRecord>(raw, key, AAD_OAUTH_STATE);
    if (!record || typeof record.codeVerifier !== 'string' || typeof record.redirectUri !== 'string') return null;
    return record;
  } catch {
    return null;
  }
}

export function buildAuthorizeUrl(env: BoxEnv, state: string, challenge: string, redirectUri: string): string {
  const url = new URL(env.authorizeUrl);
  url.searchParams.set('client_id', env.clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

function stateCookieValue(state: string): string {
  return createHmac('sha256', process.env.SESSION_SECRET ?? '').update(`box-oauth:${state}`).digest('base64url');
}

/** state に束縛した短命 Cookie（SameSite=Lax: Box からのトップレベル遷移でだけ送られる） */
export function buildStateCookie(state: string): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${STATE_COOKIE}=${stateCookieValue(state)}; Path=/api/box; HttpOnly; SameSite=Lax; Max-Age=${STATE_TTL_SECONDS}${secure}`;
}

export function clearStateCookie(): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${STATE_COOKIE}=; Path=/api/box; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return undefined;
}

/** コールバックの Cookie が「この state を開始したブラウザ」のものかを検証する */
export function verifyStateCookie(cookieHeader: string | undefined, state: string): boolean {
  const given = readCookie(cookieHeader, STATE_COOKIE);
  if (!given) return false;
  const want = stateCookieValue(state);
  const givenBuffer = Buffer.from(given);
  const wantBuffer = Buffer.from(want);
  return givenBuffer.length === wantBuffer.length && timingSafeEqual(givenBuffer, wantBuffer);
}

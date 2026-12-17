import type { VercelRequest } from '@vercel/node';
import { parseEncryptionKey } from './crypto.js';

/**
 * Box 連携の環境変数（すべてサーバー側専用。ブラウザへ値は返さない）。
 *
 * 必須:
 *   BOX_CLIENT_ID / BOX_CLIENT_SECRET   Box Developers のアプリ（Ondotori Box Auto Archive）
 *   BOX_REDIRECT_URI                    https://<本番ホスト>/api/box/callback（Box Developers に登録したものと完全一致）
 *   BOX_TOKEN_ENCRYPTION_KEY            AES-256-GCM 用の鍵（32バイトを base64 / base64url / 16進64文字で指定）
 *   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN（または Vercel KV の KV_REST_API_URL / KV_REST_API_TOKEN）
 *                                       Box のトークンを暗号化して保存する場所（Upstash Redis 無料枠）
 *
 * テスト用の上書き（通常は未設定）:
 *   BOX_AUTHORIZE_URL / BOX_API_BASE_URL / BOX_UPLOAD_BASE_URL
 *   BOX_TOKEN_STORE_DIR（ローカル開発時のみ使うファイル保存先）
 *   BOX_ALLOW_INSECURE_REDIRECT=1（localhost 向け http のリダイレクトURIを許可）
 */
export interface BoxEnv {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorizeUrl: string;
  apiBaseUrl: string;
  uploadBaseUrl: string;
  encryptionKeyRaw: string;
}

function str(name: string): string {
  return (process.env[name] ?? '').trim();
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function boxEnv(): BoxEnv {
  return {
    clientId: str('BOX_CLIENT_ID'),
    clientSecret: str('BOX_CLIENT_SECRET'),
    redirectUri: str('BOX_REDIRECT_URI'),
    authorizeUrl: trimSlash(str('BOX_AUTHORIZE_URL') || 'https://account.box.com/api/oauth2/authorize'),
    apiBaseUrl: trimSlash(str('BOX_API_BASE_URL') || 'https://api.box.com'),
    uploadBaseUrl: trimSlash(str('BOX_UPLOAD_BASE_URL') || 'https://upload.box.com'),
    encryptionKeyRaw: str('BOX_TOKEN_ENCRYPTION_KEY'),
  };
}

/** リダイレクトURIの検証。問題があれば日本語の理由を返す（値そのものは返さない） */
export function redirectUriProblem(redirectUri: string): string | null {
  if (!redirectUri) return 'BOX_REDIRECT_URI が未設定です。';
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return 'BOX_REDIRECT_URI が URL として解釈できません。';
  }
  if (url.hash || url.search) return 'BOX_REDIRECT_URI に ? や # は付けられません。';
  if (url.pathname !== '/api/box/callback') {
    return 'BOX_REDIRECT_URI のパスは /api/box/callback にしてください。';
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const allowHttp = loopback && (process.env.NODE_ENV !== 'production' || str('BOX_ALLOW_INSECURE_REDIRECT') === '1');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowHttp)) {
    return 'BOX_REDIRECT_URI は https:// で始まる URL にしてください。';
  }
  return null;
}

export interface BoxConfigStatus {
  /** OAuth + 暗号化鍵 + トークン保存先のすべてが揃っているか */
  configured: boolean;
  /** 未設定の環境変数名（値は含めない） */
  missing: string[];
  /** 形式などの問題（値は含めない） */
  problems: string[];
}

export function boxConfigStatus(env: BoxEnv, storeConfigured: boolean, storeIsLocalFile: boolean): BoxConfigStatus {
  const missing: string[] = [];
  const problems: string[] = [];

  if (!env.clientId) missing.push('BOX_CLIENT_ID');
  if (!env.clientSecret) missing.push('BOX_CLIENT_SECRET');
  if (!env.redirectUri) missing.push('BOX_REDIRECT_URI');

  if (!env.encryptionKeyRaw) {
    missing.push('BOX_TOKEN_ENCRYPTION_KEY');
  } else if (!parseEncryptionKey(env.encryptionKeyRaw)) {
    problems.push('BOX_TOKEN_ENCRYPTION_KEY は 32バイトの鍵（base64 / base64url / 16進64文字）で指定してください。');
  }

  if (!storeConfigured) {
    missing.push('UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN');
    problems.push(
      'トークンの保存先が未設定です。Vercel Marketplace の Upstash Redis（無料枠）を接続し、UPSTASH_REDIS_REST_URL と UPSTASH_REDIS_REST_TOKEN（または KV_REST_API_URL / KV_REST_API_TOKEN）を登録してください。',
    );
  }

  const redirectProblem = redirectUriProblem(env.redirectUri);
  if (redirectProblem) problems.push(redirectProblem);

  if (storeIsLocalFile) {
    problems.push('ローカル開発用のファイル保存を使用しています（本番の Vercel では Upstash Redis が必要です）。');
  }

  return {
    configured: missing.length === 0 && problems.length === 0,
    missing,
    problems,
  };
}

function firstHeader(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

/** このリクエストが届いたオリジン（コールバック後の戻り先に使う） */
export function appOrigin(req: VercelRequest): string {
  const host = firstHeader(req.headers['x-forwarded-host']).split(',')[0]?.trim() || (req.headers.host ?? '');
  const proto =
    firstHeader(req.headers['x-forwarded-proto']).split(',')[0]?.trim() ||
    (process.env.NODE_ENV === 'production' ? 'https' : 'http');
  if (!host) return '';
  return `${proto}://${host}`;
}

/** Box Developers に登録すべきリダイレクトURIの候補（画面表示用） */
export function suggestedRedirectUri(req: VercelRequest): string | null {
  const origin = appOrigin(req);
  return origin ? `${origin}/api/box/callback` : null;
}

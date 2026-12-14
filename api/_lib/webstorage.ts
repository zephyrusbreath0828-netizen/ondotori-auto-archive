/**
 * T&D おんどとり WebStorage 公開API クライアント（サーバー専用）
 * 仕様参照: https://ondotori.webstorage.jp/docs/api/
 *
 * 実装済みエンドポイント
 *  - POST /v1/devices/current      （現在値の取得 / HTTP, X-HTTP-Method-Override: GET）
 *  - POST /v1/devices/latest-data  （直近データ 最新300件）
 *  - POST /v1/devices/data         （指定期間・件数によるデータ取得）
 *
 * 認証はリクエストボディの api-key / login-id / login-pass の3点。
 * これらは環境変数からのみ読み込み、レスポンスやログへは一切出さない。
 */

const API_ORIGIN = 'https://api.webstorage.jp';
const REQUEST_TIMEOUT_MS = 20_000;

export interface WebStorageCredentials {
  apiKey: string;
  loginId: string;
  loginPass: string;
}

export interface RateLimitInfo {
  limit?: string;
  reset?: string;
  remaining?: string;
  dataCountRemaining?: string;
}

export type WebStorageErrorKind =
  | 'config'
  | 'auth'
  | 'device'
  | 'permission'
  | 'rate'
  | 'upstream'
  | 'network'
  | 'validation';

export class WebStorageError extends Error {
  readonly kind: WebStorageErrorKind;
  readonly httpStatus?: number;
  readonly apiCode?: number | string;
  readonly hint?: string;

  constructor(
    kind: WebStorageErrorKind,
    message: string,
    options: { httpStatus?: number; apiCode?: number | string; hint?: string } = {},
  ) {
    super(message);
    this.name = 'WebStorageError';
    this.kind = kind;
    this.httpStatus = options.httpStatus;
    this.apiCode = options.apiCode;
    this.hint = options.hint;
  }
}

export function readCredentials(): { values: WebStorageCredentials | null; missing: string[] } {
  const apiKey = (process.env.ONDOTORI_API_KEY ?? '').trim();
  const loginId = (process.env.ONDOTORI_LOGIN_ID ?? '').trim();
  const loginPass = (process.env.ONDOTORI_LOGIN_PASS ?? '').trim();

  const missing: string[] = [];
  if (!apiKey) missing.push('ONDOTORI_API_KEY');
  if (!loginId) missing.push('ONDOTORI_LOGIN_ID');
  if (!loginPass) missing.push('ONDOTORI_LOGIN_PASS');

  if (missing.length > 0) return { values: null, missing };
  return { values: { apiKey, loginId, loginPass }, missing };
}

interface ErrorPayload {
  error?: { code?: number | string; message?: string };
}

function readErrorPayload(payload: unknown): { code?: number | string; message?: string } {
  if (!payload || typeof payload !== 'object') return {};
  const body = payload as ErrorPayload;
  return { code: body.error?.code, message: body.error?.message };
}

function toWebStorageError(httpStatus: number, payload: unknown): WebStorageError {
  const { code, message } = readErrorPayload(payload);
  const official = message ? `（APIメッセージ: ${message}）` : '';

  switch (httpStatus) {
    case 400:
      return new WebStorageError(
        'validation',
        'リクエスト内容がAPIに受け付けられませんでした（形式エラー）。',
        {
          httpStatus,
          apiCode: code,
          hint: `シリアル番号（8文字）と日時の範囲を確認してください。${official}`,
        },
      );
    case 401:
      return new WebStorageError('auth', 'APIの認証に失敗しました。', {
        httpStatus,
        apiCode: code,
        hint: `APIキー・ログインID・パスワードのいずれかが誤っているか、指定した機器へのアクセス権限がありません。${official}`,
      });
    case 403:
      return new WebStorageError('permission', 'HTTPS以外の通信として拒否されました。', {
        httpStatus,
        apiCode: code,
        hint: `公式APIはHTTPS必須です。サーバー側の通信設定を確認してください。${official}`,
      });
    case 415:
      return new WebStorageError(
        'validation',
        'リクエストをJSON形式として解釈できませんでした。',
        { httpStatus, apiCode: code, hint: official },
      );
    case 429:
      return new WebStorageError('rate', 'APIの利用上限（レートリミット）に達しました。', {
        httpStatus,
        apiCode: code,
        hint: '60秒ほど待ってから再実行してください。連続実行を避けてください。',
      });
    case 503:
      return new WebStorageError(
        'upstream',
        'T&D側のサーバーで問題が発生しています（HTTP 503）。',
        { httpStatus, apiCode: code, hint: `時間をおいて再実行してください。${official}` },
      );
    default:
      return new WebStorageError(
        'upstream',
        `T&D APIがエラーを返しました（HTTP ${httpStatus}）。`,
        { httpStatus, apiCode: code, hint: official },
      );
  }
}

export interface WebStorageResponse<T> {
  data: T;
  httpStatus: number;
  rateLimit: RateLimitInfo;
}

export async function wsRequest<T>(
  path: string,
  body: Record<string, unknown>,
): Promise<WebStorageResponse<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${API_ORIGIN}/v1${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-HTTP-Method-Override': 'GET',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }

    const rateLimit: RateLimitInfo = {
      limit: response.headers.get('x-ratelimit-limit') ?? undefined,
      reset: response.headers.get('x-ratelimit-reset') ?? undefined,
      remaining: response.headers.get('x-ratelimit-remaining') ?? undefined,
      dataCountRemaining: response.headers.get('x-ratelimit-remaining-datacount') ?? undefined,
    };

    if (!response.ok) {
      throw toWebStorageError(response.status, payload);
    }

    if (!payload) {
      throw new WebStorageError('upstream', 'T&D APIから解釈できない応答が返りました。', {
        httpStatus: response.status,
      });
    }

    return { data: payload as T, httpStatus: response.status, rateLimit };
  } catch (error) {
    if (error instanceof WebStorageError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new WebStorageError(
        'network',
        'T&D APIへの接続がタイムアウトしました（20秒）。',
        { hint: 'ネットワークの状態を確認し、時間をおいて再実行してください。' },
      );
    }
    throw new WebStorageError('network', 'T&D APIへ接続できませんでした。', {
      hint: 'サーバーから外部への通信が遮断されていないか確認してください。',
    });
  } finally {
    clearTimeout(timer);
  }
}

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

export type CredentialName = 'ONDOTORI_API_KEY' | 'ONDOTORI_LOGIN_ID' | 'ONDOTORI_LOGIN_PASS';

export interface CredentialProblem {
  name: CredentialName;
  /** 値を含まない説明（形式・文字数のみ） */
  reason: string;
}

interface CredentialSpec {
  name: CredentialName;
  format: string;
  min: number;
  max: number;
}

/**
 * 公式仕様（/v1/devices/current 等のリクエストパラメータ表）より
 *   api-key    : string(45文字)  必須
 *   login-id   : string(8文字)   必須（利用者ID。参照専用IDでも可）
 *   login-pass : string(4~16文字) 必須（上記利用者IDに対するパスワード）
 * 3点すべてが必須で、APIキーだけでは認証できない。
 */
const CREDENTIAL_SPECS: CredentialSpec[] = [
  { name: 'ONDOTORI_API_KEY', format: 'APIキー（45文字）', min: 45, max: 45 },
  { name: 'ONDOTORI_LOGIN_ID', format: '利用者ID または 参照専用ID（8文字）', min: 8, max: 8 },
  { name: 'ONDOTORI_LOGIN_PASS', format: '利用者IDに対するパスワード（4〜16文字）', min: 4, max: 16 },
];

export function readCredentials(): {
  values: WebStorageCredentials | null;
  /** 変数が「入っているか」だけの判定（形式の正否は問わない） */
  present: { apiKey: boolean; loginId: boolean; loginPass: boolean };
  missing: string[];
  problems: CredentialProblem[];
} {
  const raw: Record<CredentialName, string> = {
    ONDOTORI_API_KEY: (process.env.ONDOTORI_API_KEY ?? '').trim(),
    ONDOTORI_LOGIN_ID: (process.env.ONDOTORI_LOGIN_ID ?? '').trim(),
    ONDOTORI_LOGIN_PASS: (process.env.ONDOTORI_LOGIN_PASS ?? '').trim(),
  };

  const missing: string[] = [];
  const problems: CredentialProblem[] = [];

  for (const spec of CREDENTIAL_SPECS) {
    const value = raw[spec.name];
    if (!value) {
      missing.push(spec.name);
      problems.push({ name: spec.name, reason: `未設定です（${spec.format}）。` });
      continue;
    }
    // 値そのものは返さない。文字数のみを報告する。
    if (/\s/.test(value)) {
      problems.push({
        name: spec.name,
        reason: '値に空白・改行が含まれています（コピー時の混入を確認してください）。',
      });
      continue;
    }
    if (value.length < spec.min || value.length > spec.max) {
      problems.push({
        name: spec.name,
        reason: `${spec.format}が必要です（現在${value.length}文字）。`,
      });
    }
  }

  const present = {
    apiKey: Boolean(raw.ONDOTORI_API_KEY),
    loginId: Boolean(raw.ONDOTORI_LOGIN_ID),
    loginPass: Boolean(raw.ONDOTORI_LOGIN_PASS),
  };

  if (problems.length > 0) return { values: null, present, missing, problems };

  return {
    values: {
      apiKey: raw.ONDOTORI_API_KEY,
      loginId: raw.ONDOTORI_LOGIN_ID,
      loginPass: raw.ONDOTORI_LOGIN_PASS,
    },
    present,
    missing,
    problems,
  };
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

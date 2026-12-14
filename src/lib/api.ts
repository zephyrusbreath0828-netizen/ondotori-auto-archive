import type { ApiErrorKind, ApiResponse } from '../types';

export class ApiClientError extends Error {
  readonly kind: ApiErrorKind;
  readonly httpStatus?: number;
  readonly apiCode?: number | string;
  readonly hint?: string;

  constructor(
    kind: ApiErrorKind,
    message: string,
    options: { httpStatus?: number; apiCode?: number | string; hint?: string } = {},
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.kind = kind;
    this.httpStatus = options.httpStatus;
    this.apiCode = options.apiCode;
    this.hint = options.hint;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiClientError(
      'network',
      'サーバーに接続できませんでした。通信環境を確認してください。',
    );
  }

  let payload: ApiResponse<T> | null = null;
  try {
    payload = (await response.json()) as ApiResponse<T>;
  } catch {
    payload = null;
  }

  if (!payload || typeof payload !== 'object' || !('ok' in payload)) {
    throw new ApiClientError(
      'upstream',
      `サーバーが想定外の応答を返しました（HTTP ${response.status}）。`,
    );
  }

  if (!payload.ok) {
    throw new ApiClientError(payload.error.kind, payload.error.message, {
      httpStatus: payload.error.httpStatus ?? response.status,
      apiCode: payload.error.apiCode,
      hint: payload.error.hint,
    });
  }

  return payload.data;
}

import type { ObservationResult, SessionInfo, TestResult } from '../types';

export const api = {
  session: () => request<SessionInfo>('/api/session'),
  login: (password: string) =>
    request<{ authenticated: boolean }>('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () =>
    request<{ authenticated: boolean }>('/api/logout', { method: 'POST' }),
  testConnection: (serial: string) =>
    request<TestResult>('/api/test-connection', {
      method: 'POST',
      body: JSON.stringify({ serial }),
    }),
  observations: (input: { serial: string; from: number; to: number }) =>
    request<ObservationResult>('/api/observations', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};

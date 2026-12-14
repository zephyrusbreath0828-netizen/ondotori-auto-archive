import type { VercelResponse } from '@vercel/node';

/** 画面に返すエラー種別（日本語メッセージとセットで使用） */
export type ErrorKind =
  | 'session'
  | 'config'
  | 'validation'
  | 'auth'
  | 'permission'
  | 'device'
  | 'empty'
  | 'rate'
  | 'upstream'
  | 'network';

export interface ApiErrorBody {
  kind: ErrorKind;
  message: string;
  httpStatus?: number;
  apiCode?: number | string;
  hint?: string;
}

export function noStore(res: VercelResponse): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
}

export function ok<T>(res: VercelResponse, data: T): void {
  noStore(res);
  res.status(200).json({ ok: true, data });
}

export function fail(res: VercelResponse, status: number, error: ApiErrorBody): void {
  noStore(res);
  res.status(status).json({ ok: false, error });
}

export function allowMethods(
  res: VercelResponse,
  method: string | undefined,
  allowed: string[],
): boolean {
  if (method && allowed.includes(method)) return true;
  res.setHeader('Allow', allowed.join(', '));
  fail(res, 405, {
    kind: 'validation',
    message: 'このHTTPメソッドは許可されていません。',
    hint: `許可されているメソッド: ${allowed.join(', ')}`,
  });
  return false;
}

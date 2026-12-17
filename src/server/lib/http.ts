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

// ---- validate.ts を統合（ファイル数削減・機能は同じ） ----
/** 入力値検証（ブラウザから届いた値はすべてここを通す） */

export const MAX_RANGE_SECONDS = 366 * 24 * 60 * 60;
export const DEFAULT_DATA_LIMIT = 16000;
export const MAX_DATA_LIMIT = 65535;

export function normaliseSerial(value: unknown): { ok: true; serial: string } | { ok: false; message: string } {
  if (typeof value !== 'string') {
    return { ok: false, message: 'シリアル番号を入力してください。' };
  }
  const serial = value.trim().toUpperCase();
  if (!/^[0-9A-Z]{8}$/.test(serial)) {
    return {
      ok: false,
      message: 'シリアル番号は8文字の英数字で入力してください（例: 52120001）。',
    };
  }
  return { ok: true, serial };
}

export interface ObservationInput {
  serial: string;
  from: number;
  to: number;
  limit: number;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseObservationInput(body: unknown): ValidationResult<ObservationInput> {
  if (!body || typeof body !== 'object') {
    return { ok: false, message: 'リクエストの内容が不正です。' };
  }
  const raw = body as Record<string, unknown>;

  const serialResult = normaliseSerial(raw.serial);
  if (!serialResult.ok) return serialResult;

  const from = Number(raw.from);
  const to = Number(raw.to);

  if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= 0) {
    return { ok: false, message: '取得期間の日時が正しくありません。' };
  }
  if (from >= to) {
    return { ok: false, message: '取得開始日時は取得終了日時より前に設定してください。' };
  }
  if (to - from > MAX_RANGE_SECONDS) {
    return {
      ok: false,
      message: '取得期間が長すぎます。1回の取得は366日以内にしてください。',
    };
  }

  let limit = DEFAULT_DATA_LIMIT;
  if (raw.limit !== undefined) {
    const parsed = Number(raw.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DATA_LIMIT) {
      return { ok: false, message: `取得件数は1〜${MAX_DATA_LIMIT}の範囲で指定してください。` };
    }
    limit = parsed;
  }

  return { ok: true, value: { serial: serialResult.serial, from, to, limit } };
}

/** v1.1.0 月次取得の1区間（7日 + 前後1時間まで） */
export const MAX_MONTHLY_CHUNK_SECONDS = 7 * 24 * 3600 + 2 * 3600;

export interface MonthlyChunkInput {
  serial: string;
  from: number;
  to: number;
}

export function parseMonthlyChunkInput(body: unknown): ValidationResult<MonthlyChunkInput> {
  if (!body || typeof body !== 'object') {
    return { ok: false, message: 'リクエストの内容が不正です。' };
  }
  const raw = body as Record<string, unknown>;

  const serialResult = normaliseSerial(raw.serial);
  if (!serialResult.ok) return serialResult;

  const from = Number(raw.from);
  const to = Number(raw.to);

  if (!Number.isInteger(from) || !Number.isInteger(to) || from <= 0 || to <= 0) {
    return { ok: false, message: '取得期間の日時が正しくありません。' };
  }
  if (from >= to) {
    return { ok: false, message: '取得開始日時は取得終了日時より前に設定してください。' };
  }
  if (to - from > MAX_MONTHLY_CHUNK_SECONDS) {
    return {
      ok: false,
      message: '1回の取得期間は7日以内（境界の重複を含めて7日2時間以内）にしてください。',
    };
  }
  if (from < 946684800 || to > 4102444800) {
    return { ok: false, message: '取得期間は2000年1月1日〜2100年1月1日の範囲で指定してください。' };
  }

  return { ok: true, value: { serial: serialResult.serial, from, to } };
}

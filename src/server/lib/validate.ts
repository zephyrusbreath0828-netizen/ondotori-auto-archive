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

/** 日本時間（Asia/Tokyo, UTC+9）基準の年月計算 */

export const JST_OFFSET_SECONDS = 9 * 60 * 60;

const pad = (value: number) => String(value).padStart(2, '0');

export interface YearMonth {
  year: number;
  month: number;
}

/** 現在の日本時間の年月 */
export function jstYearMonth(now: number = Date.now()): YearMonth {
  const shifted = new Date(now + JST_OFFSET_SECONDS * 1000);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1 };
}

export function previousMonth(year: number, month: number): YearMonth {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

export function isValidYearMonth(year: number, month: number): boolean {
  return Number.isInteger(year) && year >= 2000 && year <= 2100 && Number.isInteger(month) && month >= 1 && month <= 12;
}

/** JST の月初 00:00 と翌月初 00:00 を UNIX 秒で返す（[start, end) の半開区間） */
export function monthRange(year: number, month: number): { start: number; end: number } {
  const startMs = Date.UTC(year, month - 1, 1) - JST_OFFSET_SECONDS * 1000;
  const endMs = Date.UTC(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1) - JST_OFFSET_SECONDS * 1000;
  return { start: Math.floor(startMs / 1000), end: Math.floor(endMs / 1000) };
}

/** UNIX 秒 → JST の「YYYY/MM/DD HH:mm」 */
export function formatJst(unix: number): string {
  const date = new Date((unix + JST_OFFSET_SECONDS) * 1000);
  return `${date.getUTCFullYear()}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}`;
}

/** ISO 文字列（例: 2026-12-01T00:00:00.000Z）→ JST 表示 */
export function formatJstIso(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return formatJst(Math.floor(ms / 1000));
}

export function monthKey(year: number, month: number): string {
  return `${year}-${pad(month)}`;
}

export function monthLabel(year: number, month: number): string {
  return `${year}年${month}月`;
}

/**
 * Vercel Cron は UTC で動作する。`0 0 1 * *` は UTC 1日 00:00 = JST 1日 09:00。
 * 次回予定日（JST の翌月1日 09:00）を返す。
 */
export function nextScheduledRun(now: number = Date.now()): { iso: string; label: string } {
  const { year, month } = jstYearMonth(now);
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  const ms = Date.UTC(next.year, next.month - 1, 1, 0, 0, 0); // 00:00 UTC = 09:00 JST
  return { iso: new Date(ms).toISOString(), label: `${next.year}年${next.month}月1日 09:00〜09:59（JST）` };
}

/** 直近 n ヶ月の年月リスト（新しい順・当月を含む） */
export function recentMonths(count: number, now: number = Date.now()): YearMonth[] {
  const { year, month } = jstYearMonth(now);
  const list: YearMonth[] = [];
  let cursor: YearMonth = { year, month };
  for (let index = 0; index < count; index += 1) {
    list.push(cursor);
    cursor = previousMonth(cursor.year, cursor.month);
  }
  return list;
}

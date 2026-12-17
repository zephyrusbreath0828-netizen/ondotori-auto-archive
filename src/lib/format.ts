/** 日時・数値の表示ユーティリティ */

/** 機器の時差設定（分）と夏時間フラグから、表示用オフセット秒を求める */
export function deviceOffsetSeconds(timeDiff: number, dstFlg: string, dstBias = 60): number {
  const base = Number.isFinite(timeDiff) ? timeDiff * 60 : 9 * 3600;
  return base + (dstFlg === '1' ? dstBias * 60 : 0);
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** unixtime を「YYYY/MM/DD HH:mm」で表示（オフセット適用） */
export function formatUnixtime(unixtime: number, offsetSeconds: number): string {
  const date = new Date((unixtime + offsetSeconds) * 1000);
  return `${date.getUTCFullYear()}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}`;
}

/** ファイル名用の YYYYMMDD */
export function compactDate(unixtime: number, offsetSeconds: number): string {
  const date = new Date((unixtime + offsetSeconds) * 1000);
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
}

/** Date → datetime-local の値（ブラウザのローカル時刻） */
export function toLocalInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** datetime-local の値（日本時間として解釈）→ UNIX秒 */
export function localInputToUnix(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const parsed = Date.parse(`${value}:00+09:00`);
  if (!Number.isFinite(parsed)) return null;
  return Math.floor(parsed / 1000);
}

/** 計測値がエラー値（E0〜E3）か */
export function isErrorValue(value: string | undefined): boolean {
  return typeof value === 'string' && /^E\d$/.test(value);
}

/** ミリ秒（UNIX epoch）→ 「YYYY/MM/DD HH:mm:ss」（日本時間）。null は「—」 */
export function formatEpochJst(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  return formatIsoJstSeconds(new Date(ms).toISOString());
}

/** ISO 文字列 → 「YYYY/MM/DD HH:mm」（日本時間） */
export function formatIsoJst(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return formatUnixtime(Math.floor(ms / 1000), 9 * 3600);
}

/** 監査用の秒付き表示（YYYY/MM/DD HH:mm:ss JST） */
export function formatIsoJstSeconds(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const date = new Date(ms + 9 * 3600 * 1000);
  return `${date.getUTCFullYear()}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

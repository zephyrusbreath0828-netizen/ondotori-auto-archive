/**
 * v1.1.0 / v1.1.1 月次取得の純粋ロジック（ブラウザ側）
 *
 * - 1か月を「7日以下」の期間に分割する
 * - 境界の取りこぼしを防ぐため前後1時間を重複して取得する
 * - 重複除去 → 時系列ソート → 対象月フィルタ → 欠測検出
 * - 理論件数（記録間隔から算出）と実件数を比較する
 * - v1.1.1: 記録間隔が未設定（null）の場合は、欠測を算定しない（時間差だけで断定しない）
 *
 * DOM に依存しないため、そのまま Node でテストできる。
 */

/** 1回のAPIリクエストで取得する期間（7日） */
export const CHUNK_SPAN_SECONDS = 7 * 24 * 3600;
/** 期間の境界でデータが欠けないよう、前後1時間を重ねて取得する */
export const CHUNK_OVERLAP_SECONDS = 3600;
/** サーバー側の上限（7日 + 前後1時間） */
export const MAX_CHUNK_SECONDS = CHUNK_SPAN_SECONDS + CHUNK_OVERLAP_SECONDS * 2;
/** 日本標準時のオフセット（秒） */
export const JST_OFFSET_SECONDS = 9 * 3600;

export interface MonthlyPoint {
  /** UNIX秒 */
  t: number;
  /** 生の測定値（"23.5" など）。エラー値 E0〜E3 は null に正規化する */
  ch1: string | null;
  ch2: string | null;
}

export interface ChunkPlan {
  index: number;
  from: number;
  to: number;
}

export interface Gap {
  /** 欠測が始まる時刻（UNIX秒） */
  from: number;
  /** 欠測が終わる時刻（UNIX秒） */
  to: number;
  /** 欠測と推定される時点数 */
  missing: number;
}

export interface MergeOutcome {
  points: MonthlyPoint[];
  /** 対象月の外だったため除外した件数 */
  outOfRange: number;
  /** 重複していたため統合した件数 */
  duplicates: number;
  /** 欠測区間 */
  gaps: Gap[];
  /** 欠測時点数の合計 */
  missing: number;
  /** E0〜E3（機器エラー値）だった件数 */
  errorValues: number;
  /** false = 記録間隔が未設定のため欠測を算定していない */
  intervalKnown: boolean;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * JST の月初 00:00 〜 翌月初 00:00 を UNIX 秒で返す（[start, end) の半開区間）。
 * 月末日・うるう年・タイムゾーンは Date.UTC と固定オフセットで処理する。
 */
export function monthRangeJst(year: number, month: number): { start: number; end: number } {
  const startMs = Date.UTC(year, month - 1, 1) - JST_OFFSET_SECONDS * 1000;
  const endMs =
    Date.UTC(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1) - JST_OFFSET_SECONDS * 1000;
  return { start: Math.floor(startMs / 1000), end: Math.floor(endMs / 1000) };
}

/** 対象期間を 7日以下の区間に分割する（各区分は前後1時間の重複を含む） */
export function planChunks(
  start: number,
  end: number,
  span: number = CHUNK_SPAN_SECONDS,
  overlap: number = CHUNK_OVERLAP_SECONDS,
): ChunkPlan[] {
  const plans: ChunkPlan[] = [];
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return plans;

  let cursor = start;
  while (cursor < end && plans.length < 64) {
    const coreTo = Math.min(cursor + span, end);
    const from = plans.length === 0 ? start : Math.max(start, cursor - overlap);
    const to = Math.min(end, coreTo + overlap);
    plans.push({ index: plans.length, from, to });
    cursor = coreTo;
  }
  return plans;
}

/** 記録間隔から求める理論上の時点数（30日×1分 = 43,200件） */
export function theoreticalCount(start: number, end: number, intervalSeconds: number): number {
  const step = intervalSeconds > 0 ? intervalSeconds : 60;
  return Math.floor(Math.max(0, end - start) / step);
}

function normaliseValue(value: string | null | undefined): { value: string | null; error: boolean } {
  if (value === null || value === undefined) return { value: null, error: false };
  const text = String(value).trim();
  if (text === '') return { value: null, error: false };
  if (/^E[0-9]$/i.test(text)) return { value: null, error: true };
  return { value: text, error: false };
}

/**
 * 期間ごとに取得した生データを1つに統合する。
 * 重複判定は「シリアル番号 + 観測日時」に相当する (シリアルは呼び出し側で固定) t を用いる。
 *
 * intervalSeconds が null の場合は欠測を算定しない（0件ではなく「算定不能」）。
 * 算定していないことは MergeOutcome.intervalKnown=false で判別できる。
 */
export function mergeMonthlyPoints(
  input: Array<Pick<MonthlyPoint, 't' | 'ch1' | 'ch2'>>,
  start: number,
  end: number,
  intervalSeconds: number | null,
): MergeOutcome {
  const seen = new Map<number, MonthlyPoint>();
  let outOfRange = 0;
  let duplicates = 0;
  let errorValues = 0;

  for (const raw of input) {
    const t = Number(raw.t);
    if (!Number.isFinite(t) || t < start || t >= end) {
      outOfRange += 1;
      continue;
    }
    const ch1 = normaliseValue(raw.ch1);
    const ch2 = normaliseValue(raw.ch2);
    if (ch1.error) errorValues += 1;
    if (ch2.error) errorValues += 1;

    const existing = seen.get(t);
    if (existing) {
      duplicates += 1;
      // 期間の重複取得で先に欠損していた場合は、実値で補完する
      if (existing.ch1 === null && ch1.value !== null) existing.ch1 = ch1.value;
      if (existing.ch2 === null && ch2.value !== null) existing.ch2 = ch2.value;
      continue;
    }
    seen.set(t, { t, ch1: ch1.value, ch2: ch2.value });
  }

  const points = [...seen.values()].sort((a, b) => a.t - b.t);
  const intervalKnown = typeof intervalSeconds === 'number' && intervalSeconds > 0;
  const gaps: Gap[] = [];
  let missing = 0;

  if (intervalKnown) {
    const step = intervalSeconds as number;
    for (let index = 1; index < points.length; index += 1) {
      const diff = points[index].t - points[index - 1].t;
      if (diff > step * 1.5) {
        const count = Math.max(1, Math.round(diff / step) - 1);
        gaps.push({ from: points[index - 1].t + step, to: points[index].t - step, missing: count });
        missing += count;
      }
    }
  }

  return { points, outOfRange, duplicates, gaps, missing, errorValues, intervalKnown };
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** UNIX秒 → JST の「YYYY/MM/DD HH:mm」 */
export function formatJst(unix: number | null | undefined): string {
  if (unix === null || unix === undefined || !Number.isFinite(unix)) return '—';
  const date = new Date((unix + JST_OFFSET_SECONDS) * 1000);
  return `${date.getUTCFullYear()}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}`;
}

/**
 * 列: 観測日時 / シリアル番号 / 機器名称 / CH1名称 / CH2名称（UTF-8 BOM + CRLF）
 * v1.1.1: CH名称（気温・水温など）を列名に反映する。
 */
export function buildDeviceCsv(
  serialNumber: string,
  deviceName: string,
  points: MonthlyPoint[],
  ch1Label: string = 'CH1',
  ch2Label: string = 'CH2',
): string {
  const header = ['観測日時', 'シリアル番号', '機器名称', `CH1（${ch1Label}）`, `CH2（${ch2Label}）`];
  const lines = [header.map(csvCell).join(',')];
  for (const point of points) {
    lines.push(
      [formatJst(point.t), serialNumber, deviceName, point.ch1 ?? '', point.ch2 ?? '']
        .map(csvCell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** ondotori_シリアル番号_YYYY_MM.csv */
export function csvFileName(serialNumber: string, year: number, month: number): string {
  return `ondotori_${serialNumber}_${year}_${pad(month)}.csv`;
}

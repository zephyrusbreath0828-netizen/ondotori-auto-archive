import type { MonthRow } from '../types';
import { api } from './api';
import { downloadCsv } from './csv';

const pad = (value: number) => String(value).padStart(2, '0');

function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** 日本時間の「YYYY/MM/DD HH:mm」 */
function jst(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms + 9 * 3600 * 1000);
  return `${date.getUTCFullYear()}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}`;
}

export function monthlyCsvFileName(serial: string | null, year: number, month: number): string {
  return serial
    ? `ondotori_${serial}_${year}_${pad(month)}.csv`
    : `ondotori_all_${year}_${pad(month)}.csv`;
}

/** 列: 観測日時 / シリアル番号 / 機器名称 / CH1温度 / CH2温度（時系列昇順） */
export function buildMonthlyCsv(rows: MonthRow[]): string {
  const header = ['観測日時', 'シリアル番号', '機器名称', 'CH1温度', 'CH2温度'];
  const lines = [header.map(cell).join(',')];
  for (const row of rows) {
    lines.push(
      [
        jst(row.observedAt),
        row.serialNumber,
        row.deviceName,
        row.ch1 === null || row.ch1 === undefined ? '' : String(row.ch1),
        row.ch2 === null || row.ch2 === undefined ? '' : String(row.ch2),
      ]
        .map(cell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** サーバー側でページングしながら全件取得（応答サイズ上限を避ける） */
export async function fetchMonthRows(
  year: number,
  month: number,
  deviceId: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<MonthRow[]> {
  const rows: MonthRow[] = [];
  let offset = 0;
  for (let page = 0; page < 400; page += 1) {
    const result = await api.rows({ year, month, deviceId, offset, limit: 2000 });
    rows.push(...result.rows);
    onProgress?.(rows.length, result.total);
    if (!result.hasMore || result.rows.length === 0) break;
    offset += result.rows.length;
  }
  return rows;
}

export async function downloadMonthlyCsv(
  year: number,
  month: number,
  deviceId: string,
  serial: string | null,
): Promise<number> {
  const rows = await fetchMonthRows(year, month, deviceId);
  downloadCsv(monthlyCsvFileName(serial, year, month), buildMonthlyCsv(rows));
  return rows.length;
}

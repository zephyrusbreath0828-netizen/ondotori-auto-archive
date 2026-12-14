import type { ObservationResult } from '../types';
import { compactDate, deviceOffsetSeconds, formatUnixtime } from './format';

/** セルをCSV用にエスケープ */
function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * 観測データCSVを生成（UTF-8 BOM付き / CRLF / Excel対応）
 * 列: 観測日時, 機器シリアル番号, 機器名称, CH1, CH2
 */
export function buildObservationCsv(result: ObservationResult): string {
  const offset = deviceOffsetSeconds(result.timeDiff, result.dstFlg);
  const ch1 = result.channels.find((channel) => channel.num === '0');
  const ch2 = result.channels.find((channel) => channel.num === '1');

  const header = [
    '観測日時',
    '機器シリアル番号',
    '機器名称',
    ch1 ? `CH1_${ch1.name || '温度'}(${ch1.unit || 'C'})` : 'CH1_温度(C)',
    ch2 ? `CH2_${ch2.name || '温度'}(${ch2.unit || 'C'})` : 'CH2_温度(C)',
  ];

  const lines = [header.map(cell).join(',')];
  for (const row of result.rows) {
    lines.push(
      [
        formatUnixtime(row.unixtime, offset),
        result.serial,
        result.name,
        row.ch1 ?? '',
        row.ch2 ?? '',
      ]
        .map(cell)
        .join(','),
    );
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** ondotori_シリアル番号_YYYYMMDD.csv */
export function csvFileName(result: ObservationResult): string {
  const offset = deviceOffsetSeconds(result.timeDiff, result.dstFlg);
  return `ondotori_${result.serial}_${compactDate(result.request.from, offset)}.csv`;
}

export function downloadCsv(fileName: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

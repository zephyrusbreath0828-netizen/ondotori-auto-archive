import { useCallback, useEffect, useState } from 'react';
import type { MonthRow } from '../types';
import { api } from '../lib/api';
import { formatIsoJst } from '../lib/format';
import { Notice } from '../components/Notice';
import { downloadCsv } from '../lib/csv';

interface DeviceOption {
  id: string;
  serialNumber: string;
  deviceName: string;
  count: number;
}

export function ArchiveView() {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const [year, setYear] = useState(prev.getFullYear());
  const [month, setMonth] = useState(prev.getMonth() + 1);
  const [months, setMonths] = useState<Array<{ year: number; month: number }>>([]);
  const [devices, setDevices] = useState<DeviceOption[]>([]);
  const [deviceId, setDeviceId] = useState('all');
  const [total, setTotal] = useState(0);
  const [rows, setRows] = useState<MonthRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [csvBusy, setCsvBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (y: number, m: number, id: string) => {
    setLoading(true);
    setError(null);
    try {
      const [summary, page] = await Promise.all([
        api.summary(y, m),
        api.rows({ year: y, month: m, deviceId: id, offset: 0, limit: 200 }),
      ]);
      setMonths(summary.months);
      setDevices(
        summary.summary.perDevice.map((item) => ({
          id: item.deviceId,
          serialNumber: item.serialNumber,
          deviceName: item.deviceName,
          count: item.count,
        })),
      );
      setTotal(page.total);
      setRows(page.rows);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '読み込みに失敗しました。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(year, month, deviceId);
  }, [load, year, month, deviceId]);

  const selected = devices.find((device) => device.id === deviceId);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">月次アーカイブ</h1>
        <p className="mt-1 text-[12px] text-ink-mute">
          取得済みのデータを年月・機器別に確認し、CSV（UTF-8 BOM付き）で出力します。
        </p>
      </div>

      {error && <Notice tone="error" title={error} />}

      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">01</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">条件</h2>
            </div>
            <p className="mt-0.5 text-[11px] text-ink-mute">
              {total.toLocaleString('ja-JP')} 件
              {selected && <span className="ml-2">/ {selected.deviceName}</span>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="input mt-0 h-9 w-auto px-2 text-[12px]"
              value={`${year}-${month}`}
              onChange={(event) => {
                const [y, m] = event.target.value.split('-').map(Number);
                setYear(y);
                setMonth(m);
              }}
            >
              {(months.length > 0 ? months : [{ year, month }]).map((item) => (
                <option key={`${item.year}-${item.month}`} value={`${item.year}-${item.month}`}>
                  {item.year}年{item.month}月
                </option>
              ))}
            </select>
            <select
              className="input mt-0 h-9 w-auto px-2 text-[12px]"
              value={deviceId}
              onChange={(event) => setDeviceId(event.target.value)}
            >
              <option value="all">全機器</option>
              {devices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.deviceName}（{device.serialNumber}）
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-primary h-9 px-3 text-[12px]"
              disabled={loading || csvBusy || total === 0}
              onClick={async () => {
                setCsvBusy(true);
                setError(null);
                try {
                  const serial = deviceId === 'all' ? null : selected?.serialNumber ?? null;
                  await downloadMonthlyCsv(year, month, deviceId, serial);
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'CSVの出力に失敗しました。');
                } finally {
                  setCsvBusy(false);
                }
              }}
            >
              {csvBusy ? '出力中…' : 'CSVダウンロード'}
            </button>
          </div>
        </header>

        <div className="px-5 py-3">
          <p className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-ink-mute">
            {monthlyCsvFileName(deviceId === 'all' ? null : selected?.serialNumber ?? null, year, month)}
          </p>
        </div>

        <div className="border-t border-line">
          {loading ? (
            <p className="px-5 py-10 text-center font-mono text-[11px] uppercase tracking-[0.2em] text-ink-mute">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="px-5 py-10 text-center text-[12.5px] text-ink-mute">
              この年月のデータはまだ保存されていません。「月次データ取得」から取得してください。
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-left">
                <thead>
                  <tr className="border-b border-line bg-paper/60">
                    <th className="px-5 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">観測日時</th>
                    <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル</th>
                    <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器名称</th>
                    <th className="px-3 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">CH1 温度</th>
                    <th className="px-5 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">CH2 温度</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={`${row.observedAt}-${row.serialNumber}-${index}`} className="border-b border-line/60 last:border-0">
                      <td className="num px-5 py-2 text-[12px]">{formatIsoJst(row.observedAt)}</td>
                      <td className="num px-3 py-2 text-[12px] text-ink-soft">{row.serialNumber}</td>
                      <td className="px-3 py-2 text-[12px]">{row.deviceName}</td>
                      <td className="num px-3 py-2 text-right text-[12.5px]">{row.ch1 ?? '—'}</td>
                      <td className="num px-5 py-2 text-right text-[12.5px]">{row.ch2 ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {total > rows.length && (
            <p className="border-t border-line px-5 py-2.5 font-mono text-[10.5px] text-ink-mute">
              先頭 {rows.length.toLocaleString('ja-JP')} 件を表示中（全 {total.toLocaleString('ja-JP')} 件）。CSVは全件を出力します。
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

// ---- monthlyCsv.ts を統合（ファイル数削減・機能は同じ） ----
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

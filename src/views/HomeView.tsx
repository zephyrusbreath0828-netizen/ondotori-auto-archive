import { useCallback, useEffect, useState } from 'react';
import type { DashboardSummary, DeviceView, MonthRow } from '../types';
import { api } from '../lib/api';
import { downloadMonthlyCsv, fetchMonthRows } from '../lib/monthlyCsv';
import { formatIsoJst } from '../lib/format';
import { Notice } from '../components/Notice';
import type { TabKey } from '../components/Tabs';

const STATUS_LABEL: Record<string, string> = {
  pending: '待機中',
  running: '実行中',
  completed: '完了',
  partial: '一部失敗',
  failed: '失敗',
};

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'ok' | 'err' | 'warn' }) {
  const color = tone === 'ok' ? 'text-ok' : tone === 'err' ? 'text-err' : tone === 'warn' ? 'text-warn' : 'text-ink';
  return (
    <div className="rounded-md border border-line bg-white px-4 py-3.5">
      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">{label}</p>
      <p className={`mt-1.5 text-[19px] font-bold leading-tight tracking-tightest ${color}`}>{value}</p>
      {sub && <p className="mt-1 text-[11px] text-ink-mute">{sub}</p>}
    </div>
  );
}

export function HomeView({ onNavigate }: { onNavigate: (tab: TabKey) => void }) {
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [year, setYear] = useState<number>(new Date().getFullYear());
  const [month, setMonth] = useState<number>(new Date().getMonth() + 1);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [csvBusy, setCsvBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<MonthRow[] | null>(null);

  const load = useCallback(async (y: number, m: number) => {
    setLoading(true);
    try {
      const [summary, deviceList] = await Promise.all([api.summary(y, m), api.devices()]);
      setData(summary);
      setDevices(deviceList.devices);
      setYear(y);
      setMonth(m);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '読み込みに失敗しました。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(year, month);
    // 初回のみ。以降は月選択で再取得する。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setPreview(null);
  }, [year, month]);

  const lastJob = data?.lastJob ?? null;
  const lastTone = !lastJob ? undefined : lastJob.status === 'completed' ? 'ok' : lastJob.status === 'failed' ? 'err' : 'warn';

  const handlePreview = async () => {
    setCsvBusy('preview');
    try {
      const rows = await fetchMonthRows(year, month, 'all');
      setPreview(rows.slice(0, 50));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '明細の取得に失敗しました。');
    } finally {
      setCsvBusy(null);
    }
  };

  if (loading && !data) {
    return <p className="py-10 text-center font-mono text-[11px] uppercase tracking-[0.2em] text-ink-mute">Loading…</p>;
  }

  return (
    <div className="space-y-5">
      {error && <Notice tone="error" title={error} />}

      <section>
        <div className="mb-2.5 flex items-end justify-between">
          <div>
            <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">ホーム</h1>
            <p className="mt-1 text-[12px] text-ink-mute">
              毎月1日に前月分を自動取得します。取得済みデータは年月・機器ごとにアーカイブされます。
            </p>
          </div>
          <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={() => void load(year, month)}>
            更新
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="最終実行日時"
            value={lastJob ? formatIsoJst(lastJob.finishedAt ?? lastJob.startedAt) : '—'}
            sub={lastJob ? `${lastJob.year}年${lastJob.month}月分 / ${STATUS_LABEL[lastJob.status] ?? lastJob.status}` : 'まだ実行履歴がありません'}
            tone={lastTone}
          />
          <Stat
            label="次回予定日"
            value={data?.nextRun.label ?? '—'}
            sub={data?.cronConfigured ? 'Vercel Cron 登録済み' : 'CRON_SECRET が未設定です'}
            tone={data?.cronConfigured ? 'ok' : 'warn'}
          />
          <Stat
            label="前回取得結果"
            value={lastJob ? `${lastJob.savedRecords.toLocaleString('ja-JP')} 件` : '—'}
            sub={lastJob ? `取得 ${lastJob.totalRecords.toLocaleString('ja-JP')} 件 / 失敗 ${lastJob.devices.filter((d) => d.status === 'failed').length} 台` : '—'}
          />
          <Stat
            label="登録機器数"
            value={`${data?.summary.enabledCount ?? 0} / ${data?.summary.deviceCount ?? 0}`}
            sub="有効 / 全登録"
          />
        </div>
      </section>

      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">01</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">月次アーカイブ</h2>
            </div>
            <p className="mt-0.5 text-[11px] text-ink-mute">年月を選ぶと、機器別の保存件数を確認できます。</p>
          </div>
          <div className="flex items-center gap-2">
            <select
              className="input mt-0 h-9 w-auto px-2 text-[12px]"
              value={`${year}-${month}`}
              onChange={(event) => {
                const [y, m] = event.target.value.split('-').map(Number);
                void load(y, m);
              }}
            >
              {(data?.months ?? [{ year, month }]).map((item) => (
                <option key={`${item.year}-${item.month}`} value={`${item.year}-${item.month}`}>
                  {item.year}年{item.month}月
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-secondary h-9 px-3 text-[12px]"
              disabled={csvBusy !== null || (data?.summary.totalRows ?? 0) === 0}
              onClick={handlePreview}
            >
              {csvBusy === 'preview' ? '読込中…' : '明細プレビュー'}
            </button>
            <button
              type="button"
              className="btn-primary h-9 px-3 text-[12px]"
              disabled={csvBusy !== null || (data?.summary.totalRows ?? 0) === 0}
              onClick={async () => {
                setCsvBusy('all');
                try {
                  await downloadMonthlyCsv(year, month, 'all', null);
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : 'CSVの出力に失敗しました。');
                } finally {
                  setCsvBusy(null);
                }
              }}
            >
              全機器CSV
            </button>
          </div>
        </header>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left">
            <thead>
              <tr className="border-b border-line bg-paper/60">
                <th className="px-5 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル</th>
                <th className="px-3 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">保存件数</th>
                <th className="px-5 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">CSV</th>
              </tr>
            </thead>
            <tbody>
              {(data?.summary.perDevice ?? []).map((device) => (
                <tr key={device.deviceId} className="border-b border-line/60 last:border-0">
                  <td className="px-5 py-2.5 text-[12.5px] text-ink">
                    {device.deviceName}
                    {!device.enabled && <span className="ml-2 text-[10.5px] text-ink-mute">（無効）</span>}
                  </td>
                  <td className="num px-3 py-2.5 text-[12px] text-ink-soft">{device.serialNumber}</td>
                  <td className="num px-3 py-2.5 text-right text-[12.5px]">{device.count.toLocaleString('ja-JP')}</td>
                  <td className="px-5 py-2.5 text-right">
                    <button
                      type="button"
                      className="btn-ghost h-7 px-2 text-[11.5px]"
                      disabled={csvBusy !== null || device.count === 0}
                      onClick={async () => {
                        setCsvBusy(device.deviceId);
                        try {
                          await downloadMonthlyCsv(year, month, device.deviceId, device.serialNumber);
                        } catch (caught) {
                          setError(caught instanceof Error ? caught.message : 'CSVの出力に失敗しました。');
                        } finally {
                          setCsvBusy(null);
                        }
                      }}
                    >
                      {csvBusy === device.deviceId ? '出力中…' : 'ダウンロード'}
                    </button>
                  </td>
                </tr>
              ))}
              {(data?.summary.perDevice ?? []).length === 0 && (
                <tr>
                  <td colSpan={4} className="px-5 py-8 text-center text-[12.5px] text-ink-mute">
                    機器が登録されていません。「機器管理」から追加してください。
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr className="border-t border-line bg-paper/40">
                <td className="px-5 py-2.5 text-[12px] font-semibold text-ink">合計</td>
                <td />
                <td className="num px-3 py-2.5 text-right text-[12.5px] font-bold">
                  {(data?.summary.totalRows ?? 0).toLocaleString('ja-JP')}
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>

        {preview && (
          <div className="border-t border-line px-5 py-4">
            <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">
              PREVIEW / 先頭 {preview.length} 件（全 {(data?.summary.totalRows ?? 0).toLocaleString('ja-JP')} 件）
            </p>
            <div className="max-h-[260px] overflow-y-auto rounded border border-line">
              <table className="w-full text-left">
                <thead className="sticky top-0 bg-paper">
                  <tr className="border-b border-line">
                    <th className="px-3 py-1.5 text-[10.5px] text-ink-mute">観測日時</th>
                    <th className="px-3 py-1.5 text-[10.5px] text-ink-mute">シリアル</th>
                    <th className="px-3 py-1.5 text-[10.5px] text-ink-mute">機器名称</th>
                    <th className="px-3 py-1.5 text-right text-[10.5px] text-ink-mute">CH1</th>
                    <th className="px-3 py-1.5 text-right text-[10.5px] text-ink-mute">CH2</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.map((row, index) => (
                    <tr key={`${row.observedAt}-${row.serialNumber}-${index}`} className="border-b border-line/50 last:border-0">
                      <td className="num px-3 py-1.5 text-[11.5px]">{formatIsoJst(row.observedAt)}</td>
                      <td className="num px-3 py-1.5 text-[11.5px] text-ink-soft">{row.serialNumber}</td>
                      <td className="px-3 py-1.5 text-[11.5px]">{row.deviceName}</td>
                      <td className="num px-3 py-1.5 text-right text-[11.5px]">{row.ch1 ?? '—'}</td>
                      <td className="num px-3 py-1.5 text-right text-[11.5px]">{row.ch2 ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="card">
          <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">02</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">機器管理</h2>
            </div>
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={() => onNavigate('devices')}>
              開く
            </button>
          </header>
          <ul className="divide-y divide-line/60">
            {devices.slice(0, 5).map((device) => (
              <li key={device.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[12.5px] text-ink">
                    {device.deviceName}
                    {!device.enabled && <span className="ml-2 text-[10.5px] text-ink-mute">（無効）</span>}
                  </p>
                  <p className="font-mono text-[10.5px] text-ink-mute">
                    {device.serialNumber}
                    {device.location ? ` · ${device.location}` : ''}
                  </p>
                </div>
              </li>
            ))}
            {devices.length === 0 && (
              <li className="px-5 py-6 text-center text-[12px] text-ink-mute">まだ機器が登録されていません。</li>
            )}
          </ul>
        </section>

        <section className="card">
          <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">03</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">直近の取得履歴</h2>
            </div>
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={() => onNavigate('history')}>
              すべて見る
            </button>
          </header>
          <div className="px-5 py-3">
            {lastJob ? (
              <div className="space-y-1.5">
                <p className="text-[12.5px] text-ink">
                  {lastJob.year}年{lastJob.month}月分
                  <span className="ml-2 rounded border border-line px-1.5 py-0.5 font-mono text-[10.5px] text-ink-mute">
                    {STATUS_LABEL[lastJob.status] ?? lastJob.status}
                  </span>
                </p>
                <p className="font-mono text-[11px] text-ink-mute">
                  保存 {lastJob.savedRecords.toLocaleString('ja-JP')} 件 · {formatIsoJst(lastJob.finishedAt ?? lastJob.startedAt)}
                </p>
                {lastJob.errorMessage && <p className="text-[11px] text-err">{lastJob.errorMessage}</p>}
              </div>
            ) : (
              <p className="py-3 text-center text-[12px] text-ink-mute">まだ取得履歴がありません。</p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

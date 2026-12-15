import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeviceMonthResult, MonthlyDevice, MonthlyStatus } from '../types';
import { api } from '../lib/api';
import {
  buildDeviceCsv,
  csvFileName,
  formatJst,
  mergeMonthlyPoints,
  monthRangeJst,
  planChunks,
  theoreticalCount,
  type MonthlyPoint,
} from '../lib/monthlyChunks';
import {
  devicesFromJson,
  devicesToJson,
  loadDevices,
  monthLabel,
  removeDevice,
  saveDevices,
  upsertDevice,
  validateDevice,
  yearOptions,
} from '../lib/deviceStore';
import { createZip, downloadBlob } from '../lib/zip';
import { downloadCsv } from '../lib/csv';
import { Notice } from '../components/Notice';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const STATUS_LABEL: Record<MonthlyStatus, string> = {
  ok: '成功',
  partial: '不完全',
  failed: '失敗',
};

const STATUS_TONE: Record<MonthlyStatus, string> = {
  ok: 'border-ok/30 bg-ok/[0.07] text-ok',
  partial: 'border-warn/30 bg-warn/[0.07] text-warn',
  failed: 'border-err/30 bg-err/[0.06] text-err',
};

const EMPTY_FORM = {
  id: '',
  serialNumber: '',
  deviceName: '',
  location: '',
  ch1Name: 'CH1',
  ch2Name: 'CH2',
  intervalMinutes: '1',
  enabled: true,
};

type FormState = typeof EMPTY_FORM;

export function MonthlyCsvView() {
  const now = new Date();
  const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const [devices, setDevices] = useState<MonthlyDevice[]>([]);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [year, setYear] = useState(previous.getFullYear());
  const [month, setMonth] = useState(previous.getMonth() + 1);
  const [selected, setSelected] = useState<string[]>([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ device: string; index: number; total: number; rows: number } | null>(null);
  const [results, setResults] = useState<DeviceMonthResult[]>([]);
  const cancelRef = useRef(false);

  useEffect(() => {
    const stored = loadDevices();
    setDevices(stored);
    setSelected(stored.filter((device) => device.enabled).map((device) => device.id));
  }, []);

  const persist = useCallback((next: MonthlyDevice[]) => {
    setDevices(next);
    saveDevices(next);
  }, []);

  const { start, end } = monthRangeJst(year, month);

  const handleSaveForm = () => {
    const input = {
      id: form.id || undefined,
      serialNumber: form.serialNumber,
      deviceName: form.deviceName,
      location: form.location,
      ch1Name: form.ch1Name,
      ch2Name: form.ch2Name,
      intervalMinutes: Number(form.intervalMinutes),
      enabled: form.enabled,
    };
    const problem = validateDevice(input);
    if (problem) {
      setFormError(problem);
      return;
    }
    const next = upsertDevice(devices, input);
    persist(next);
    setSelected((current) => (current.includes(input.id ?? '') ? current : [...current, next[next.length - 1].id]));
    setForm(EMPTY_FORM);
    setFormError(null);
    setShowForm(false);
  };

  const handleEdit = (device: MonthlyDevice) => {
    setForm({
      id: device.id,
      serialNumber: device.serialNumber,
      deviceName: device.deviceName,
      location: device.location,
      ch1Name: device.ch1Name,
      ch2Name: device.ch2Name,
      intervalMinutes: String(device.intervalMinutes),
      enabled: device.enabled,
    });
    setFormError(null);
    setShowForm(true);
  };

  const handleDelete = (device: MonthlyDevice) => {
    if (!window.confirm(`「${device.deviceName}」をこの画面の機器リストから削除します。よろしいですか？`)) return;
    persist(removeDevice(devices, device.id));
    setSelected((current) => current.filter((id) => id !== device.id));
  };

  const handleExport = () => {
    const blob = new Blob([devicesToJson(devices)], { type: 'application/json' });
    downloadBlob('ondotori_devices.json', blob);
  };

  const handleImport = async (file: File) => {
    const text = await file.text();
    const parsed = devicesFromJson(text);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    persist(parsed.devices);
    setSelected(parsed.devices.filter((device) => device.enabled).map((device) => device.id));
    setInfo(`${parsed.devices.length}台の機器情報を読み込みました。`);
    setError(null);
  };

  const fetchDevice = async (device: MonthlyDevice, targetYear: number, targetMonth: number): Promise<DeviceMonthResult> => {
    const range = monthRangeJst(targetYear, targetMonth);
    const plans = planChunks(range.start, range.end);
    const intervalSeconds = Math.max(60, device.intervalMinutes * 60);
    const points: MonthlyPoint[] = [];
    let truncatedChunks = 0;

    for (const plan of plans) {
      if (cancelRef.current) throw new Error('取得を中止しました。');
      setProgress({ device: device.deviceName, index: plan.index + 1, total: plans.length, rows: points.length });

      const response = await api.monthlyChunk({ serial: device.serialNumber, from: plan.from, to: plan.to });
      if (!response.complete) truncatedChunks += 1;
      for (const row of response.rows) points.push({ t: row.t, ch1: row.ch1, ch2: row.ch2 });

      if (plan.index < plans.length - 1) await sleep(3400);
    }

    const merged = mergeMonthlyPoints(points, range.start, range.end, intervalSeconds);
    const expected = theoreticalCount(range.start, range.end, intervalSeconds);

    let status: MonthlyStatus = 'ok';
    let message = '';
    if (merged.points.length === 0) {
      status = 'failed';
      message = '観測データが0件でした。機器の記録設定とシリアル番号を確認してください。';
    } else if (truncatedChunks > 0) {
      status = 'partial';
      message = `APIの件数上限により ${truncatedChunks} 区間で取得が途中終了しました。完全な月次データではありません。`;
    } else if (merged.gaps.length > 0) {
      status = 'partial';
      message = `欠測が ${merged.gaps.length} か所（合計 ${merged.missing.toLocaleString('ja-JP')} 時点）あります。機器側の記録停止や通信断の可能性があります。`;
    }

    return {
      deviceId: device.id,
      serialNumber: device.serialNumber,
      deviceName: device.deviceName,
      year: targetYear,
      month: targetMonth,
      status,
      message,
      chunks: plans.length,
      truncatedChunks,
      records: merged.points.length,
      duplicates: merged.duplicates,
      missing: merged.missing,
      theoretical: expected,
      gapCount: merged.gaps.length,
      errorValues: merged.errorValues,
      firstAt: merged.points.length > 0 ? merged.points[0].t : null,
      lastAt: merged.points.length > 0 ? merged.points[merged.points.length - 1].t : null,
      fileName: csvFileName(device.serialNumber, targetYear, targetMonth),
      csv: merged.points.length > 0 ? buildDeviceCsv(device.serialNumber, device.deviceName, merged.points) : null,
    };
  };

  const runAll = async () => {
    const targets = devices.filter((device) => device.enabled && selected.includes(device.id));
    if (targets.length === 0) {
      setError('取得する機器を1台以上選んでください。');
      return;
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    setResults([]);
    cancelRef.current = false;

    const collected: DeviceMonthResult[] = [];
    try {
      for (let index = 0; index < targets.length; index += 1) {
        if (cancelRef.current) break;
        const device = targets[index];
        try {
          const result = await fetchDevice(device, year, month);
          collected.push(result);
        } catch (caught) {
          collected.push({
            deviceId: device.id,
            serialNumber: device.serialNumber,
            deviceName: device.deviceName,
            year,
            month,
            status: 'failed',
            message: caught instanceof Error ? caught.message : '取得に失敗しました。',
            chunks: 0,
            truncatedChunks: 0,
            records: 0,
            duplicates: 0,
            missing: 0,
            theoretical: 0,
            gapCount: 0,
            errorValues: 0,
            firstAt: null,
            lastAt: null,
            fileName: csvFileName(device.serialNumber, year, month),
            csv: null,
          });
        }
        setResults([...collected]);
        if (index < targets.length - 1) await sleep(3400);
      }
      setInfo(`${collected.filter((item) => item.status === 'ok').length}台が完全に取得できました。`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const retryOne = async (result: DeviceMonthResult) => {
    const device = devices.find((item) => item.id === result.deviceId);
    if (!device) return;
    setBusy(true);
    setError(null);
    try {
      const next = await fetchDevice(device, result.year, result.month);
      setResults((current) => current.map((item) => (item.deviceId === result.deviceId ? next : item)));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '再実行に失敗しました。');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const downloadOne = (result: DeviceMonthResult) => {
    if (!result.csv) {
      setError('この機器は取得に失敗したため、CSVを作成できませんでした。');
      return;
    }
    if (result.status !== 'ok' && !window.confirm('この機器のデータは不完全です（欠測または取得途中終了）。CSVをダウンロードしますか？')) {
      return;
    }
    downloadCsv(result.fileName, result.csv);
  };

  const downloadZip = () => {
    const complete = results.filter((item) => item.status === 'ok' && item.csv);
    if (complete.length === 0) {
      setError('完全に取得できた機器がないため、一括ダウンロードできません。個別に再実行してください。');
      return;
    }
    const blob = createZip(complete.map((item) => ({ name: item.fileName, content: item.csv ?? '' })));
    downloadBlob(`ondotori_${year}_${String(month).padStart(2, '0')}.zip`, blob);
    if (complete.length < results.length) {
      setInfo(`完全に取得できた ${complete.length} 台分のみZIPに収録しました（不完全な機器は除外）。`);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">月次CSV出力</h1>
        <p className="mt-1 text-[12px] text-ink-mute">
          指定した月の観測データを7日以下の期間に分割して取得し、1台ごとに1つのCSVへまとめます。
          機器情報はこのブラウザに保存され、サーバーには保存されません。
        </p>
      </div>

      {error && <Notice tone="error" title="エラー">{error}</Notice>}
      {info && <Notice tone="info" title="状況">{info}</Notice>}

      <section className="card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">01</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">機器リスト（このブラウザに保存）</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-secondary h-8 px-2.5 text-[12px]" onClick={() => { setForm(EMPTY_FORM); setShowForm(true); setFormError(null); }}>
              機器を追加
            </button>
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={handleExport} disabled={devices.length === 0}>
              JSON保存
            </button>
            <label className="btn-ghost h-8 cursor-pointer px-2.5 text-[12px] leading-8">
              読み込み
              <input
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void handleImport(file);
                  event.target.value = '';
                }}
              />
            </label>
          </div>
        </header>

        <div className="px-5 py-4">
          {devices.length === 0 && !showForm && (
            <p className="py-6 text-center text-[12.5px] text-ink-mute">
              まだ機器がありません。「機器を追加」から、TR-71wb のシリアル番号（8文字）と機器名称を登録してください。
            </p>
          )}

          {devices.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-left">
                <thead>
                  <tr className="border-b border-line">
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">対象</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器名称</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル番号</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">設置場所</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">CH1 / CH2</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">記録間隔</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((device) => (
                    <tr key={device.id} className="border-b border-line/60 last:border-0">
                      <td className="py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`${device.deviceName}を対象にする`}
                          checked={selected.includes(device.id)}
                          disabled={!device.enabled}
                          onChange={(event) =>
                            setSelected((current) =>
                              event.target.checked ? [...current, device.id] : current.filter((id) => id !== device.id),
                            )
                          }
                        />
                      </td>
                      <td className="py-2.5 text-[12.5px]">
                        {device.deviceName}
                        {!device.enabled && <span className="ml-1.5 text-[10.5px] text-ink-mute">（無効）</span>}
                      </td>
                      <td className="py-2.5 font-mono text-[11.5px] text-ink-soft">{device.serialNumber}</td>
                      <td className="py-2.5 text-[12px] text-ink-soft">{device.location || '—'}</td>
                      <td className="py-2.5 text-[11.5px] text-ink-soft">
                        {device.ch1Name} / {device.ch2Name}
                      </td>
                      <td className="py-2.5 num text-[11.5px] text-ink-soft">{device.intervalMinutes}分</td>
                      <td className="py-2.5 text-right">
                        <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => handleEdit(device)}>
                          編集
                        </button>
                        <button type="button" className="btn-ghost h-7 px-2 text-[11.5px] text-err" onClick={() => handleDelete(device)}>
                          削除
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {showForm && (
            <div className="mt-4 rounded-md border border-line bg-paper-warm/60 p-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className="label" htmlFor="f-name">機器名称</label>
                  <input id="f-name" className="input" value={form.deviceName} onChange={(event) => setForm({ ...form, deviceName: event.target.value })} placeholder="例: 第一倉庫" />
                </div>
                <div>
                  <label className="label" htmlFor="f-serial">シリアル番号（8文字）</label>
                  <input id="f-serial" className="input font-mono" value={form.serialNumber} onChange={(event) => setForm({ ...form, serialNumber: event.target.value.toUpperCase() })} placeholder="例: 52120001" maxLength={8} />
                </div>
                <div>
                  <label className="label" htmlFor="f-loc">設置場所</label>
                  <input id="f-loc" className="input" value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })} placeholder="例: 2階 倉庫A" />
                </div>
                <div>
                  <label className="label" htmlFor="f-ch1">CH1名称</label>
                  <input id="f-ch1" className="input" value={form.ch1Name} onChange={(event) => setForm({ ...form, ch1Name: event.target.value })} />
                </div>
                <div>
                  <label className="label" htmlFor="f-ch2">CH2名称</label>
                  <input id="f-ch2" className="input" value={form.ch2Name} onChange={(event) => setForm({ ...form, ch2Name: event.target.value })} />
                </div>
                <div>
                  <label className="label" htmlFor="f-interval">記録間隔（分）</label>
                  <input id="f-interval" type="number" min={1} max={1440} className="input num" value={form.intervalMinutes} onChange={(event) => setForm({ ...form, intervalMinutes: event.target.value })} />
                </div>
              </div>
              <label className="mt-3 flex items-center gap-2 text-[12px] text-ink">
                <input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />
                有効（月次取得の対象にする）
              </label>
              {formError && <p className="mt-2 text-[11.5px] text-err">{formError}</p>}
              <div className="mt-3 flex gap-2">
                <button type="button" className="btn-primary h-8 px-3 text-[12px]" onClick={handleSaveForm}>
                  保存
                </button>
                <button type="button" className="btn-ghost h-8 px-3 text-[12px]" onClick={() => { setShowForm(false); setForm(EMPTY_FORM); setFormError(null); }}>
                  キャンセル
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="card">
        <header className="border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">02</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">対象年月と取得</h2>
          </div>
        </header>
        <div className="space-y-4 px-5 py-4">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="csv-year" className="label">対象年</label>
              <select id="csv-year" className="input px-2" value={year} onChange={(event) => setYear(Number(event.target.value))}>
                {yearOptions(now).map((value) => (
                  <option key={value} value={value}>{value}年</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="csv-month" className="label">対象月</label>
              <select id="csv-month" className="input px-2" value={month} onChange={(event) => setMonth(Number(event.target.value))}>
                {Array.from({ length: 12 }, (_, index) => index + 1).map((value) => (
                  <option key={value} value={value}>{value}月</option>
                ))}
              </select>
            </div>
            <button type="button" className="btn-primary h-9 px-4 text-[12.5px]" disabled={busy || selected.length === 0} onClick={runAll}>
              {busy ? '取得中…' : '月次データを取得してCSVを作成'}
            </button>
            {busy && (
              <button type="button" className="btn-ghost h-9 px-3 text-[12px]" onClick={() => { cancelRef.current = true; }}>
                中止
              </button>
            )}
          </div>

          <p className="text-[11px] leading-relaxed text-ink-mute">
            {monthLabel(year, month)} の取得範囲は {formatJst(start)} 〜 {formatJst(end)}（日本時間）です。
            7日ごとに分割し、境界の取りこぼしを防ぐため前後1時間を重複取得してから重複を除去します。
          </p>

          {progress && (
            <p className="text-[12px] text-ink-soft">
              {progress.device} を取得中… {progress.index} / {progress.total} 区間（累計 {progress.rows.toLocaleString('ja-JP')} 件）
            </p>
          )}
        </div>
      </section>

      {results.length > 0 && (
        <section className="card">
          <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">03</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">取得結果とダウンロード</h2>
            </div>
            <button type="button" className="btn-secondary h-8 px-2.5 text-[12px]" onClick={downloadZip}>
              全機器をまとめてZIPでダウンロード
            </button>
          </header>
          <div className="px-5 py-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left">
                <thead>
                  <tr className="border-b border-line">
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">結果</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">観測開始</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">観測終了</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">レコード</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">重複除去</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">欠測</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">理論値</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((result) => (
                    <tr key={result.deviceId} className="border-b border-line/60 last:border-0 align-top">
                      <td className="py-2.5 text-[12.5px]">
                        {result.deviceName}
                        <span className="ml-1.5 font-mono text-[10.5px] text-ink-mute">{result.serialNumber}</span>
                        <p className="font-mono text-[10.5px] text-ink-mute">{result.fileName}</p>
                        {result.message && <p className="mt-1 max-w-[320px] text-[11px] leading-relaxed text-ink-soft">{result.message}</p>}
                      </td>
                      <td className="py-2.5">
                        <span className={`rounded border px-1.5 py-0.5 text-[11px] ${STATUS_TONE[result.status]}`}>
                          {STATUS_LABEL[result.status]}
                        </span>
                      </td>
                      <td className="py-2.5 font-mono text-[11px] text-ink-soft">{formatJst(result.firstAt)}</td>
                      <td className="py-2.5 font-mono text-[11px] text-ink-soft">{formatJst(result.lastAt)}</td>
                      <td className="py-2.5 num text-right text-[12px]">{result.records.toLocaleString('ja-JP')}</td>
                      <td className="py-2.5 num text-right text-[12px]">{result.duplicates.toLocaleString('ja-JP')}</td>
                      <td className="py-2.5 num text-right text-[12px]">
                        {result.missing.toLocaleString('ja-JP')}
                        {result.gapCount > 0 && <span className="ml-1 text-[10.5px] text-ink-mute">({result.gapCount}か所)</span>}
                      </td>
                      <td className="py-2.5 num text-right text-[12px] text-ink-mute">{result.theoretical.toLocaleString('ja-JP')}</td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => downloadOne(result)} disabled={!result.csv}>
                          CSV
                        </button>
                        <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => void retryOne(result)} disabled={busy}>
                          再実行
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 border-t border-line pt-3 text-[10.5px] leading-relaxed text-ink-mute">
              理論値は「記録間隔 × 対象期間」から求めた件数です（1分・30日で43,200件、31日で44,640件）。
              開始時刻や機器の設定により実際の件数は変わるため、理論値と一致しないことだけでは失敗と判定しません。
              「不完全」は、欠測が見つかった場合、またはAPIの件数上限で取得が途中終了した場合です。
            </p>
          </div>
        </section>
      )}
    </div>
  );
}

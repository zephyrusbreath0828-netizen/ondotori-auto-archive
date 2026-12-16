import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ApiErrorPayload, DashboardSummary, DeviceStatusItem, MonthlyDevice } from '../types';
import { api, ApiClientError } from '../lib/api';
import { HEALTH_LABEL, HEALTH_TONE, judgeHealth, statusTimeLabel, type HealthVerdict } from '../lib/deviceStatus';
import { loadDevices, loadStatusCache, saveStatusCache } from '../lib/deviceStore';
import { effectiveSeries } from '../lib/seriesResolve';
import {
  loadHomeSelection,
  periodLabel,
  periodRange,
  restoreSelection,
  saveHomeSelection,
  type HomePeriodKey,
} from '../lib/homeStore';
import { fetchPeriodPoints } from '../lib/periodFetch';
import { buildDeviceCsv, formatJst, type MergeOutcome, type MonthlyPoint } from '../lib/monthlyChunks';
import { downloadMonthlyCsv } from '../lib/monthlyCsv';
import { downloadCsv } from '../lib/csv';
import { formatIsoJst, localInputToUnix, toLocalInputValue } from '../lib/format';
import type { TabKey } from '../components/Tabs';
import { DevicePicker } from '../components/DevicePicker';
import { LatestValues } from '../components/LatestValues';
import { ObservationDataTable } from '../components/ObservationDataTable';
import { TimeSeriesChart } from '../components/TimeSeriesChart';
import { Notice } from '../components/Notice';

/**
 * v1.1.3 ホーム画面
 *
 * ① シリーズ選択 → ② デバイス選択 → ③ 接続確認・データ表示
 * → ④ 接続状態 → ⑤ 最新観測データ → ⑥ グラフ → ⑦ 一覧
 *
 * API は既存の /api/monthly/status（/devices/current と /devices/latest-data）と
 * /api/monthly/chunk（/devices/data）だけを使う。接続テストと同じサーバー側認証を再利用し、
 * 新しいエンドポイントは追加していない。
 */

type Phase = 'idle' | 'running' | 'done' | 'error';

interface HomeResult {
  device: MonthlyDevice;
  item: DeviceStatusItem | null;
  verdict: HealthVerdict | null;
  apiOk: boolean;
  points: MonthlyPoint[];
  merge: MergeOutcome | null;
  chunks: number;
  truncatedChunks: number;
  from: number;
  to: number;
  fetchedAt: number;
  recordSupported: boolean;
  emptyReason: string | null;
  unsupported: boolean;
}

const PERIODS: Array<{ key: HomePeriodKey; label: string }> = [
  { key: '24h', label: '24時間' },
  { key: '7d', label: '7日' },
  { key: '30d', label: '30日' },
  { key: 'custom', label: '任意期間' },
];

const STATUS_LABEL: Record<string, string> = {
  pending: '待機中',
  running: '実行中',
  completed: '完了',
  partial: '一部失敗',
  failed: '失敗',
};

function toErrorPayload(error: unknown): ApiErrorPayload {
  if (error instanceof ApiClientError) {
    return { kind: error.kind, message: error.message, httpStatus: error.httpStatus, apiCode: error.apiCode, hint: error.hint };
  }
  return { kind: 'network', message: error instanceof Error ? error.message : '不明なエラーが発生しました。' };
}

function Metric({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'ok' | 'err' | 'warn' }) {
  const color = tone === 'ok' ? 'text-ok' : tone === 'err' ? 'text-err' : tone === 'warn' ? 'text-warn' : 'text-ink';
  return (
    <div className="rounded-md border border-line bg-white px-3.5 py-3">
      <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">{label}</p>
      <p className={`mt-1 text-[14px] font-bold leading-tight tracking-tightest ${color}`}>{value}</p>
      {sub && <p className="mt-1 text-[10.5px] leading-snug text-ink-mute">{sub}</p>}
    </div>
  );
}

export function HomeView({
  onNavigate,
  onOpenCsv,
  supabaseReady,
}: {
  onNavigate: (tab: TabKey) => void;
  onOpenCsv: (serial: string) => void;
  supabaseReady: boolean;
}) {
  const previous = new Date();
  previous.setDate(1);
  previous.setMonth(previous.getMonth() - 1);

  const [devices, setDevices] = useState<MonthlyDevice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [series, setSeries] = useState<'tr7' | 'rtr500b' | 'rtr500' | 'other'>('tr7');
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [periodKey, setPeriodKey] = useState<HomePeriodKey>('24h');
  const [customFrom, setCustomFrom] = useState(() => toLocalInputValue(new Date(Date.now() - 24 * 3600 * 1000)));
  const [customTo, setCustomTo] = useState(() => toLocalInputValue(new Date()));

  const [phase, setPhase] = useState<Phase>('idle');
  const [result, setResult] = useState<HomeResult | null>(null);
  const [apiError, setApiError] = useState<ApiErrorPayload | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, DeviceStatusItem>>({});

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archive, setArchive] = useState<DashboardSummary | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [year] = useState(previous.getFullYear());
  const [month] = useState(previous.getMonth() + 1);
  const [csvBusy, setCsvBusy] = useState<string | null>(null);

  /* 起動時: 機器リストと前回の選択を復元する */
  useEffect(() => {
    const stored = loadDevices();
    setDevices(stored);
    const saved = loadHomeSelection();
    const restored = restoreSelection(saved, stored);
    setSeries(restored.series);
    setDeviceId(restored.device ? restored.device.id : null);
    setPeriodKey(saved.periodKey);
    setStatusMap(loadStatusCache().items);
    if (restored.cleared) {
      setNotice('前回選択していた機器は削除または無効になっているため、選択を解除しました。');
    }
    setLoaded(true);
  }, []);

  /* 選択状態の保存（削除・無効化された機器は復元時に解除される） */
  useEffect(() => {
    if (!loaded) return;
    saveHomeSelection({ series, deviceId, periodKey });
  }, [loaded, series, deviceId, periodKey]);

  const selectedDevice = useMemo(
    () => devices.find((device) => device.id === deviceId) ?? null,
    [devices, deviceId],
  );

  const seriesDevices = useMemo(
    () => devices.filter((device) => effectiveSeries(device, devices) === series),
    [devices, series],
  );

  const seriesCounts = useMemo(() => {
    const counts: Record<'tr7' | 'rtr500b' | 'rtr500' | 'other', number> = { tr7: 0, rtr500b: 0, rtr500: 0, other: 0 };
    for (const device of devices) counts[effectiveSeries(device, devices)] += 1;
    return counts;
  }, [devices]);

  const channels = useMemo(
    () => (selectedDevice?.channels ?? []).map((channel) => ({ label: channel.label, unit: channel.unit })),
    [selectedDevice],
  );

  const run = async (device: MonthlyDevice) => {
    let range: { from: number; to: number } | null = null;
    if (periodKey === 'custom') {
      const from = localInputToUnix(customFrom);
      const to = localInputToUnix(customTo);
      if (from === null || to === null) {
        setApiError({ kind: 'validation', message: '任意期間の日時を正しく入力してください（例: 2026-12-01T00:00）。' });
        setResult(null);
        setPhase('error');
        return;
      }
      if (from >= to) {
        setApiError({ kind: 'validation', message: '開始日時は終了日時より前に設定してください。' });
        setResult(null);
        setPhase('error');
        return;
      }
      range = { from, to };
    } else {
      range = periodRange(periodKey, Math.floor(Date.now() / 1000));
    }

    const serial = device.serialNumber;
    setPhase('running');
    setProgress(null);
    setResult(null);
    setApiError(null);
    setNotice(null);

    const fetchedAt = Math.floor(Date.now() / 1000);

    try {
      const statusResponse = await api.deviceStatus([serial]);
      const item = statusResponse.items.find((entry) => entry.serial === serial) ?? null;
      const nextStatus: Record<string, DeviceStatusItem> = { ...statusMap };
      if (item) nextStatus[serial] = item;
      saveStatusCache(nextStatus, statusResponse.checkedAt);
      setStatusMap(nextStatus);

      const verdict = judgeHealth(device, item, Math.floor(Date.now() / 1000));
      const recordSupported = Boolean(item?.recordSupported) && device.role !== 'base';

      if (!item || !item.found) {
        setResult({
          device,
          item,
          verdict,
          apiOk: true,
          points: [],
          merge: null,
          chunks: 0,
          truncatedChunks: 0,
          from: range.from,
          to: range.to,
          fetchedAt,
          recordSupported: false,
          emptyReason:
            'APIには接続できましたが、このシリアル番号の機器が WebStorage の登録機器一覧に見つかりませんでした。シリアル番号と機器の登録状況を確認してください。',
          unsupported: false,
        });
        setPhase('done');
        return;
      }

      if (!recordSupported) {
        setResult({
          device,
          item,
          verdict,
          apiOk: true,
          points: [],
          merge: null,
          chunks: 0,
          truncatedChunks: 0,
          from: range.from,
          to: range.to,
          fetchedAt,
          recordSupported: false,
          emptyReason:
            device.role === 'base'
              ? '親機（ベースユニット）は計測値を持ちません。子機を選んで確認してください。'
              : null,
          unsupported: device.role !== 'base',
        });
        setPhase('done');
        return;
      }

      const fetched = await fetchPeriodPoints({
        serial,
        from: range.from,
        to: range.to,
        intervalSeconds: device.intervalMinutes === null ? null : Math.max(60, device.intervalMinutes * 60),
        onProgress: (done, total) => setProgress({ done, total }),
      });

      setResult({
        device,
        item,
        verdict,
        apiOk: true,
        points: fetched.points,
        merge: fetched.merge,
        chunks: fetched.chunks,
        truncatedChunks: fetched.truncatedChunks,
        from: fetched.from,
        to: fetched.to,
        fetchedAt,
        recordSupported: true,
        emptyReason:
          fetched.points.length === 0 ? 'APIには接続できましたが、指定期間の観測データがありません。' : null,
        unsupported: false,
      });
      setPhase('done');
    } catch (caught) {
      const payload = toErrorPayload(caught);
      setApiError(payload);
      setResult(null);
      setPhase('error');
    } finally {
      setProgress(null);
    }
  };

  const loadArchive = useCallback(async (targetYear: number, targetMonth: number) => {
    try {
      const summary = await api.summary(targetYear, targetMonth);
      setArchive(summary);
      setArchiveError(null);
    } catch (caught) {
      setArchive(null);
      setArchiveError(
        `自動アーカイブの情報を取得できませんでした（Supabase 未設定の場合は利用できません）: ${
          caught instanceof Error ? caught.message : '不明なエラー'
        }`,
      );
    }
  }, []);

  useEffect(() => {
    if (!archiveOpen || !supabaseReady) return;
    void loadArchive(year, month);
  }, [archiveOpen, supabaseReady, year, month, loadArchive]);

  const lastJob = archive?.lastJob ?? null;
  const cachedStatus: DeviceStatusItem | null = selectedDevice
    ? statusMap[selectedDevice.serialNumber]
    : null;
  const verdictNow = selectedDevice ? judgeHealth(selectedDevice, cachedStatus, Math.floor(Date.now() / 1000)) : null;

  const handleDeviceChange = (device: MonthlyDevice) => {
    const nextSeries = effectiveSeries(device, devices);
    setSeries(nextSeries);
    setDeviceId(device.id);
    setSearch('');
    setResult(null);
    setApiError(null);
    setPhase('idle');
    setNotice(null);
  };

  const handleSeriesChange = (next: 'tr7' | 'rtr500b' | 'rtr500' | 'other') => {
    setSeries(next);
    setDeviceId(null);
    setSearch('');
    setResult(null);
    setApiError(null);
    setPhase('idle');
    setNotice(null);
  };

  const handlePeriodChange = (next: HomePeriodKey) => {
    setPeriodKey(next);
    if (result || phase !== 'idle') {
      setResult(null);
      setPhase('idle');
      setApiError(null);
      setNotice('表示期間を変更しました。「接続確認・データ表示」で再取得してください。');
    }
  };

  const handleExportCsv = () => {
    if (!result || !selectedDevice || result.points.length === 0) return;
    const fromLabel = formatJst(result.from).slice(0, 10).replace(/\//g, '');
    const toLabel = formatJst(result.to).slice(0, 10).replace(/\//g, '');
    const csv = buildDeviceCsv(
      {
        serialNumber: selectedDevice.serialNumber,
        deviceName: selectedDevice.deviceName,
        model: selectedDevice.model,
        channels,
      },
      result.points,
    );
    downloadCsv(`ondotori_${selectedDevice.serialNumber}_${fromLabel}-${toLabel}.csv`, csv);
  };

  const shownVerdict = result?.verdict ?? (selectedDevice ? verdictNow : null);
  const statusTone = shownVerdict ? HEALTH_TONE[shownVerdict.health] : 'border-line bg-paper text-ink-mute';

  return (
    <div className="space-y-5">
      <section>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">ホーム</h1>
            <p className="mt-1 text-[12px] text-ink-mute">
              シリーズと機器を選び、「接続確認・データ表示」で API 接続と観測データの取得をまとめて実行します。
            </p>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">v1.1.3</span>
        </div>
      </section>

      {notice && <Notice tone="info" title={notice} />}

      {/* 01 シリーズ選択 / 02 デバイス選択・接続確認 */}
      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">01</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">シリーズとデバイスを選択</h2>
          </div>
          <p className="text-[11px] text-ink-mute">シリアル番号の入力は不要です。</p>
        </header>

        <div className="space-y-4 px-5 py-4">
          <DevicePicker
            devices={seriesDevices}
            counts={seriesCounts}
            series={series}
            deviceId={deviceId}
            search={search}
            statusMap={statusMap}
            disabled={phase === 'running'}
            onSeriesChange={handleSeriesChange}
            onSearchChange={setSearch}
            onDeviceChange={handleDeviceChange}
          />

          <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-[1fr_auto]">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">選択中のデバイス</p>
              {selectedDevice ? (
                <div className="mt-1">
                  <p className="text-[14px] font-bold text-ink">
                    {selectedDevice.deviceName}
                    <span className="ml-2 font-mono text-[11px] font-normal text-ink-mute">
                      {selectedDevice.model}／{selectedDevice.serialNumber}
                    </span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-mute">
                    {selectedDevice.location || '設置場所未設定'}
                    {selectedDevice.role === 'base' ? ' · 親機（計測値なし）' : selectedDevice.enabled ? '' : ' · 無効'}
                  </p>
                </div>
              ) : (
                <p className="mt-1 text-[13px] text-ink-soft">シリーズとデバイスを選択してください。</p>
              )}
            </div>

            <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-end">
              <div className="sm:w-[132px]">
                <label htmlFor="home-period" className="label">グラフの期間</label>
                <select
                  id="home-period"
                  className="input mt-0 h-10 px-2 text-[12.5px]"
                  value={periodKey}
                  onChange={(event) => handlePeriodChange(event.target.value as HomePeriodKey)}
                  disabled={phase === 'running'}
                >
                  {PERIODS.map((period) => (
                    <option key={period.key} value={period.key}>
                      {period.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className="btn-primary h-10 px-4 text-[13px]"
                disabled={!selectedDevice || phase === 'running' || selectedDevice?.role === 'base'}
                onClick={() => selectedDevice && void run(selectedDevice)}
              >
                {phase === 'running' ? '接続確認中…' : '接続確認・データ表示'}
              </button>
            </div>
          </div>

          {periodKey === 'custom' && (
            <div className="grid gap-3 rounded border border-line bg-paper/50 px-3 py-3 sm:grid-cols-2">
              <div>
                <label htmlFor="home-from" className="label">開始日時</label>
                <input
                  id="home-from"
                  type="datetime-local"
                  className="input px-2"
                  value={customFrom}
                  onChange={(event) => setCustomFrom(event.target.value)}
                  disabled={phase === 'running'}
                />
              </div>
              <div>
                <label htmlFor="home-to" className="label">終了日時</label>
                <input
                  id="home-to"
                  type="datetime-local"
                  className="input px-2"
                  value={customTo}
                  onChange={(event) => setCustomTo(event.target.value)}
                  disabled={phase === 'running'}
                />
              </div>
              <p className="text-[10.5px] text-ink-mute sm:col-span-2">
                任意期間は7日ごとに分割して取得します（最大 {64} 区間）。期間を変更したら再度「接続確認・データ表示」を押してください。
              </p>
            </div>
          )}

          {progress && (
            <p className="font-mono text-[11px] text-ink-mute">
              観測データを取得中… {progress.done} / {progress.total} 区間
            </p>
          )}
        </div>
      </section>

      {/* 04 接続状態 */}
      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">02</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">接続状態</h2>
          </div>
          {result && (
            <p className="text-[10.5px] text-ink-mute">
              この結果は {statusTimeLabel(result.fetchedAt)} 時点の取得内容です。
            </p>
          )}
        </header>

        <div className="space-y-3 px-5 py-4">
          {phase === 'idle' && (
            <p className="text-[12.5px] text-ink-soft">
              {selectedDevice
                ? 'まだ接続確認をしていません。「接続確認・データ表示」を押してください。'
                : 'シリーズとデバイスを選択してください。'}
            </p>
          )}

          {phase === 'running' && (
            <p className="font-mono text-[11.5px] text-ink-mute">APIに接続しています…</p>
          )}

          {phase === 'error' && (
            <div className="space-y-3">
              <div className="rounded border border-err/30 bg-err/[0.05] px-4 py-3">
                <p className="text-[13px] font-bold text-err">API接続に失敗しました。</p>
                {apiError && (
                  <>
                    <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">{apiError.message}</p>
                    <p className="mt-1.5 font-mono text-[10.5px] text-ink-mute">
                      エラー種別: {apiError.kind}
                      {apiError.httpStatus !== undefined ? ` · HTTP ${apiError.httpStatus}` : ''}
                      {apiError.apiCode !== undefined ? ` · APIコード ${apiError.apiCode}` : ''}
                    </p>
                    {apiError.hint && <p className="mt-1 text-[11px] text-ink-soft">{apiError.hint}</p>}
                  </>
                )}
              </div>
              {selectedDevice && (
                <p className="text-[11.5px] text-ink-soft">
                  対象: {selectedDevice.deviceName}（{selectedDevice.model}／{selectedDevice.serialNumber}）
                </p>
              )}
              <button type="button" className="btn-secondary h-9 px-3 text-[12.5px]" onClick={() => selectedDevice && void run(selectedDevice)}>
                再試行
              </button>
              <p className="text-[10.5px] text-ink-mute">
                過去の取得結果は表示していません（現在の状態と混同しないため）。詳しい診断は「接続テスト」タブで確認できます。
              </p>
            </div>
          )}

          {phase === 'done' && result && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-ok/30 bg-ok/[0.07] px-2.5 py-[3px] text-[11px] font-semibold text-ok">
                  API接続成功
                </span>
                {shownVerdict && (
                  <span className={`rounded-full border px-2.5 py-[3px] text-[11px] font-semibold ${statusTone}`}>
                    機器の通信状態: {HEALTH_LABEL[shownVerdict.health]}
                  </span>
                )}
                {result.truncatedChunks > 0 && (
                  <span className="rounded-full border border-warn/30 bg-warn/[0.07] px-2.5 py-[3px] text-[10.5px] text-warn">
                    API件数上限により一部の区間が途中終了
                  </span>
                )}
              </div>

              {result.unsupported && (
                <div className="rounded border border-warn/30 bg-warn/[0.06] px-4 py-3">
                  <p className="text-[12.5px] font-bold text-warn">この機種の観測データ取得機能は現在未対応です。</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">
                    機器情報（現在値・最終更新）は取得できています。履歴データ（/devices/data）の対象機種ではないため、
                    グラフと月次CSVは作成できません。詳細は「接続テスト」タブで確認できます。
                  </p>
                </div>
              )}

              {result.emptyReason && (
                <div className="rounded border border-line bg-paper/60 px-4 py-3">
                  <p className="text-[12.5px] font-semibold text-ink">
                    {result.emptyReason}
                  </p>
                  <p className="mt-1 text-[11px] text-ink-mute">
                    期間を変更するか（現在: {periodLabel(periodKey)}）、時間をおいて再取得してください。
                  </p>
                </div>
              )}

              {shownVerdict?.health === 'stopped' && (
                <div className="rounded border border-err/30 bg-err/[0.05] px-4 py-3">
                  <p className="text-[12.5px] font-bold text-err">機器のデータ更新が停止している可能性があります。</p>
                  <p className="mt-1 text-[11.5px] text-ink-soft">
                    最終更新: <span className="num">{statusTimeLabel(result.item?.currentAt ?? result.item?.recordAt)}</span>
                    {result.item?.battery ? ` · 電池 ${result.item.battery}` : ''}
                  </p>
                </div>
              )}

              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                <Metric label="API接続" value="成功" sub={`HTTP 応答あり / ${statusTimeLabel(result.fetchedAt)}`} tone="ok" />
                <Metric
                  label="機器の通信状態"
                  value={shownVerdict ? HEALTH_LABEL[shownVerdict.health] : '—'}
                  sub={shownVerdict?.reason}
                  tone={shownVerdict?.health === 'normal' ? 'ok' : shownVerdict?.health === 'unknown' ? undefined : 'warn'}
                />
                <Metric
                  label="最終更新"
                  value={statusTimeLabel(result.item?.currentAt ?? result.item?.recordAt)}
                  sub={
                    result.item?.recordAt
                      ? `記録データ最終 ${statusTimeLabel(result.item.recordAt)}`
                      : '現在値の最終測定時刻'
                  }
                />
                <Metric
                  label="データ取得結果"
                  value={result.recordSupported ? `${result.points.length.toLocaleString('ja-JP')} 件` : '対象外'}
                  sub={
                    result.recordSupported
                      ? `${periodLabel(periodKey)} / ${result.chunks} 区間${result.merge ? ` / 重複除去 ${result.merge.duplicates} 件` : ''}`
                      : '履歴データの取得対象ではありません'
                  }
                  tone={result.recordSupported && result.points.length > 0 ? 'ok' : undefined}
                />
              </div>

              {apiError && (
                <p className="text-[11.5px] text-err">エラー内容: {apiError.message}</p>
              )}

              {result.merge && !result.merge.intervalKnown && result.points.length > 0 && (
                <p className="text-[10.5px] text-ink-mute">
                  記録間隔が未設定のため、欠測件数は算定していません（「機器管理」で記録間隔を設定すると算定できます）。
                </p>
              )}
              {result.merge?.intervalKnown && result.merge.missing > 0 && (
                <p className="text-[10.5px] text-warn">
                  欠測と推定される時点が {result.merge.missing.toLocaleString('ja-JP')} 件あります（{result.merge.gaps.length} 区間）。
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                <button
                  type="button"
                  className="btn-secondary h-9 px-3 text-[12px]"
                  disabled={!selectedDevice || selectedDevice.role === 'base'}
                  onClick={() => selectedDevice && onOpenCsv(selectedDevice.serialNumber)}
                >
                  この機器の月次CSVを取得
                </button>
                <button
                  type="button"
                  className="btn-ghost h-9 px-3 text-[12px]"
                  disabled={result.points.length === 0}
                  onClick={handleExportCsv}
                >
                  表示中のデータをCSV
                </button>
                <button
                  type="button"
                  className="btn-ghost h-9 px-3 text-[12px]"
                  onClick={() => selectedDevice && void run(selectedDevice)}
                >
                  再取得
                </button>
                <button type="button" className="btn-ghost h-9 px-3 text-[12px]" onClick={() => onNavigate('test')}>
                  詳細診断（接続テスト）
                </button>
                <button type="button" className="btn-ghost h-9 px-3 text-[12px]" onClick={() => onNavigate('diagnosis')}>
                  全機器の診断へ
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 05 最新観測データ */}
      {result && result.item && result.item.lastValues.length > 0 && (
        <section className="card">
          <header className="flex items-baseline gap-2 border-b border-line px-5 py-3.5">
            <span className="font-mono text-[10px] font-bold text-accent">03</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">最新観測データ</h2>
          </header>
          <div className="px-5 py-4">
            <LatestValues
              channels={channels}
              values={result.item.lastValues}
              observedAt={statusTimeLabel(result.item.recordAt ?? result.item.currentAt)}
              sourceLabel={result.item.recordAt ? '記録データ最終値' : '現在値'}
              battery={result.item.battery}
            />
          </div>
        </section>
      )}

      {/* 06 グラフ */}
      {result && result.recordSupported && result.points.length > 0 && (
        <section className="card">
          <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">04</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">観測データグラフ</h2>
            </div>
            <p className="text-[10.5px] text-ink-mute">
              {periodLabel(periodKey)}: <span className="num">{statusTimeLabel(result.from)}</span> 〜{' '}
              <span className="num">{statusTimeLabel(result.to)}</span>
            </p>
          </header>
          <div className="px-5 py-4">
            <TimeSeriesChart points={result.points} channels={channels} />
            <p className="mt-2 text-[10.5px] text-ink-mute">
              グラフは描画用に間引いています（元データ {result.points.length.toLocaleString('ja-JP')} 件）。CSVは間引きません。
            </p>
          </div>
        </section>
      )}

      {/* 07 一覧 */}
      {result && result.recordSupported && result.points.length > 0 && (
        <section className="card">
          <header className="flex items-baseline gap-2 border-b border-line px-5 py-3.5">
            <span className="font-mono text-[10px] font-bold text-accent">05</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">観測データ一覧</h2>
          </header>
          <div className="px-5 py-4">
            <ObservationDataTable points={result.points} channels={channels} />
          </div>
        </section>
      )}

      {/* 既存: 自動アーカイブ（Supabase）の状況 */}
      <details
        className="card px-5 py-3.5"
        open={archiveOpen}
        onToggle={(event) => setArchiveOpen((event.currentTarget as HTMLDetailsElement).open)}
      >
        <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">
          自動アーカイブ（Supabase）の状況
          <span className="ml-2 text-[10.5px] font-normal text-ink-mute">
            {supabaseReady ? '前月分の保存件数とCSV' : 'Supabase 未設定のため利用できません'}
          </span>
        </summary>
        <div className="mt-3 space-y-3">
          {!supabaseReady && (
            <p className="text-[11.5px] text-ink-soft">
              このアプリは Supabase なしで利用できます。自動アーカイブを使う場合のみ環境変数を設定してください。
              通常の観測データ確認と月次CSV出力は上の操作だけで完結します。
            </p>
          )}
          {supabaseReady && archiveError && <p className="text-[11.5px] text-err">{archiveError}</p>}
          {supabaseReady && archive && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[11.5px] text-ink-soft">
                  最終実行: {lastJob ? formatIsoJst(lastJob.finishedAt ?? lastJob.startedAt) : '—'}
                  {lastJob ? ` / ${lastJob.year}年${lastJob.month}月分 ${STATUS_LABEL[lastJob.status] ?? lastJob.status}` : ''}
                </p>
                <button type="button" className="btn-ghost h-7 px-2 text-[11px]" onClick={() => onNavigate('archive')}>
                  月次アーカイブを開く
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left">
                  <thead>
                    <tr className="border-b border-line">
                      <th className="px-2 py-1.5 text-[10.5px] text-ink-mute">機器</th>
                      <th className="px-2 py-1.5 text-[10.5px] text-ink-mute">シリアル</th>
                      <th className="px-2 py-1.5 text-right text-[10.5px] text-ink-mute">保存件数</th>
                      <th className="px-2 py-1.5 text-right text-[10.5px] text-ink-mute">CSV</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(archive.summary.perDevice ?? []).map((device) => (
                      <tr key={device.deviceId} className="border-b border-line/50 last:border-0">
                        <td className="px-2 py-1.5 text-[11.5px] text-ink">{device.deviceName}</td>
                        <td className="num px-2 py-1.5 text-[11px] text-ink-soft">{device.serialNumber}</td>
                        <td className="num px-2 py-1.5 text-right text-[11.5px]">{device.count.toLocaleString('ja-JP')}</td>
                        <td className="px-2 py-1.5 text-right">
                          <button
                            type="button"
                            className="btn-ghost h-6 px-1.5 text-[10.5px]"
                            disabled={csvBusy !== null || device.count === 0}
                            onClick={async () => {
                              setCsvBusy(device.deviceId);
                              try {
                                await downloadMonthlyCsv(year, month, device.deviceId, device.serialNumber);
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
                    {(archive.summary.perDevice ?? []).length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-2 py-4 text-center text-[11.5px] text-ink-mute">
                          {year}年{month}月分の保存データはありません。
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </details>
    </div>
  );
}

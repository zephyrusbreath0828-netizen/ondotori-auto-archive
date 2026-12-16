import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ApiErrorPayload, DeviceStatusItem, MonthlyDevice } from '../types';
import { api, ApiClientError } from '../lib/api';
import { HEALTH_LABEL, HEALTH_TONE, judgeHealth, statusTimeLabel } from '../lib/deviceStatus';
import { loadDevices, loadStatusCache, saveStatusCache } from '../lib/deviceStore';
import { diagnosable } from '../lib/diagnosis';
import { cancelDiagnosis, getRunState, startDiagnosis, subscribeRun } from '../lib/diagnosisRunner';
import {
  clearDiagnosisRecords,
  getDiagnosisRecords,
  latestDiagnosisAt,
  subscribeDiagnosis,
} from '../lib/diagnosisStore';
import {
  DATA_FILTERS,
  DEFAULT_FILTERS,
  HEALTH_FILTERS,
  countByData,
  countByHealth,
  isWorkTarget,
  selectDevices,
  type DataFilter,
  type HealthFilter,
  type HomeFilterState,
} from '../lib/deviceFilter';
import { clearFilters, loadFilters, saveFilters } from '../lib/filterStore';
import { periodLabel, periodRange, type HomePeriodKey } from '../lib/homeStore';
import { fetchPeriodPoints } from '../lib/periodFetch';
import { buildDeviceCsv, formatJst, type MergeOutcome, type MonthlyPoint } from '../lib/monthlyChunks';
import { downloadCsv } from '../lib/csv';
import { localInputToUnix, toLocalInputValue } from '../lib/format';
import { SERIES } from '../lib/models';
import { effectiveSeries } from '../lib/seriesResolve';
import type { TabKey } from '../components/Tabs';
import { HomeDeviceTable } from '../components/HomeDeviceTable';
import { LatestValues } from '../components/LatestValues';
import { ObservationDataTable } from '../components/ObservationDataTable';
import { TimeSeriesChart } from '../components/TimeSeriesChart';
import { Notice } from '../components/Notice';

/**
 * v1.1.4 ホーム画面（操作の中心）
 *
 * ① デバイス検索・フィルター（シリーズ／データ取得可否／通信状態／検索。APIは呼ばない）
 * ② デバイス一覧（選択・通信状態・取得可否・最終診断日時・個別診断）
 * ③ 操作パネル（選択した機器に対する 月次CSV／観測データ／月次取得／月次アーカイブ）
 * ④ 観測データ表示（接続確認・最新値・グラフ・一覧。既存の処理をそのまま使う）
 *
 * 診断は起動時に実行しない。一斉診断・表示中・選択中・個別のボタンを押したときだけ動く。
 * 接続テストの機能は診断（API接続・通信状態・取得可否）と観測データ取得に統合し、
 * ヘッダーからは外した（画面自体は「接続テスト（詳細診断）」として残している）。
 */

type Phase = 'idle' | 'running' | 'done' | 'error';

interface HomeResult {
  device: MonthlyDevice;
  item: DeviceStatusItem | null;
  verdict: ReturnType<typeof judgeHealth> | null;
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

function Chip({ label, value, tone }: { label: string; value: string; tone: 'ok' | 'err' | 'mute' }) {
  const style =
    tone === 'ok'
      ? 'border-ok/30 bg-ok/[0.07] text-ok'
      : tone === 'err'
        ? 'border-err/25 bg-err/[0.06] text-err'
        : 'border-line bg-white text-ink-mute';
  return (
    <span className={`inline-flex items-baseline gap-1.5 rounded border px-2 py-[3px] text-[10.5px] font-semibold ${style}`}>
      {label}
      <span className="num">{value}</span>
    </span>
  );
}

function formatElapsed(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}分${String(rest).padStart(2, '0')}秒`;
}

export function HomeView({
  onNavigate,
  onOpenCsv,
}: {
  onNavigate: (tab: TabKey) => void;
  onOpenCsv: (serials: string[]) => void;
}) {
  const [devices, setDevices] = useState<MonthlyDevice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filters, setFilters] = useState<HomeFilterState>(DEFAULT_FILTERS);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);

  const [periodKey, setPeriodKey] = useState<HomePeriodKey>('24h');
  const [customFrom, setCustomFrom] = useState(() => toLocalInputValue(new Date(Date.now() - 24 * 3600 * 1000)));
  const [customTo, setCustomTo] = useState(() => toLocalInputValue(new Date()));

  const [phase, setPhase] = useState<Phase>('idle');
  const [result, setResult] = useState<HomeResult | null>(null);
  const [apiError, setApiError] = useState<ApiErrorPayload | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [diagNotice, setDiagNotice] = useState<string | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, DeviceStatusItem>>({});
  const [now, setNow] = useState(() => Date.now());

  const records = useSyncExternalStore(subscribeDiagnosis, getDiagnosisRecords);
  const run = useSyncExternalStore(subscribeRun, getRunState);

  /* 起動時: 機器リスト・前回の絞り込み条件・保存済みの状態だけを読み込む（APIは呼ばない） */
  useEffect(() => {
    setDevices(loadDevices());
    setFilters(loadFilters());
    setStatusMap(loadStatusCache().items);
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    saveFilters(filters);
  }, [loaded, filters]);

  useEffect(() => {
    if (!run.running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [run.running]);

  const seriesCounts = useMemo(() => {
    const counts: Record<string, number> = { all: devices.length };
    for (const device of devices) {
      const key = effectiveSeries(device, devices);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [devices]);

  const dataCounts = useMemo(() => countByData(devices, records), [devices, records]);
  const healthCounts = useMemo(() => countByHealth(devices, records), [devices, records]);

  const visible = useMemo(() => selectDevices(devices, records, filters), [devices, records, filters]);

  const selectedDevices = useMemo(
    () => devices.filter((device) => selectedIds.includes(device.id)),
    [devices, selectedIds],
  );
  const workSelected = useMemo(() => selectedDevices.filter(isWorkTarget), [selectedDevices]);
  const displayDevice = useMemo(
    () => workSelected.find((device) => device.id === activeDeviceId) ?? workSelected[0] ?? null,
    [workSelected, activeDeviceId],
  );

  /* 対象が変わったら、前の機器の取得結果は表示しない（現在の状態と混同しないため） */
  const displayId = displayDevice?.id ?? null;
  useEffect(() => {
    setResult(null);
    setApiError(null);
    setPhase('idle');
    setProgress(null);
  }, [displayId]);

  const channels = useMemo(
    () => (displayDevice?.channels ?? []).map((channel) => ({ label: channel.label, unit: channel.unit })),
    [displayDevice],
  );

  const targetsAll = useMemo(() => diagnosable(devices), [devices]);
  const targetsVisible = useMemo(() => diagnosable(visible), [visible]);
  const targetsSelected = useMemo(() => diagnosable(selectedDevices), [selectedDevices]);
  const lastDiagAt = latestDiagnosisAt(records);
  const diagnosedCount = useMemo(
    () => devices.filter((device) => Boolean(records[device.serialNumber])).length,
    [devices, records],
  );

  const percent = run.total > 0 ? Math.round((run.done / run.total) * 100) : 0;
  const elapsed = run.startedAt ? Math.max(0, Math.floor(((run.finishedAt ?? now) - run.startedAt) / 1000)) : 0;
  const remaining = run.waitingUntil ? Math.max(0, Math.ceil((run.waitingUntil - now) / 1000)) : 0;

  /* ===== 絞り込み・選択 ===== */

  const patchFilters = (patch: Partial<HomeFilterState>) => setFilters((current) => ({ ...current, ...patch }));

  const resetFilters = () => {
    clearFilters();
    setFilters(DEFAULT_FILTERS);
  };

  const toggleDevice = (device: MonthlyDevice) => {
    if (!device.enabled) return;
    setSelectedIds((current) =>
      current.includes(device.id) ? current.filter((id) => id !== device.id) : [...current, device.id],
    );
  };

  const toggleAllVisible = () => {
    const selectable = visible.filter((device) => device.enabled);
    setSelectedIds((current) => {
      const allSelected = selectable.length > 0 && selectable.every((device) => current.includes(device.id));
      if (allSelected) return current.filter((id) => !selectable.some((device) => device.id === id));
      return [...new Set([...current, ...selectable.map((device) => device.id)])];
    });
  };

  /* ===== 診断 ===== */

  const beginDiagnosis = (targets: MonthlyDevice[], scope: 'all' | 'filtered' | 'selected', label: string) => {
    setDiagNotice(null);
    if (targets.length === 0) {
      setDiagNotice(`${label}の診断対象がありません（無効な機器は対象外です）。`);
      return;
    }
    if (!startDiagnosis(targets, scope)) {
      setDiagNotice('診断はすでに実行中です。完了または中止してから実行してください。');
    }
  };

  const handleDiagnoseOne = (device: MonthlyDevice) => {
    setDiagNotice(null);
    if (!startDiagnosis([device], 'single')) {
      setDiagNotice('診断はすでに実行中です。完了または中止してから実行してください。');
    }
  };

  const handleClearRecords = () => {
    if (!window.confirm('保存済みの診断結果をすべて消去します。よろしいですか？')) return;
    clearDiagnosisRecords();
    setDiagNotice('保存済みの診断結果を消去しました。');
  };

  /* ===== 観測データの取得（既存の処理をそのまま使う） ===== */

  const runFetch = async (device: MonthlyDevice) => {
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
      setApiError(toErrorPayload(caught));
      setResult(null);
      setPhase('error');
    } finally {
      setProgress(null);
    }
  };

  const handlePeriodChange = (next: HomePeriodKey) => {
    setPeriodKey(next);
    if (result || phase !== 'idle') {
      setResult(null);
      setPhase('idle');
      setApiError(null);
      setNotice('表示期間を変更しました。「観測データを取得」で再取得してください。');
    }
  };

  const handleExportCsv = () => {
    if (!result || !displayDevice || result.points.length === 0) return;
    const fromLabel = formatJst(result.from).slice(0, 10).replace(/\//g, '');
    const toLabel = formatJst(result.to).slice(0, 10).replace(/\//g, '');
    const csv = buildDeviceCsv(
      {
        serialNumber: displayDevice.serialNumber,
        deviceName: displayDevice.deviceName,
        model: displayDevice.model,
        channels,
      },
      result.points,
    );
    downloadCsv(`ondotori_${displayDevice.serialNumber}_${fromLabel}-${toLabel}.csv`, csv);
  };

  const shownVerdict = result?.verdict ?? (displayDevice ? judgeHealth(displayDevice, statusMap[displayDevice.serialNumber] ?? null, Math.floor(Date.now() / 1000)) : null);
  const statusTone = shownVerdict ? HEALTH_TONE[shownVerdict.health] : 'border-line bg-paper text-ink-mute';
  const csvSerials = workSelected.map((device) => device.serialNumber);

  return (
    <div className="space-y-5">
      <section>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">ホーム</h1>
            <p className="mt-1 max-w-[760px] text-[12px] leading-relaxed text-ink-mute">
              診断結果で機器を絞り込み、選択した機器の観測データ取得・月次CSV出力・月次アーカイブをまとめて実行します。
              起動時の自動診断は行いません。絞り込みは保存済みの結果だけを使い、APIは呼びません。
            </p>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">v1.1.4</span>
        </div>
      </section>

      {notice && <Notice tone="info" title={notice} />}

      {/* 01 デバイス検索・フィルター */}
      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">01</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">デバイス検索・フィルター</h2>
          </div>
          <p className="text-[10.5px] text-ink-mute">
            表示中 <span className="num">{visible.length}</span>台 / 登録 <span className="num">{devices.length}</span>台
          </p>
        </header>

        <div className="space-y-3 px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="home-series" className="label">シリーズ</label>
              <select
                id="home-series"
                className="input mt-0 h-10 px-2 text-[12.5px]"
                value={filters.series}
                onChange={(event) => patchFilters({ series: event.target.value as HomeFilterState['series'] })}
              >
                <option value="all">すべて（{seriesCounts.all ?? 0}台）</option>
                {SERIES.map((item) => (
                  <option key={item.id} value={item.id} disabled={(seriesCounts[item.id] ?? 0) === 0}>
                    {item.label}（{seriesCounts[item.id] ?? 0}台）
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="home-data" className="label">データ取得可否</label>
              <select
                id="home-data"
                className="input mt-0 h-10 px-2 text-[12.5px]"
                value={filters.data}
                onChange={(event) => patchFilters({ data: event.target.value as DataFilter })}
              >
                {DATA_FILTERS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}（{dataCounts[option.key]}台）
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="home-health" className="label">通信状態</label>
              <select
                id="home-health"
                className="input mt-0 h-10 px-2 text-[12.5px]"
                value={filters.health}
                onChange={(event) => patchFilters({ health: event.target.value as HealthFilter })}
              >
                {HEALTH_FILTERS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}（{healthCounts[option.key]}台）
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="home-search" className="label">検索（機器名・型番・シリアル）</label>
              <input
                id="home-search"
                type="search"
                className="input mt-0 h-10 px-2 text-[12.5px]"
                value={filters.search}
                placeholder="例: 給液タンク / TR-71wb / 5234177C"
                onChange={(event) => patchFilters({ search: event.target.value })}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <button type="button" className="btn-ghost h-8 px-2.5 text-[11.5px]" onClick={resetFilters}>
              条件をリセット
            </button>
            <p className="text-[10.5px] leading-relaxed text-ink-mute">
              4つの条件は組み合わせて使えます。フィルターを変更してもAPIへは送信しません（保存済みの診断結果で絞り込むだけです）。
              未診断の機器も一覧から消えません。
            </p>
          </div>
        </div>
      </section>

      {/* 02 デバイス一覧 */}
      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">02</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">デバイス一覧</h2>
            <span className="rounded-full border border-line bg-paper px-2 py-[2px] text-[10px] font-semibold text-ink-mute">
              選択中 {selectedDevices.length}台
            </span>
          </div>
          <p className="text-[10.5px] text-ink-mute">
            診断済み {diagnosedCount}台 / 最終診断 {lastDiagAt ? statusTimeLabel(lastDiagAt) : '—'}
          </p>
        </header>

        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-primary h-9 px-3.5 text-[12.5px]"
              disabled={run.running || targetsAll.length === 0}
              onClick={() => beginDiagnosis(targetsAll, 'all', '全機器')}
            >
              全機器を一斉診断
            </button>
            <button
              type="button"
              className="btn-secondary h-9 px-3 text-[12.5px]"
              disabled={run.running || targetsVisible.length === 0}
              onClick={() => beginDiagnosis(targetsVisible, 'filtered', '表示中の機器')}
            >
              表示中の機器を診断
            </button>
            <button
              type="button"
              className="btn-secondary h-9 px-3 text-[12.5px]"
              disabled={run.running || targetsSelected.length === 0}
              onClick={() => beginDiagnosis(targetsSelected, 'selected', '選択した機器')}
            >
              選択した機器を診断
            </button>
            <button
              type="button"
              className="btn-ghost h-9 px-3 text-[12px]"
              disabled={!run.running}
              onClick={() => cancelDiagnosis()}
            >
              中止
            </button>
            <span className="ml-auto flex gap-2">
              <button type="button" className="btn-ghost h-8 px-2.5 text-[11.5px]" disabled={run.running} onClick={toggleAllVisible}>
                表示中を全選択
              </button>
              <button
                type="button"
                className="btn-ghost h-8 px-2.5 text-[11.5px]"
                disabled={selectedIds.length === 0}
                onClick={() => setSelectedIds([])}
              >
                選択解除
              </button>
            </span>
          </div>

          {(run.running || run.finishedAt !== null) && (
            <div
              className={`rounded border px-4 py-3 ${
                run.running
                  ? 'border-accent/25 bg-accent-soft/50'
                  : run.canceled
                    ? 'border-warn/30 bg-warn/[0.05]'
                    : 'border-line bg-paper/50'
              }`}
              aria-live="polite"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-[13px] font-bold text-ink">
                  {run.running ? '診断中' : run.canceled ? '診断を中止しました' : '診断完了'}
                  <span className="num ml-2 text-[15px] text-accent">
                    {run.done}／{run.total}台
                  </span>
                </p>
                <p className="font-mono text-[10.5px] text-ink-mute">経過 {formatElapsed(elapsed)}</p>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded bg-line">
                <div className="h-full bg-accent transition-all" style={{ width: `${percent}%` }} />
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Chip label="成功" value={`${run.ok}台`} tone="ok" />
                <Chip label="失敗" value={`${run.fail}台`} tone="err" />
                <Chip label="未診断" value={`${Math.max(0, run.total - run.done)}台`} tone="mute" />
              </div>
              {run.activeSerials.length > 0 && (
                <p className="mt-2 text-[11px] text-ink-soft">送信中: {run.activeSerials.join(' / ')}</p>
              )}
              {run.waitingUntil !== null && (
                <p className="mt-1 font-mono text-[11px] text-warn">API利用制限に合わせて待機中… 残り約 {remaining} 秒</p>
              )}
              {run.message && <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{run.message}</p>}
            </div>
          )}

          {diagNotice && <Notice tone="info" title={diagNotice} />}

          {visible.length === 0 ? (
            <p className="rounded border border-line bg-paper/50 px-4 py-6 text-center text-[12px] text-ink-mute">
              条件に一致する機器がありません。シリーズ・データ取得可否・通信状態・検索語を変更してください。
            </p>
          ) : (
            <HomeDeviceTable
              devices={visible}
              all={devices}
              records={records}
              selectedIds={selectedIds}
              running={run.running}
              activeSerials={run.activeSerials}
              onToggle={toggleDevice}
              onToggleAll={toggleAllVisible}
              onDiagnose={handleDiagnoseOne}
            />
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <button
              type="button"
              className="btn-ghost h-8 px-2 text-[11px]"
              disabled={run.running || Object.keys(records).length === 0}
              onClick={handleClearRecords}
            >
              保存済みの診断結果を消去
            </button>
            <p className="text-[10px] leading-relaxed text-ink-mute">
              一覧の状態はこのブラウザに保存された「前回診断結果」です（最終診断日時を併記）。現在の通信状態ではありません。
              保存するのはシリアル番号・最終診断日時・診断結果だけで、APIキー・パスワード・セッション情報は保存しません。
            </p>
          </div>
        </div>
      </section>

      {/* 03 操作パネル */}
      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">03</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">操作パネル</h2>
          </div>
          <p className="text-[10.5px] text-ink-mute">
            選択中 <span className="num">{selectedDevices.length}</span>台（データ取得対象 {workSelected.length}台）
          </p>
        </header>

        <div className="space-y-3 px-5 py-4">
          {selectedDevices.length === 0 ? (
            <p className="text-[12.5px] text-ink-soft">
              一覧のチェックボックスで機器を選ぶと、この操作パネルから月次CSV出力・観測データ取得・月次アーカイブを実行できます。
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-primary h-10 px-3.5 text-[12.5px]"
                  disabled={csvSerials.length === 0}
                  onClick={() => onOpenCsv(csvSerials)}
                >
                  選択した機器の月次CSVを出力（{csvSerials.length}台）
                </button>
                <button
                  type="button"
                  className="btn-secondary h-10 px-3 text-[12.5px]"
                  disabled={!displayDevice || phase === 'running'}
                  onClick={() => displayDevice && void runFetch(displayDevice)}
                >
                  選択した機器の観測データを表示
                </button>
                <button type="button" className="btn-secondary h-10 px-3 text-[12.5px]" onClick={() => onNavigate('monthly')}>
                  月次データ取得
                </button>
                <button type="button" className="btn-secondary h-10 px-3 text-[12.5px]" onClick={() => onNavigate('archive')}>
                  月次アーカイブ
                </button>
                <button type="button" className="btn-ghost h-10 px-3 text-[12px]" onClick={() => setSelectedIds([])}>
                  選択解除
                </button>
              </div>
              <p className="text-[10.5px] leading-relaxed text-ink-mute">
                親機（計測値なし）と無効な機器は月次CSV・観測データ取得の対象外です（診断は可能です）。
                月次CSV出力は物件の年月を選ぶ画面へ進みます。選択した機器はそのまま引き継がれます。
              </p>
            </>
          )}
        </div>
      </section>

      {/* 04 観測データ表示 */}
      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">04</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">観測データ表示（接続確認）</h2>
          </div>
          <p className="text-[10.5px] text-ink-mute">1台ずつ取得します（APIの利用制限に配慮）。</p>
        </header>

        <div className="space-y-4 px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-[1fr_160px_auto] sm:items-end">
            <div>
              <label htmlFor="home-device" className="label">表示する機器（選択中）</label>
              <select
                id="home-device"
                className="input mt-0 h-10 px-2 text-[12.5px]"
                value={displayDevice?.id ?? ''}
                onChange={(event) => setActiveDeviceId(event.target.value || null)}
                disabled={workSelected.length === 0 || phase === 'running'}
              >
                {workSelected.length === 0 && <option value="">選択中の機器がありません</option>}
                {workSelected.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.deviceName}（{device.model}／{device.serialNumber}）
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="home-period" className="label">表示期間</label>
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
              disabled={!displayDevice || phase === 'running'}
              onClick={() => displayDevice && void runFetch(displayDevice)}
            >
              {phase === 'running' ? '取得中…' : '観測データを取得'}
            </button>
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
                任意期間は7日ごとに分割して取得します。期間を変更したら再度「観測データを取得」を押してください。
              </p>
            </div>
          )}

          {progress && (
            <p className="font-mono text-[11px] text-ink-mute">
              観測データを取得中… {progress.done} / {progress.total} 区間
            </p>
          )}

          {phase === 'idle' && (
            <p className="text-[12px] leading-relaxed text-ink-soft">
              {displayDevice
                ? `${displayDevice.deviceName}（${displayDevice.model}／${displayDevice.serialNumber}）を表示します。「観測データを取得」を押してください。`
                : '一覧で機器を選択してください。選択した機器の中から表示する機器を選べます。'}
            </p>
          )}
          {phase === 'running' && <p className="font-mono text-[11.5px] text-ink-mute">APIに接続しています…</p>}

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
              {displayDevice && (
                <p className="text-[11.5px] text-ink-soft">
                  対象: {displayDevice.deviceName}（{displayDevice.model}／{displayDevice.serialNumber}）
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-secondary h-9 px-3 text-[12.5px]"
                  onClick={() => displayDevice && void runFetch(displayDevice)}
                >
                  再試行
                </button>
                {displayDevice && (
                  <button
                    type="button"
                    className="btn-ghost h-9 px-3 text-[12px]"
                    onClick={() => handleDiagnoseOne(displayDevice)}
                  >
                    この機器を診断
                  </button>
                )}
              </div>
              <p className="text-[10.5px] text-ink-mute">過去の取得結果は表示していません（現在の状態と混同しないため）。</p>
            </div>
          )}
        </div>
      </section>

      {/* 05 接続状態・最新値（取得後） */}
      {phase === 'done' && result && (
        <section className="card">
          <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">05</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">接続状態と取得結果</h2>
            </div>
            <p className="text-[10.5px] text-ink-mute">この結果は {statusTimeLabel(result.fetchedAt)} 時点の取得内容です。</p>
          </header>

          <div className="space-y-3 px-5 py-4">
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
                  グラフと月次CSVは作成できません。
                </p>
              </div>
            )}

            {result.emptyReason && (
              <div className="rounded border border-line bg-paper/60 px-4 py-3">
                <p className="text-[12.5px] font-semibold text-ink">{result.emptyReason}</p>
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
                sub={result.item?.recordAt ? `記録データ最終 ${statusTimeLabel(result.item.recordAt)}` : '現在値の最終測定時刻'}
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
                onClick={() => onOpenCsv(displayDevice ? [displayDevice.serialNumber] : [])}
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
                onClick={() => displayDevice && void runFetch(displayDevice)}
              >
                再取得
              </button>
              <button
                type="button"
                className="btn-ghost h-9 px-3 text-[12px]"
                disabled={!result.device.enabled || run.running}
                onClick={() => handleDiagnoseOne(result.device)}
              >
                この機器を診断
              </button>
              <button type="button" className="btn-ghost h-9 px-3 text-[12px]" onClick={() => onNavigate('test')}>
                接続テスト（詳細診断）
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 06 最新観測データ */}
      {result && result.item && result.item.lastValues.length > 0 && (
        <section className="card">
          <header className="flex items-baseline gap-2 border-b border-line px-5 py-3.5">
            <span className="font-mono text-[10px] font-bold text-accent">06</span>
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

      {/* 07 グラフ */}
      {result && result.recordSupported && result.points.length > 0 && (
        <section className="card">
          <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">07</span>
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

      {/* 08 一覧 */}
      {result && result.recordSupported && result.points.length > 0 && (
        <section className="card">
          <header className="flex items-baseline gap-2 border-b border-line px-5 py-3.5">
            <span className="font-mono text-[10px] font-bold text-accent">08</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">観測データ一覧</h2>
          </header>
          <div className="px-5 py-4">
            <ObservationDataTable points={result.points} channels={channels} />
          </div>
        </section>
      )}
    </div>
  );
}

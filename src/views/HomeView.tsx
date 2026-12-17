import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { ApiErrorPayload, DeviceStatusItem, MonthlyDevice } from '../types';
import { api, ApiClientError } from '../lib/api';
import { HEALTH_LABEL, HEALTH_TONE, judgeHealth, statusTimeLabel } from '../lib/deviceStatus';
import { loadDevices, loadStatusCache, saveStatusCache } from '../lib/deviceStore';
import { diagnosable } from '../lib/diagnosis';
import { cancelDiagnosis, getRunState, startDiagnosis, subscribeRun } from '../lib/diagnosisRunner';
import { clearDiagnosisRecords, getDiagnosisRecords, latestDiagnosisAt, subscribeDiagnosis } from '../lib/diagnosisStore';
import { DATA_FILTERS, DEFAULT_FILTERS, HEALTH_FILTERS, SELECTION_FILTERS, activeFilters, countByData, countByHealth, hiddenDevices, isWorkTarget, scopeDevices, selectDevices, type DataFilter, type FilterKey, type HealthFilter, type HomeFilterState, type SelectionFilter } from '../lib/deviceFilter';
import { clearFilters, loadFilters, saveFilters } from '../lib/homeStore';
import { periodLabel, periodRange, type HomePeriodKey } from '../lib/homeStore';
import { buildDeviceCsv, formatJst, type MergeOutcome, type MonthlyPoint } from '../lib/monthlyChunks';
import { downloadCsv } from '../lib/csv';
import { localInputToUnix, toLocalInputValue } from '../lib/format';
import { SERIES } from '../lib/models';
import { effectiveSeries } from '../lib/seriesResolve';
import type { TabKey } from '../components/Tabs';
import { HomeDeviceTable } from '../components/HomeDeviceTable';
import { MobileDeviceCard } from '../components/mobile/MobileDeviceCard';
import { MobileFilterSheet } from '../components/mobile/MobileFilterSheet';
import { TimeSeriesChart } from '../components/TimeSeriesChart';
import { Notice } from '../components/Notice';
import { fullTimeLabel } from '../components/TimeSeriesChart';
import { mergeMonthlyPoints, planChunks } from '../lib/monthlyChunks';

/**
 * v1.1.5 ホーム画面（操作の中心）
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
  onOpenMonthly,
  selectedIds,
  onSelectionChange,
}: {
  onNavigate: (tab: TabKey) => void;
  onOpenCsv: (serials: string[]) => void;
  onOpenMonthly: (serials: string[]) => void;
  /** 選択状態は画面を移動しても維持する（親で保持） */
  selectedIds: string[];
  onSelectionChange: Dispatch<SetStateAction<string[]>>;
}) {
  const [devices, setDevices] = useState<MonthlyDevice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filters, setFilters] = useState<HomeFilterState>(DEFAULT_FILTERS);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  /** モバイル版のフィルターパネル（Bottom Sheet）の開閉 */
  const [sheetOpen, setSheetOpen] = useState(false);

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

  /* 診断結果の鮮度（24時間以上前の結果に印を付ける）を1分ごとに更新する */
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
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

  /* データ取得可否・通信状態・選択状態の台数は、他の条件（通常表示・シリーズ・検索）を適用した集合で数える */
  const scope = useMemo(() => scopeDevices(devices, filters, selectedIds), [devices, filters, selectedIds]);
  const dataCounts = useMemo(() => countByData(scope, records), [scope, records]);
  const healthCounts = useMemo(() => countByHealth(scope, records), [scope, records]);
  const selectedInScope = useMemo(
    () => scope.filter((device) => selectedIds.includes(device.id)).length,
    [scope, selectedIds],
  );

  const visible = useMemo(
    () => selectDevices(devices, records, filters, selectedIds),
    [devices, records, filters, selectedIds],
  );
  const hidden = useMemo(() => hiddenDevices(devices), [devices]);
  const applied = useMemo(() => activeFilters(filters), [filters]);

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
  /* 一斉診断の完了表示用（履歴データ取得の対象外だった機器） */
  const unsupportedCount = useMemo(
    () => targetsAll.filter((device) => records[device.serialNumber]?.data === 'unsupported').length,
    [targetsAll, records],
  );

  const percent = run.total > 0 ? Math.round((run.done / run.total) * 100) : 0;
  const elapsed = run.startedAt ? Math.max(0, Math.floor(((run.finishedAt ?? now) - run.startedAt) / 1000)) : 0;
  const remaining = run.waitingUntil ? Math.max(0, Math.ceil((run.waitingUntil - now) / 1000)) : 0;

  /* ===== 絞り込み・選択 ===== */

  const patchFilters = (patch: Partial<HomeFilterState>) => setFilters((current) => ({ ...current, ...patch }));

  const resetFilters = () => {
    clearFilters();
    setFilters({ ...DEFAULT_FILTERS });
  };

  /** 「すべて表示」: 条件をすべて解除し、通常非表示の機器も含めて全件表示する */
  const showAllDevices = () => setFilters({ ...DEFAULT_FILTERS, showHidden: true });

  /** よく使う条件を1クリックで適用（他の条件は解除。非表示設定の扱いは維持する） */
  const applyQuick = (patch: Partial<HomeFilterState>) =>
    setFilters({ ...DEFAULT_FILTERS, showHidden: filters.showHidden, ...patch });

  /** 適用中チップから、その条件だけを解除する */
  const clearFilterKey = (key: FilterKey) => {
    if (key === 'series') patchFilters({ series: 'all' });
    else if (key === 'data') patchFilters({ data: 'all' });
    else if (key === 'health') patchFilters({ health: 'all' });
    else if (key === 'selection') patchFilters({ selection: 'all' });
    else if (key === 'search') patchFilters({ search: '' });
    else patchFilters({ showHidden: false });
  };

  const toggleDevice = (device: MonthlyDevice) => {
    if (!device.enabled) return;
    onSelectionChange((current) =>
      current.includes(device.id) ? current.filter((id) => id !== device.id) : [...current, device.id],
    );
  };

  const toggleAllVisible = () => {
    const selectable = visible.filter((device) => device.enabled);
    onSelectionChange((current) => {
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

  /** CSV出力の前に、対象機器の一覧を確認する（通信状態が異常でも出力は禁止しない） */
  const requestCsv = () => {
    if (csvSerials.length === 0) return;
    const lines = workSelected.map((device) => `・${device.deviceName}（${device.model}／${device.serialNumber}）`);
    const shown = lines.slice(0, 15).join('\n');
    const more = lines.length > 15 ? `\n…ほか ${lines.length - 15}台` : '';
    const excluded = selectedDevices.length - workSelected.length;
    const message =
      `選択した機器のうち ${workSelected.length} 台の月次CSVを出力します。よろしいですか？\n\n` +
      `${shown}${more}` +
      (excluded > 0 ? `\n\n（親機・無効の ${excluded} 台は対象外です）` : '') +
      '\n\n※ 通信状態が異常でも、過去データを取得できる場合があります（診断結果でCSV出力を制限していません）。';
    if (window.confirm(message)) onOpenCsv(csvSerials);
  };

  /** 月次データ取得へ、選択した機器を引き継ぐ */
  const requestMonthly = () => {
    if (csvSerials.length === 0) return;
    onOpenMonthly(csvSerials);
  };

  return (
    <div>
      {/* ===== モバイル版ホーム（767px以下）: カード型UI ===== */}
      <div className="space-y-3.5 pb-40 md:hidden">
        <div className="flex items-end justify-between gap-2 pt-0.5">
          <div className="min-w-0">
            <h1 className="text-[19px] font-bold leading-tight tracking-tightest text-ink">デバイス一覧</h1>
            <p className="mt-0.5 text-[11.5px] leading-snug text-ink-mute">
              登録 {devices.length}台・通常非表示 {hidden.length}台・診断済み {diagnosedCount}台
            </p>
          </div>
          <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">v1.2.0</span>
        </div>

        {notice && <Notice tone="info" title={notice} />}

        {/* 検索（ブラウザ内で絞り込む。入力のたびにAPIは呼ばない） */}
        <div>
          <label htmlFor="m-home-search" className="sr-only">
            機器名・型番・シリアル番号・グループ名で検索
          </label>
          <div className="relative">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute"
            >
              <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <circle cx="8.5" cy="8.5" r="5.5" />
                <path d="M13 13l3.5 3.5" />
              </svg>
            </span>
            <input
              id="m-home-search"
              type="search"
              inputMode="search"
              className="h-11 w-full rounded-lg border border-line bg-white pl-9 pr-3 text-[14px] text-ink placeholder:text-ink-mute/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15"
              placeholder="機器名・型番・シリアル番号"
              value={filters.search}
              onChange={(event) => patchFilters({ search: event.target.value })}
            />
          </div>
        </div>

        {/* 絞り込み（Bottom Sheet）・一斉診断 */}
        <div className="flex gap-2">
          <button
            type="button"
            className="relative inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-white text-[14px] font-semibold text-ink"
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
            onClick={() => setSheetOpen(true)}
          >
            <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M2.5 5h15" />
              <path d="M5 10h10" />
              <path d="M7.5 15h5" />
            </svg>
            絞り込み
            {applied.length > 0 && (
              <span className="absolute right-2 top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold leading-none text-white">
                {applied.length}
              </span>
            )}
          </button>
          <button
            type="button"
            className="btn-primary h-11 flex-1 text-[14px]"
            disabled={run.running || targetsAll.length === 0}
            onClick={() => beginDiagnosis(targetsAll, 'all', '全機器')}
          >
            {run.running ? '診断中…' : '一斉診断'}
          </button>
        </div>

        {/* 診断の進捗（起動時には実行しない。押したときだけ） */}
        {(run.running || run.finishedAt !== null) && (
          <div className="rounded-lg border border-line bg-white px-3 py-2.5" aria-live="polite">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-bold text-ink">
                {run.running ? '診断中' : run.canceled ? '診断を中止しました' : '診断完了'}
                <span className="num ml-1.5 text-[14px] text-accent">
                  {run.done}／{run.total}台
                </span>
              </p>
              {run.running && (
                <button
                  type="button"
                  className="h-9 shrink-0 rounded-lg border border-line px-3 text-[12px] font-semibold text-ink-soft"
                  onClick={() => cancelDiagnosis()}
                >
                  中止
                </button>
              )}
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded bg-line">
              <div className="h-full bg-accent transition-all" style={{ width: `${percent}%` }} />
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Chip label="成功" value={`${run.ok}台`} tone="ok" />
              <Chip label="失敗" value={`${run.fail}台`} tone="err" />
              <Chip label="未対応" value={`${unsupportedCount}台`} tone="mute" />
            </div>
            {run.waitingUntil !== null && (
              <p className="mt-1 text-[11px] text-warn">API利用制限に合わせて待機中… 残り約 {remaining} 秒</p>
            )}
          </div>
        )}

        {diagNotice && <Notice tone="info" title={diagNotice} />}

        {/* 表示・選択の状態 */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-white px-3 py-2">
          <p className="text-[12.5px] text-ink-soft">
            表示 <span className="num font-bold text-ink">{visible.length}</span>台／選択{' '}
            <span className="num font-bold text-ink">{selectedDevices.length}</span>台
          </p>
          <button
            type="button"
            className={`min-h-[36px] rounded-full border px-3 text-[12px] font-semibold ${
              filters.selection === 'selected'
                ? 'border-accent/40 bg-accent-soft text-accent-dark'
                : 'border-line bg-white text-ink-soft'
            }`}
            aria-pressed={filters.selection === 'selected'}
            onClick={() => patchFilters({ selection: filters.selection === 'selected' ? 'all' : 'selected' })}
          >
            選択済みのみ
          </button>
        </div>

        {applied.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-mute">適用中 {applied.length}件</span>
            {applied.map((chip) => (
              <button
                key={chip.key}
                type="button"
                className="inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-2.5 text-[11px] font-semibold text-accent-dark"
                title="この条件だけを解除"
                onClick={() => clearFilterKey(chip.key)}
              >
                {chip.label}
                <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}

        {/* デバイスカード一覧 */}
        {visible.length === 0 ? (
          <div className="rounded-xl border border-line bg-white px-4 py-8 text-center">
            <p className="text-[13.5px] font-semibold text-ink">条件に一致するデバイスがありません。</p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-ink-mute">
              条件を緩めるか、フィルターをリセットしてください（登録情報は削除していません）。
            </p>
            <button type="button" className="btn-secondary mt-3 h-11 px-4 text-[13.5px]" onClick={resetFilters}>
              フィルターをリセット
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            {visible.map((device) => (
              <MobileDeviceCard
                key={device.id}
                device={device}
                all={devices}
                record={records[device.serialNumber] ?? null}
                selected={selectedIds.includes(device.id)}
                running={run.running}
                active={run.activeSerials.includes(device.serialNumber)}
                now={Math.floor(now / 1000)}
                onToggle={toggleDevice}
                onDiagnose={handleDiagnoseOne}
              />
            ))}
            <p className="px-1 text-[10.5px] leading-relaxed text-ink-mute">
              表示している状態は、このブラウザに保存された前回の診断結果です（現在の通信状態ではありません）。
              診断は「一斉診断」または各カードの「診断」を押したときだけ実行します。
            </p>
          </div>
        )}

        <MobileSelectionBar
          selectedCount={selectedDevices.length}
          workCount={csvSerials.length}
          onOpenCsv={() => onOpenCsv(csvSerials)}
          onClear={() => onSelectionChange([])}
        />
      </div>

      <MobileFilterSheet
        open={sheetOpen}
        filters={filters}
        seriesCounts={seriesCounts}
        dataCounts={dataCounts}
        healthCounts={healthCounts}
        selectionCounts={{ all: scope.length, selected: selectedInScope, unselected: scope.length - selectedInScope }}
        hiddenCount={hidden.length}
        onApply={(next) => {
          setFilters(next);
          setSheetOpen(false);
        }}
        onClose={() => setSheetOpen(false)}
      />

      {/* ===== PC・タブレット版ホーム（768px以上・既存のレイアウトを維持） ===== */}
      <div className="hidden space-y-5 md:block">
      <section>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">ホーム</h1>
            <p className="mt-1 max-w-[760px] text-[12px] leading-relaxed text-ink-mute">
              診断結果で機器を絞り込み、選択した機器の観測データ取得・月次CSV出力・月次アーカイブをまとめて実行します。
              起動時の自動診断は行いません。絞り込みは保存済みの結果だけを使い、APIは呼びません。
            </p>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">v1.2.0</span>
        </div>
      </section>

      {/* 件数（登録・表示・選択・非表示） */}
      <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-4" aria-label="機器の件数">
        <Metric label="登録機器数" value={`${devices.length} 台`} sub="登録情報の合計（通常非表示も含む）" />
        <Metric
          label="表示機器数"
          value={`${visible.length} 台`}
          sub={applied.length > 0 ? `条件 ${applied.length} 件を適用中` : '条件なし（全件表示）'}
        />
        <Metric
          label="選択機器数"
          value={`${selectedDevices.length} 台`}
          sub={`うち取得対象 ${workSelected.length} 台`}
          tone={selectedDevices.length > 0 ? 'ok' : undefined}
        />
        <Metric
          label="非表示機器数"
          value={`${hidden.length} 台`}
          sub={filters.showHidden ? 'いまは表示しています（通常非表示）' : '通常非表示の設定'}
          tone={hidden.length > 0 ? 'warn' : undefined}
        />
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
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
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
              <label htmlFor="home-selection" className="label">選択状態</label>
              <select
                id="home-selection"
                className="input mt-0 h-10 px-2 text-[12.5px]"
                value={filters.selection}
                onChange={(event) => patchFilters({ selection: event.target.value as SelectionFilter })}
              >
                {SELECTION_FILTERS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}（
                    {option.key === 'selected'
                      ? selectedInScope
                      : option.key === 'unselected'
                        ? scope.length - selectedInScope
                        : scope.length}
                    台）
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

          <div className="space-y-2.5 border-t border-line pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-primary h-8 px-2.5 text-[11.5px]" onClick={showAllDevices}>
                すべて表示
              </button>
              <button type="button" className="btn-ghost h-8 px-2.5 text-[11.5px]" onClick={() => applyQuick({ data: 'ok' })}>
                取得可能な機器のみ表示
              </button>
              <button type="button" className="btn-ghost h-8 px-2.5 text-[11.5px]" onClick={() => applyQuick({ health: 'normal' })}>
                通信正常な機器のみ表示
              </button>
              <button type="button" className="btn-ghost h-8 px-2.5 text-[11.5px]" onClick={() => applyQuick({ selection: 'selected' })}>
                選択済みのみ表示
              </button>
              <button
                type="button"
                className={`h-8 rounded border px-2.5 text-[11.5px] font-semibold ${
                  filters.showHidden ? 'border-accent/30 bg-accent-soft text-accent-dark' : 'border-line bg-white text-ink-soft'
                }`}
                aria-pressed={filters.showHidden}
                title="通常非表示に設定した機器を一覧に含めます（登録情報は変更しません）"
                onClick={() => patchFilters({ showHidden: !filters.showHidden })}
              >
                非表示機器も表示{hidden.length > 0 ? `（${hidden.length}台）` : ''}
              </button>
              <button type="button" className="btn-secondary h-8 px-2.5 text-[11.5px]" onClick={resetFilters}>
                フィルターをリセット
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">
                {applied.length === 0 ? '条件なし（全件表示）' : `適用中 ${applied.length} 件`}
              </span>
              {applied.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-2 py-[2px] text-[10.5px] font-semibold text-accent-dark"
                  title="この条件だけを解除"
                  onClick={() => clearFilterKey(chip.key)}
                >
                  {chip.label}
                  <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>

            <p className="text-[10.5px] leading-relaxed text-ink-mute">
              5つの条件は組み合わせて使えます。フィルターを変更してもAPIへは送信しません（登録情報と保存済みの診断結果で絞り込むだけです）。
              未診断の機器は「未診断」として表示し、取得不可とは判定しません。フィルターで非表示になっても選択（チェック）は解除しません。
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
                onClick={() => onSelectionChange([])}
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
                <Chip label="未対応" value={`${unsupportedCount}台`} tone="mute" />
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
            <div className="rounded border border-line bg-paper/50 px-4 py-6 text-center">
              <p className="text-[12.5px] font-semibold text-ink">条件に一致するデバイスがありません。</p>
              <p className="mt-1 text-[11px] text-ink-mute">
                条件を緩めるか、フィルターをリセットしてください（登録情報は削除していません）。
              </p>
              <button type="button" className="btn-secondary mt-3 h-9 px-3 text-[12.5px]" onClick={resetFilters}>
                フィルターをリセット
              </button>
            </div>
          ) : (
            <HomeDeviceTable
              devices={visible}
              all={devices}
              records={records}
              selectedIds={selectedIds}
              running={run.running}
              activeSerials={run.activeSerials}
              now={Math.floor(now / 1000)}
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
              一覧の状態はこのブラウザに保存された「前回診断結果」です（最終診断日時を併記。24時間を過ぎた結果は「24時間以上前の結果」と表示）。
              現在の通信状態ではありません。「全機器を一斉診断」は通常非表示の機器も含めた有効な全機器が対象、「表示中の機器を診断」はフィルターに一致する機器だけが対象です。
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
              <details className="rounded border border-line bg-paper/40 px-3 py-2">
                <summary className="cursor-pointer text-[11.5px] font-semibold text-ink-soft">
                  選択した機器の一覧（{selectedDevices.length}台 / うちCSV・取得の対象 {workSelected.length}台）
                </summary>
                <ul className="mt-2 space-y-1">
                  {selectedDevices.map((device) => (
                    <li key={device.id} className="flex flex-wrap items-baseline gap-2 text-[11.5px] text-ink-soft">
                      <span className="font-semibold text-ink">{device.deviceName}</span>
                      <span className="font-mono text-[10.5px] text-ink-mute">
                        {device.model}／{device.serialNumber}
                      </span>
                      {!isWorkTarget(device) && (
                        <span className="rounded border border-line bg-white px-1 text-[9.5px] text-ink-mute">
                          {device.role === 'base' ? '親機（対象外）' : '無効（対象外）'}
                        </span>
                      )}
                      {records[device.serialNumber] && (
                        <span className="text-[10px] text-ink-mute">
                          診断 {statusTimeLabel(records[device.serialNumber].lastDiagnosedAt)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </details>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-primary h-10 px-3.5 text-[12.5px]"
                  disabled={csvSerials.length === 0}
                  onClick={requestCsv}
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
                <button
                  type="button"
                  className="btn-secondary h-10 px-3 text-[12.5px]"
                  disabled={csvSerials.length === 0}
                  onClick={requestMonthly}
                >
                  月次データ取得（選択 {csvSerials.length}台）
                </button>
                <button type="button" className="btn-secondary h-10 px-3 text-[12.5px]" onClick={() => onNavigate('archive')}>
                  月次アーカイブ
                </button>
                <button type="button" className="btn-ghost h-10 px-3 text-[12px]" onClick={() => onSelectionChange([])}>
                  選択解除
                </button>
              </div>
              <p className="text-[10.5px] leading-relaxed text-ink-mute">
                親機（計測値なし）と無効な機器は月次CSV・観測データ取得の対象外です（診断は可能です）。
                月次CSV出力は物件の年月を選ぶ画面へ進み、選択した機器はそのまま引き継がれます。
                通信状態が異常でも過去データを取得できる場合があるため、診断結果でCSV出力を禁止していません。
              </p>
            </>
          )}
        </div>
      </section>
      </div>

      {/* 04〜08 観測データ表示（PC・モバイル共通） */}
      <div className="mt-5 space-y-5">
      {/* v1.2.0: Box連携への入口（PC・モバイル共通） */}
      <section className="card">
        <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between md:px-5">
          <div>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">Box連携（バックアップ）</h2>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-mute">
              Boxへの接続、バックアップ先フォルダの選択、テストCSVの保存と検証を行います。日次バックアップの自動実行はまだ有効にしていません。
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary min-h-11 w-full shrink-0 px-3.5 text-[12.5px] sm:w-auto"
            onClick={() => onNavigate('box')}
          >
            Box連携を開く
          </button>
        </div>
      </section>
      {/* 04 観測データ表示（PC・モバイル共通） */}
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
    </div>
  );
}

// ---- LatestValues.tsx を統合（ファイル数削減・機能は同じ） ----
/**
 * v1.1.2 最新観測値の表示（機器の測定項目に追従）
 * 値が無い（未取得・欠測）場合は「—」を表示し、数値を捏造しない。
 */

export function LatestValues({
  channels,
  values,
  observedAt,
  sourceLabel,
  battery,
  rssi,
}: {
  channels: Array<{ label: string; unit: string }>;
  values: Array<string | null>;
  observedAt: string;
  sourceLabel: string;
  battery?: string | null;
  rssi?: string | null;
}) {
  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {channels.map((channel, index) => {
          const value = values[index];
          return (
            <div key={`${channel.label}-${index}`} className="rounded-md border border-line bg-white px-4 py-3">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">
                CH{index + 1} {channel.label}
              </p>
              <p className="mt-1 flex items-baseline gap-1">
                <span className="num text-[26px] font-bold leading-none tracking-tightest text-ink">
                  {value === null || value === undefined || value === '' ? '—' : value}
                </span>
                <span className="text-[11px] text-ink-mute">{channel.unit}</span>
              </p>
            </div>
          );
        })}
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-ink-mute">
        <span>
          {sourceLabel}: <span className="num text-ink-soft">{observedAt}</span>
        </span>
        {battery && <span>電池 {battery}</span>}
        {rssi && <span>電波 {rssi}</span>}
      </p>
    </div>
  );
}

// ---- MobileSelectionBar.tsx を統合（ファイル数削減・機能は同じ） ----
/**
 * v1.1.5 モバイル版の選択デバイス操作バー（画面下部に固定）
 *
 * 1台以上選択されているときだけ表示する。セーフエリアを考慮し、
 * スマートフォンのシステム操作領域と重ならないようにする。
 * 月次CSVは「選択した機器だけ」を対象に、既存の取得設定画面へ引き継ぐ。
 */
export function MobileSelectionBar({
  selectedCount,
  workCount,
  onOpenCsv,
  onClear,
}: {
  selectedCount: number;
  /** 月次CSVの対象になる台数（親機・無効を除く） */
  workCount: number;
  onOpenCsv: () => void;
  onClear: () => void;
}) {
  if (selectedCount === 0) return null;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 px-3 pt-2 backdrop-blur md:hidden"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 8px)' }}
    >
      <div className="flex items-center gap-2.5">
        <div className="min-w-0">
          <p className="text-[13px] font-bold text-ink">
            <span className="num">{selectedCount}</span>台選択中
          </p>
          <p className="text-[10.5px] leading-tight text-ink-mute">
            {workCount > 0 ? `CSV対象 ${workCount}台` : 'CSV対象なし（親機・無効）'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClear}
          className="ml-auto flex h-11 shrink-0 items-center rounded-lg px-2.5 text-[12px] font-semibold text-ink-soft"
        >
          解除
        </button>
        <button
          type="button"
          className="btn-primary h-11 min-w-0 flex-1 text-[14px]"
          disabled={workCount === 0}
          onClick={onOpenCsv}
        >
          月次CSVを取得
        </button>
      </div>
    </div>
  );
}

// ---- ObservationDataTable.tsx を統合（ファイル数削減・機能は同じ） ----
/**
 * v1.1.2 取得データの一覧表示
 * グラフの下に、取得した時点を新しい順に表示する（表示上限あり・元データは保持）。
 */

export function ObservationDataTable({
  points,
  channels,
  limit = 300,
}: {
  points: MonthlyPoint[];
  channels: Array<{ label: string; unit: string }>;
  limit?: number;
}) {
  if (points.length === 0) {
    return <p className="py-8 text-center text-[12px] text-ink-mute">表示できる観測データがありません。</p>;
  }

  const rows = [...points].reverse().slice(0, limit);

  return (
    <div>
      <div className="max-h-[420px] overflow-y-auto rounded border border-line bg-white">
        <table className="w-full min-w-[520px] text-left">
          <thead className="sticky top-0 bg-paper">
            <tr className="border-b border-line">
              <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">観測日時</th>
              {channels.map((channel, index) => (
                <th
                  key={`th-${index}`}
                  className="px-3 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute"
                >
                  CH{index + 1} {channel.label}
                  {channel.unit ? ` (${channel.unit})` : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((point) => (
              <tr key={point.t} className="border-b border-line/50 last:border-0">
                <td className="num px-3 py-1.5 text-[11.5px] text-ink-soft">{fullTimeLabel(point.t)}</td>
                {channels.map((_channel, index) => {
                  const value = point.values[index];
                  return (
                    <td key={`td-${index}`} className="num px-3 py-1.5 text-right text-[11.5px] text-ink">
                      {value === null || value === undefined || value === '' ? '—' : value}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[10.5px] text-ink-mute">
        全 {points.length.toLocaleString('ja-JP')} 件のうち、最新 {rows.length.toLocaleString('ja-JP')} 件を表示しています。
        CSV出力は間引きせず全件を出力します。
      </p>
    </div>
  );
}

// ---- periodFetch.ts を統合（ファイル数削減・機能は同じ） ----
/**
 * v1.1.2 任意期間の観測データ取得（ホーム画面用）
 *
 * 既存の /api/monthly/chunk（T&D API の /devices/data をサーバー側で呼ぶ）を
 * そのまま使い、7日以下の区間に分割して取得する。新しいAPIは追加しない。
 *
 * - 分割・重複除去・欠測判定は月次CSVと同じ関数（planChunks / mergeMonthlyPoints）を使う
 * - 描画用の間引きは行わない（グラフ側で間引く）。CSV出力用の元データは全件保持する
 */


export interface PeriodFetchInput {
  serial: string;
  from: number;
  to: number;
  /** 記録間隔（秒）。null = 未設定（欠測を算定しない） */
  intervalSeconds: number | null;
  onProgress?: (done: number, total: number) => void;
}

export interface PeriodFetchResult {
  points: MonthlyPoint[];
  merge: MergeOutcome;
  chunks: number;
  /** API件数上限により途中終了した区間の数 */
  truncatedChunks: number;
  from: number;
  to: number;
}

export async function fetchPeriodPoints(input: PeriodFetchInput): Promise<PeriodFetchResult> {
  const plans = planChunks(input.from, input.to);
  const collected: MonthlyPoint[] = [];
  let truncatedChunks = 0;

  for (const plan of plans) {
    input.onProgress?.(plan.index, plans.length);
    const response = await api.monthlyChunk({ serial: input.serial, from: plan.from, to: plan.to });
    if (!response.complete) truncatedChunks += 1;
    for (const row of response.rows) collected.push({ t: row.t, values: row.values });
  }
  input.onProgress?.(plans.length, plans.length);

  const merge = mergeMonthlyPoints(collected, input.from, input.to, input.intervalSeconds);
  return {
    points: merge.points,
    merge,
    chunks: plans.length,
    truncatedChunks,
    from: input.from,
    to: input.to,
  };
}

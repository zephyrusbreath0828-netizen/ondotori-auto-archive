/**
 * v1.5.0: ホーム画面「月次バックアップ」
 *
 * ホームだけで月次バックアップを実行・確認できるように再設計した画面。
 *   STEP 1 対象月を選ぶ → STEP 2 機器を選ぶ → STEP 3 Boxに保存する（月次バックアップを実行）
 * 実行は既存のサーバー処理（日次CSVの取得・照合・保存・検証、月次CSVの生成・保存・検証）をそのまま使う。
 * 実行中はサーバーの進捗（データ取得中 → CSV生成中 → Boxへ保存中 → 保存内容を確認中 → 完了）を表示する。
 * 結果、自動回収（日次自動バックアップ）の状態、過去の実行履歴（従来の取得履歴を含む）もこの画面で確認できる。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiClientError } from '../lib/api';
import type {
  BackupStatusResponse,
  BoxStatusResponse,
  DeviceStatusItem,
  MonthlyBackupDeviceView,
  MonthlyBackupJobView,
  MonthlyStage,
  RegisteredDevice,
} from '../types';
import type { TabKey } from '../components/Tabs';
import { Notice } from '../components/Notice';
import { HistoryView } from './HistoryView';
import { formatEpochJst } from '../lib/format';

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const STAGE_LABEL: Record<MonthlyStage, string> = {
  fetch: 'データ取得中',
  generate: '月次CSVを確認中',
  save: 'Boxへ保存中',
  verify: '保存内容を確認中',
  done: '完了',
};
const STAGE_ORDER: MonthlyStage[] = ['fetch', 'generate', 'save', 'verify', 'done'];

type Tone = 'ok' | 'warn' | 'err' | 'mute';
const TONE_CLASS: Record<Tone, string> = {
  ok: 'border-ok/30 bg-ok/[0.07] text-ok',
  warn: 'border-warn/30 bg-warn/[0.07] text-warn',
  err: 'border-err/30 bg-err/[0.06] text-err',
  mute: 'border-line bg-paper text-ink-mute',
};

function Badge({ tone, label }: { tone: Tone; label: string }) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${TONE_CLASS[tone]}`}>
      {label}
    </span>
  );
}

function resultOf(d: MonthlyBackupDeviceView): { label: string; tone: Tone; note: string } {
  if (d.status === 'ok') return { label: '保存・確認済み', tone: 'ok', note: 'Boxへ保存し、再取得して内容が一致しました。' };
  if (d.status === 'partial') return { label: '要確認', tone: 'warn', note: '一部の日、または月次CSVの確認が完了していません。' };
  if (d.status === 'failed') return { label: '失敗', tone: 'err', note: '保存できませんでした。' };
  if (d.status === 'skipped') return { label: '未実行', tone: 'mute', note: 'この月の観測データはありませんでした。' };
  return { label: '実行中', tone: 'mute', note: '' };
}

function deviceStateOf(item: DeviceStatusItem | undefined, nowSec: number): { label: string; tone: Tone } {
  if (!item) return { label: '状態未確認', tone: 'mute' };
  if (item.error) return { label: '取得エラー', tone: 'err' };
  if (!item.found) return { label: 'WebStorageに未登録', tone: 'mute' };
  if (item.recordAt === null) return { label: '記録データなし', tone: 'mute' };
  if (nowSec - item.recordAt > 24 * 3600) return { label: '記録が止まっています', tone: 'warn' };
  return { label: '記録中', tone: 'ok' };
}

const RUN_STATUS_LABEL: Record<string, string> = {
  success: '成功',
  partial: '一部成功',
  failed: '失敗',
  skipped: 'スキップ',
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function stepClass(active: boolean): string {
  return active
    ? 'border-accent bg-white shadow-card'
    : 'border-line bg-white/80';
}

export function HomeView({
  onNavigate,
  selectedIds,
  onSelectionChange,
  missingEnv,
}: {
  onNavigate: (tab: TabKey) => void;
  selectedIds: string[];
  onSelectionChange: (serials: string[]) => void;
  missingEnv: string[];
}) {
  const now = new Date();
  const maxYear = now.getFullYear();
  const maxMonth = now.getMonth() + 1;
  const [year, setYear] = useState(() => (now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear()));
  const [month, setMonth] = useState(() => (now.getMonth() === 0 ? 12 : now.getMonth()));

  const [devices, setDevices] = useState<RegisteredDevice[]>([]);
  const [statusMap, setStatusMap] = useState<Record<string, DeviceStatusItem>>({});
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [box, setBox] = useState<BoxStatusResponse | null>(null);
  const [boxError, setBoxError] = useState<string | null>(null);
  const [backup, setBackup] = useState<BackupStatusResponse | null>(null);
  const [job, setJob] = useState<MonthlyBackupJobView | null>(null);
  const [history, setHistory] = useState<MonthlyBackupJobView[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const executingRef = useRef(false);

  const messageOf = (caught: unknown, fallback: string): string =>
    caught instanceof ApiClientError ? `${caught.message}${caught.hint ? `（${caught.hint}）` : ''}` : fallback;

  const loadStatus = useCallback(async () => {
    try {
      const st = await api.monthlyBackupStatus();
      setJob(st.job);
      setHistory(st.history);
      setHistoryLoaded(true);
      return st;
    } catch {
      setHistoryLoaded(true);
      return null;
    }
  }, []);

  const loadBox = useCallback(async () => {
    try {
      const [bx, bk] = await Promise.all([api.boxStatus(), api.backupStatus().catch(() => null)]);
      setBox(bx);
      if (bk) setBackup(bk);
      setBoxError(null);
    } catch (caught) {
      setBoxError(messageOf(caught, 'Boxの接続状態を取得できませんでした。'));
    }
  }, []);

  const loadDevices = useCallback(async () => {
    setLoadingDevices(true);
    setDevicesError(null);
    try {
      const reg = await api.registeredDevices();
      const list = [...reg.devices].sort(
        (a, b) =>
          (a.groupName || '').localeCompare(b.groupName || '', 'ja') ||
          (a.name || '').localeCompare(b.name || '', 'ja') ||
          a.serial.localeCompare(b.serial),
      );
      setDevices(list);
      if (list.length > 0) {
        try {
          const st = await api.deviceStatus(list.map((d) => d.serial));
          const map: Record<string, DeviceStatusItem> = {};
          for (const item of st.items) map[item.serial] = item;
          setStatusMap(map);
        } catch {
          /* 状態表示は補助情報。取得できなくても機器選択は続けられる */
        }
      }
    } catch (caught) {
      setDevicesError(messageOf(caught, 'T&D WebStorage の機器一覧を取得できませんでした。'));
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  /** 月次バックアップの実行（新規・続き・再実行を同じ経路で処理する） */
  const runJob = useCallback(
    async (payload: { year?: number; month?: number; serials?: string[]; jobId?: string; retryOf?: string }) => {
      if (executingRef.current) return;
      executingRef.current = true;
      setExecuting(true);
      setActionError(null);
      setNotice(null);
      // 実行中は並行して状態を確認し、いま何をしているか（データ取得中〜完了）を表示する
      const poll = window.setInterval(() => {
        void api
          .monthlyBackupStatus()
          .then((st) => {
            if (st.job) setJob(st.job);
          })
          .catch(() => undefined);
      }, 1500);
      try {
        let current = await api.monthlyBackupRun(payload);
        setJob(current);
        while (current.status === 'running') {
          await sleep(400);
          current = await api.monthlyBackupRun({ jobId: current.jobId });
          setJob(current);
        }
        const st = await api.monthlyBackupStatus();
        setJob(st.job);
        setHistory(st.history);
        if (current.status === 'completed') {
          setNotice(`${current.year}年${current.month}月の月次バックアップが完了しました（Boxへ保存・確認済み）。`);
        }
      } catch (caught) {
        setActionError(messageOf(caught, '月次バックアップを実行できませんでした。'));
        await loadStatus();
      } finally {
        window.clearInterval(poll);
        executingRef.current = false;
        setExecuting(false);
      }
    },
    [loadStatus],
  );

  useEffect(() => {
    void (async () => {
      const st = await loadStatus();
      void loadBox();
      void loadDevices();
      if (st?.running && st.job && st.job.status === 'running') {
        // 画面を閉じたり再読み込みした場合も、実行中の続きから再開する
        void runJob({ jobId: st.job.jobId });
      }
    })();
  }, [loadStatus, loadBox, loadDevices, runJob]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allSerials = useMemo(() => devices.map((d) => d.serial), [devices]);
  const selectedSerials = useMemo(() => allSerials.filter((s) => selected.has(s)), [allSerials, selected]);
  const toggle = (serial: string): void =>
    onSelectionChange(selected.has(serial) ? selectedIds.filter((s) => s !== serial) : [...selectedIds, serial]);

  const boxConnected = box?.connection.state === 'connected';
  const folder = box?.connection.folder ?? null;
  const boxConfigured = Boolean(box?.configured);
  const running = executing || job?.status === 'running';

  const disabledReason: string | null = running
    ? '実行中です。完了までお待ちください。'
    : missingEnv.length > 0
      ? 'T&D WebStorage のAPI設定が不足しているため実行できません（管理者に確認してください）。'
      : !boxConfigured
        ? 'Box連携の設定が完了していません。「設定」画面で状態を確認してください。'
        : !boxConnected
          ? 'Boxに接続されていません。「設定」画面からBoxに接続してください。'
          : !folder
            ? '保存先フォルダが未設定です。「設定」画面から選んでください。'
            : selectedSerials.length === 0
              ? '機器を1台以上選んでください。'
              : null;

  const boxPill: { label: string; tone: Tone } = !box
    ? { label: 'Boxの状態を確認中', tone: 'mute' }
    : box.connection.state === 'connected'
      ? { label: 'Box接続済み', tone: 'ok' }
      : box.connection.state === 'disconnected'
        ? { label: 'Box未接続', tone: 'warn' }
        : { label: '接続エラー', tone: 'err' };

  const autoRunning = Boolean(backup && backup.configured && backup.settings.enabled && backup.cron.secretConfigured);
  const warnDevices = backup ? backup.devices.filter((d) => d.missingRows > 0 || d.failures.length > 0 || d.lastError) : [];
  const autoLastResult = backup?.lastRunStatus ? RUN_STATUS_LABEL[backup.lastRunStatus] ?? backup.lastRunStatus : '—';

  const targetYearOptions: number[] = [];
  for (let y = maxYear; y >= maxYear - 5; y -= 1) targetYearOptions.push(y);

  return (
    <div className="space-y-5 pb-10">
      {/* 4-1. ヘッダー直下: タイトル・説明・Box接続状態 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-bold leading-tight tracking-tightest text-ink md:text-[28px]">月次バックアップ</h1>
          <p className="mt-1.5 text-[13px] leading-relaxed text-ink-soft">対象月と機器を選ぶだけで、測定データをBoxの月次CSV（1機器・1か月に1ファイル）にまとめて保存できます。</p>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-semibold ${TONE_CLASS[boxPill.tone]}`} role="status">
          <span className="h-2 w-2 rounded-full bg-current" aria-hidden="true" />
          {boxPill.label}
        </span>
      </div>

      {boxError && (
        <Notice tone="error" title="Boxの接続状態を確認できませんでした">
          <p>{boxError}</p>
        </Notice>
      )}
      {actionError && (
        <Notice tone="error" title="月次バックアップを完了できませんでした">
          <p>{actionError}</p>
          <p className="mt-1">「設定」画面でBoxの接続と保存先フォルダを確認してから、もう一度お試しください。</p>
        </Notice>
      )}
      {notice && <Notice tone="success" title={notice} />}

      {/* 4-2. メイン操作エリア: 3ステップ（PCは横並び、スマートフォンは縦並び） */}
      <div className="grid gap-3 md:grid-cols-3 md:gap-4">
        {/* STEP 1 */}
        <section className={`rounded-md border p-4 ${stepClass(true)}`} aria-labelledby="step1-title">
          <header className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent font-mono text-[12px] font-bold text-white">1</span>
            <h2 id="step1-title" className="text-[15px] font-bold text-ink">対象月を選ぶ</h2>
          </header>
          <div className="mt-3">
            <label className="label" htmlFor="target-year">対象年月</label>
            <div className="mt-1.5 flex items-center gap-2">
              <select
                id="target-year"
                className="input mt-0 h-11 w-[104px] font-sans text-[14px]"
                value={year}
                disabled={running}
                onChange={(event) => {
                  const nextYear = Number(event.target.value);
                  setYear(nextYear);
                  if (nextYear === maxYear && month > maxMonth) setMonth(maxMonth);
                }}
              >
                {targetYearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}年
                  </option>
                ))}
              </select>
              <select
                aria-label="対象月"
                className="input mt-0 h-11 w-[92px] font-sans text-[14px]"
                value={month}
                disabled={running}
                onChange={(event) => setMonth(Number(event.target.value))}
              >
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m} disabled={year === maxYear && m > maxMonth}>
                    {m}月
                  </option>
                ))}
              </select>
            </div>
            <p className="mt-2 text-[12.5px] text-ink-soft">
              選択中：<span className="font-semibold text-ink">{year}年{month}月</span>
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-mute">初期値は前月です。今月より後の年月は選べません。</p>
          </div>
        </section>

        {/* STEP 2 */}
        <section className={`rounded-md border p-4 ${stepClass(true)}`} aria-labelledby="step2-title">
          <header className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent font-mono text-[12px] font-bold text-white">2</span>
            <h2 id="step2-title" className="text-[15px] font-bold text-ink">機器を選ぶ</h2>
          </header>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12.5px] font-semibold text-ink" aria-live="polite">
              {selectedSerials.length}台を選択中
            </p>
            <div className="flex gap-1.5">
              <button
                type="button"
                className="h-9 rounded border border-line bg-white px-2.5 text-[12px] font-semibold text-ink-soft hover:border-ink-mute/50 disabled:opacity-40"
                disabled={running || devices.length === 0}
                onClick={() => onSelectionChange(allSerials)}
              >
                すべて選択
              </button>
              <button
                type="button"
                className="h-9 rounded border border-line bg-white px-2.5 text-[12px] font-semibold text-ink-soft hover:border-ink-mute/50 disabled:opacity-40"
                disabled={running || selectedSerials.length === 0}
                onClick={() => onSelectionChange([])}
              >
                すべて解除
              </button>
            </div>
          </div>

          {loadingDevices && <p className="mt-3 text-[12px] text-ink-mute">機器一覧を読み込んでいます…</p>}
          {devicesError && !loadingDevices && (
            <div className="mt-3 rounded border border-warn/30 bg-warn/[0.05] p-2.5">
              <p className="text-[12px] leading-relaxed text-ink-soft">{devicesError}</p>
              <button type="button" className="mt-2 h-9 rounded border border-line bg-white px-2.5 text-[12px] font-semibold" onClick={() => void loadDevices()}>
                もう一度読み込む
              </button>
            </div>
          )}
          {!loadingDevices && !devicesError && devices.length === 0 && (
            <p className="mt-3 text-[12px] text-ink-mute">T&D WebStorage に登録されている機器が見つかりませんでした。</p>
          )}

          {devices.length > 0 && (
            <ul className="mt-2.5 max-h-[320px] space-y-1.5 overflow-y-auto pr-0.5">
              {devices.map((d) => {
                const checked = selected.has(d.serial);
                const state = deviceStateOf(statusMap[d.serial], nowSec);
                return (
                  <li key={d.serial}>
                    <label
                      className={`flex min-h-[52px] cursor-pointer items-start gap-2.5 rounded border px-2.5 py-2 transition ${
                        checked ? 'border-accent/50 bg-accent-soft/60' : 'border-line bg-white hover:border-ink-mute/40'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="mt-1 h-[18px] w-[18px] shrink-0 accent-accent"
                        checked={checked}
                        disabled={running}
                        onChange={() => toggle(d.serial)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11px] text-ink-mute">{d.groupName || '未分類'}</span>
                        <span className="block break-words text-[13.5px] font-semibold leading-snug text-ink">{d.name || d.serial}</span>
                        <span className="mt-0.5 block font-mono text-[10px] text-ink-mute">シリアル {d.serial}</span>
                      </span>
                      <span className={`mt-0.5 shrink-0 whitespace-nowrap rounded-full border px-2 py-[3px] text-[10.5px] font-semibold ${TONE_CLASS[state.tone]}`}>
                        {state.label}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* STEP 3 */}
        <section className={`rounded-md border p-4 ${stepClass(true)}`} aria-labelledby="step3-title">
          <header className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent font-mono text-[12px] font-bold text-white">3</span>
            <h2 id="step3-title" className="text-[15px] font-bold text-ink">Boxに保存する</h2>
          </header>
          <div className="mt-3">
            <p className="label">保存先</p>
            <p className="mt-1.5 break-words text-[14px] font-semibold text-ink">
              {folder ? folder.name : <span className="text-warn">未設定</span>}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-mute">
              保存先の変更は{' '}
              <button type="button" className="font-semibold text-accent underline underline-offset-2" onClick={() => onNavigate('settings')}>
                設定画面
              </button>
              {' '}から行えます。
            </p>
            <div className="mt-3 rounded border border-line bg-paper/60 px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-soft">
              {year}年{month}月の測定データを T&amp;D WebStorage から取得し、その月の月次CSV（グループ名_機器名_yyyymm.csv）へ統合してBoxへ保存・確認します（{selectedSerials.length}台）。
            </div>

            <button
              type="button"
              disabled={disabledReason !== null}
              onClick={() => void runJob({ year, month, serials: selectedSerials })}
              className="mt-3 inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-md bg-accent px-4 text-[16px] font-bold text-white shadow-card transition hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-40"
            >
              {running ? '実行しています…' : '月次バックアップを実行'}
            </button>
            {disabledReason && (
              <p className="mt-2 rounded border border-warn/25 bg-warn/[0.05] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-warn" role="status">
                {disabledReason}
              </p>
            )}
            <p className="mt-2 text-[10.5px] leading-relaxed text-ink-mute">
              月次CSVは削除しません。既存の月次CSVに統合し、重複保存や無条件の上書きは行いません（日次CSVは作りません）。
            </p>
          </div>
        </section>
      </div>

      {/* 5. 実行中の表示（段階と機器ごとの進捗） */}
      {job && running && (
        <section className="card" aria-live="polite" aria-label="実行中の進捗">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
            <div>
              <h2 className="text-[13.5px] font-bold text-ink">実行中の進捗</h2>
              <p className="text-[11px] text-ink-mute">{job.year}年{job.month}月 · {job.message}</p>
            </div>
            <span className="font-mono text-[10.5px] text-ink-mute">{job.devices.filter((d) => d.status !== 'running').length}/{job.devices.length}台 完了</span>
          </header>
          <ul className="divide-y divide-line/70">
            {job.devices.map((d) => {
              const idx = STAGE_ORDER.indexOf(d.stage);
              const percent = d.phase === 'done' ? 100 : d.daysTotal > 0 ? Math.round((d.daysDone / d.daysTotal) * 100) : 0;
              const runningThis = d.status === 'running';
              return (
                <li key={d.serial} className="px-4 py-3 md:px-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] text-ink-mute">{d.groupName || '未分類'}</p>
                      <p className="break-words text-[13.5px] font-bold text-ink">{d.name}</p>
                    </div>
                    {runningThis ? (
                      <Badge tone="warn" label={`${STAGE_LABEL[d.stage]}${d.stage === 'fetch' ? `（${d.daysDone}/${d.daysTotal}日）` : ''}`} />
                    ) : (
                      <Badge tone={resultOf(d).tone} label={resultOf(d).label} />
                    )}
                  </div>
                  <ol className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10.5px]">
                    {STAGE_ORDER.map((stage, i) => (
                      <li
                        key={stage}
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                          i < idx ? 'text-ok' : i === idx ? 'bg-accent-soft font-semibold text-accent-dark' : 'text-ink-mute'
                        }`}
                      >
                        {i > 0 && <span aria-hidden="true" className="text-ink-mute/60">›</span>}
                        {STAGE_LABEL[stage]}
                      </li>
                    ))}
                  </ol>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded bg-line">
                    <div className="h-full rounded bg-accent transition-all" style={{ width: `${percent}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* 6. バックアップ結果エリア */}
      {job && !running && <BackupResultSection job={job} onRetry={(serial) => void runJob({ retryOf: job.jobId, serials: [serial] })} />}

      {/* 8. 自動回収（日次自動バックアップ）の状態 — 月次バックアップ操作より目立たせない */}
      <section className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md border border-line bg-white px-3 py-2 text-[11.5px] text-ink-soft" aria-label="自動回収の状態">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <span className={`h-1.5 w-1.5 rounded-full ${autoRunning ? 'bg-ok' : 'bg-ink-mute'}`} aria-hidden="true" />
          自動回収：{backup ? (autoRunning ? '稼働中' : '停止中') : '確認中'}
        </span>
        <span className="text-ink-mute">
          最終回収日時：<span className="num text-ink-soft">{backup?.lastRunAt ? formatEpochJst(backup.lastRunAt) : '—'}</span>
        </span>
        <span className="text-ink-mute">
          最終保存結果：<span className="text-ink-soft">{autoLastResult}</span>
        </span>
        {warnDevices.length > 0 ? (
          <span className="inline-flex items-center rounded-full border border-warn/30 bg-warn/[0.07] px-2 py-[2px] font-semibold text-warn">
            未回収・欠測のある機器 {warnDevices.length}台
          </span>
        ) : (
          <span className="text-ink-mute">未回収・欠測の警告：なし</span>
        )}
        {backup && !autoRunning && (
          <button type="button" className="font-semibold text-accent underline underline-offset-2" onClick={() => onNavigate('settings')}>
            自動回収の設定を確認
          </button>
        )}
        {backup && backup.lastRunMessage && warnDevices.length > 0 && (
          <span className="w-full text-[10.5px] leading-relaxed text-ink-mute">{backup.lastRunMessage}</span>
        )}
      </section>

      {/* 7. 過去の実行履歴（初期状態は閉じた折りたたみ） */}
      <details className="card group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 md:px-5">
          <span className="min-w-0">
            <span className="block text-[13.5px] font-bold text-ink">過去の実行履歴</span>
            <span className="block text-[11px] text-ink-mute">実行日時・対象年月・対象機器・取得件数・保存件数・結果・エラー内容・詳細（従来の取得履歴も含みます）</span>
          </span>
          <span className="flex shrink-0 items-center gap-2 font-mono text-[10.5px] text-ink-mute">
            {history.length}件
            <svg className="h-4 w-4 transition group-open:rotate-90" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M7.5 4.5L13 10l-5.5 5.5" />
            </svg>
          </span>
        </summary>
        <div className="space-y-5 border-t border-line px-4 py-4 md:px-5">
          <section>
            <h3 className="text-[12.5px] font-bold text-ink">月次バックアップの実行履歴</h3>
            {!historyLoaded && <p className="mt-2 text-[12px] text-ink-mute">読み込み中…</p>}
            {historyLoaded && history.length === 0 && (
              <p className="mt-2 text-[12px] text-ink-mute">まだ実行履歴はありません。</p>
            )}
            <ul className="mt-2 space-y-2">
              {history.map((h) => (
                <MonthlyHistoryItem key={h.jobId} job={h} />
              ))}
            </ul>
          </section>
          <section>
            <h3 className="text-[12.5px] font-bold text-ink">取得履歴（従来の機能）</h3>
            <p className="mt-0.5 text-[11px] text-ink-mute">
              以前の「取得履歴」画面のデータと詳細表示です。月次バックアップとは別の記録（v1.0 の月次アーカイブ）を表示します。
            </p>
            <div className="mt-3">
              <HistoryView embedded />
            </div>
          </section>
        </div>
      </details>
    </div>
  );
}

/* ================================ 前回のバックアップ結果 ================================ */

function BackupResultSection({ job, onRetry }: { job: MonthlyBackupJobView; onRetry: (serial: string) => void }) {
  const okCount = job.devices.filter((d) => d.status === 'ok').length;
  const jobBadge: { label: string; tone: Tone } =
    job.status === 'completed' ? { label: '完了', tone: 'ok' } : job.status === 'failed' ? { label: '失敗', tone: 'err' } : { label: '一部要確認', tone: 'warn' };
  return (
    <section className="card" aria-labelledby="result-title">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
        <div>
          <h2 id="result-title" className="text-[13.5px] font-bold text-ink">前回のバックアップ結果</h2>
          <p className="text-[11px] text-ink-mute">
            対象年月：{job.year}年{job.month}月 · 実行日時：{formatEpochJst(job.startedAt)} · {okCount}/{job.devices.length}台 保存・確認済み
          </p>
        </div>
        <Badge tone={jobBadge.tone} label={jobBadge.label} />
      </header>
      <ul className="divide-y divide-line/70">
        {job.devices.map((d) => {
          const r = resultOf(d);
          const canRetry = d.status === 'partial' || d.status === 'failed';
          const firstError = d.errors.length > 0 ? d.errors[0] : null;
          return (
            <li key={d.serial} className="grid gap-2 px-4 py-3 md:grid-cols-[minmax(0,1.1fr)_auto_minmax(0,1.6fr)_auto] md:items-center md:gap-4 md:px-5">
              <div className="min-w-0">
                <p className="text-[11px] text-ink-mute">{d.groupName || '未分類'}</p>
                <p className="break-words text-[13.5px] font-bold text-ink">{d.name}</p>
                <p className="font-mono text-[10px] text-ink-mute">シリアル {d.serial}</p>
              </div>
              <div>
                <Badge tone={r.tone} label={r.label} />
              </div>
              <div className="min-w-0 text-[12px] leading-relaxed text-ink-soft">
                <p className="break-words">{d.message || r.note}</p>
                {firstError && !d.message.includes(firstError) && (
                  <p className="mt-0.5 break-words text-[11.5px] text-err">エラー：{firstError}</p>
                )}
              </div>
              <div className="md:text-right">
                {canRetry ? (
                  <button
                    type="button"
                    className="min-h-[44px] w-full rounded border border-accent/40 bg-white px-3.5 text-[13px] font-semibold text-accent-dark hover:bg-accent-soft md:w-auto"
                    onClick={() => onRetry(d.serial)}
                  >
                    再実行
                  </button>
                ) : (
                  <span className="text-[11px] text-ink-mute">再実行不要</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ================================ 過去の実行履歴の1件 ================================ */

function MonthlyHistoryItem({ job }: { job: MonthlyBackupJobView }) {
  const fetched = job.devices.reduce((sum, d) => sum + d.fetchedRows, 0);
  const saved = job.devices.reduce((sum, d) => sum + d.rowsAdded + d.rowsCorrected, 0);
  const errors = job.devices.flatMap((d) => d.errors).slice(0, 3);
  const jobBadge: { label: string; tone: Tone } =
    job.status === 'completed'
      ? { label: '成功', tone: 'ok' }
      : job.status === 'failed'
        ? { label: '失敗', tone: 'err' }
        : job.status === 'running'
          ? { label: '実行中', tone: 'mute' }
          : { label: '一部成功', tone: 'warn' };
  return (
    <li className="rounded border border-line/80 bg-paper/30">
      <details className="group/h">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2.5">
          <span className="min-w-0">
            <span className="num text-[11.5px] text-ink-mute">{formatEpochJst(job.startedAt)}</span>
            <span className="ml-2 text-[13px] font-bold text-ink">
              {job.year}年{job.month}月
            </span>
            <span className="ml-1.5 rounded border border-line px-1 py-0.5 text-[10px] text-ink-mute">{job.trigger === 'retry' ? '再実行' : '手動'}</span>
            <span className="block text-[11.5px] text-ink-soft">
              対象機器 {job.devices.length}台 · 取得 {fetched.toLocaleString('ja-JP')}件 · 保存 {saved.toLocaleString('ja-JP')}件
              {errors.length > 0 && <span className="ml-2 text-err">エラー：{errors[0]}</span>}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <Badge tone={jobBadge.tone} label={jobBadge.label} />
            <span className="text-[11px] font-semibold text-accent group-open/h:hidden">詳細</span>
            <span className="hidden text-[11px] font-semibold text-accent group-open/h:inline">閉じる</span>
          </span>
        </summary>
        <div className="border-t border-line/70 px-3 py-2.5">
          <p className="text-[11.5px] leading-relaxed text-ink-soft">{job.message}</p>
          <table className="mt-2 w-full text-left text-[11.5px]">
            <thead>
              <tr className="text-[10px] uppercase tracking-[0.08em] text-ink-mute">
                <th className="py-1 pr-2 font-semibold">機器</th>
                <th className="py-1 pr-2 font-semibold">データ取得</th>
                <th className="py-1 pr-2 font-semibold">Boxへ保存</th>
                <th className="py-1 pr-2 text-right font-semibold">取得件数</th>
                <th className="py-1 pr-2 text-right font-semibold">保存件数</th>
                <th className="py-1 font-semibold">備考・エラー内容</th>
              </tr>
            </thead>
            <tbody>
              {job.devices.map((d) => {
                const r = resultOf(d);
                return (
                  <tr key={d.serial} className="border-t border-line/50 align-top">
                    <td className="py-1 pr-2">
                      <span className="block text-[11px] text-ink-mute">{d.groupName || '未分類'}</span>
                      <span className="block break-words font-semibold text-ink">{d.name}</span>
                    </td>
                    <td className="py-1 pr-2 whitespace-nowrap">
                      <span className={d.fetchOk ? 'text-ok' : 'text-err'}>{d.fetchOk ? '成功' : d.daysDone > 0 ? '一部失敗' : '失敗'}</span>
                      <span className="block text-[10px] text-ink-mute">{d.daysDone}/{d.daysTotal}日</span>
                    </td>
                    <td className="py-1 pr-2 whitespace-nowrap">
                      <span className={r.tone === 'ok' ? 'text-ok' : r.tone === 'warn' ? 'text-warn' : r.tone === 'err' ? 'text-err' : 'text-ink-mute'}>{r.label}</span>
                    </td>
                    <td className="num py-1 pr-2 text-right">{d.fetchedRows.toLocaleString('ja-JP')}</td>
                    <td className="num py-1 pr-2 text-right">{(d.rowsAdded + d.rowsCorrected).toLocaleString('ja-JP')}</td>
                    <td className="py-1">
                      <span className="break-words">{d.message}</span>
                      {d.errors.length > 0 && <span className="block break-words text-err">{d.errors[0]}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {job.folder && (
            <p className="mt-2 text-[10.5px] text-ink-mute">
              保存先：{job.folder.name}（{pad2(job.month)}月分 · ジョブID {job.jobId}）
            </p>
          )}
        </div>
      </details>
    </li>
  );
}

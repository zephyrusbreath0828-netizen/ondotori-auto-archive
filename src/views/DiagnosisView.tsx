import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { MonthlyDevice } from '../types';
import { SERIES } from '../lib/models';
import { effectiveSeries } from '../lib/seriesResolve';
import { loadDevices } from '../lib/deviceStore';
import {
  diagnosable,
  filterDevices,
  summarise,
  type SeriesFilter,
} from '../lib/diagnosis';
import {
  clearDiagnosisRecords,
  getDiagnosisRecords,
  latestDiagnosisAt,
  subscribeDiagnosis,
} from '../lib/diagnosisStore';
import { cancelDiagnosis, getRunState, startDiagnosis, subscribeRun } from '../lib/diagnosisRunner';
import { statusTimeLabel } from '../lib/deviceStatus';
import { DiagnosisTable } from '../components/DiagnosisTable';
import { Notice } from '../components/Notice';

/**
 * v1.1.3 手動診断
 *
 * アプリ起動時には診断しない。一覧は保存済みの前回診断結果を表示するだけ。
 * 「全機器を一斉診断」「表示中の機器を診断」「各行の診断」を押したときだけAPIを呼ぶ。
 * 診断はモジュールレベルのランナーで動くため、タブを移動しても継続する。
 */

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'ok' | 'err' | 'warn' }) {
  const color = tone === 'ok' ? 'text-ok' : tone === 'err' ? 'text-err' : tone === 'warn' ? 'text-warn' : 'text-ink';
  return (
    <div className="rounded-md border border-line bg-white px-3.5 py-2.5">
      <p className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-mute">{label}</p>
      <p className={`mt-0.5 text-[14px] font-bold leading-tight tracking-tightest ${color}`}>{value}</p>
      {sub && <p className="mt-0.5 text-[10px] leading-snug text-ink-mute">{sub}</p>}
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

export function DiagnosisView() {
  const run = useSyncExternalStore(subscribeRun, getRunState);
  const records = useSyncExternalStore(subscribeDiagnosis, getDiagnosisRecords);

  const [devices, setDevices] = useState<MonthlyDevice[]>([]);
  const [series, setSeries] = useState<SeriesFilter>('all');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setDevices(loadDevices());
  }, []);

  useEffect(() => {
    if (!run.running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [run.running]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: devices.length };
    for (const device of devices) {
      const key = effectiveSeries(device, devices);
      map[key] = (map[key] ?? 0) + 1;
    }
    return map;
  }, [devices]);

  const visible = useMemo(() => filterDevices(devices, series, search), [devices, series, search]);
  const targetsAll = useMemo(() => diagnosable(devices), [devices]);
  const targetsVisible = useMemo(() => diagnosable(visible), [visible]);
  const summary = useMemo(() => summarise(devices, records), [devices, records]);
  const lastAt = latestDiagnosisAt(records);

  const percent = run.total > 0 ? Math.round((run.done / run.total) * 100) : 0;
  const elapsed = run.startedAt ? Math.max(0, Math.floor(((run.finishedAt ?? now) - run.startedAt) / 1000)) : 0;
  const remaining = run.waitingUntil ? Math.max(0, Math.ceil((run.waitingUntil - now) / 1000)) : 0;

  const handleRunAll = () => {
    setNotice(null);
    if (!startDiagnosis(targetsAll, 'all')) {
      setNotice('診断はすでに実行中です。完了または中止してから実行してください。');
    }
  };

  const handleRunVisible = () => {
    setNotice(null);
    if (targetsVisible.length === 0) {
      setNotice('診断対象の機器がありません（無効な機器は対象外です）。');
      return;
    }
    if (!startDiagnosis(targetsVisible, 'filtered')) {
      setNotice('診断はすでに実行中です。完了または中止してから実行してください。');
    }
  };

  const handleRunOne = (device: MonthlyDevice) => {
    setNotice(null);
    if (!startDiagnosis([device], 'single')) {
      setNotice('診断はすでに実行中です。完了または中止してから実行してください。');
    }
  };

  const handleCancel = () => {
    cancelDiagnosis();
  };

  const handleClear = () => {
    if (!window.confirm('保存済みの診断結果をすべて消去します。よろしいですか？')) return;
    clearDiagnosisRecords();
    setNotice('保存済みの診断結果を消去しました。');
  };

  return (
    <div className="space-y-5">
      <section>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">診断</h1>
            <p className="mt-1 text-[12px] text-ink-mute">
              登録済み機器のAPI接続・通信状態・観測データ取得可否を、必要なときに手動で確認します。
              起動時の自動診断は行いません。
            </p>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">v1.1.3</span>
        </div>
      </section>

      {/* 01 診断の実行 */}
      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">01</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">診断の実行</h2>
          </div>
          <p className="text-[10.5px] text-ink-mute">同時に送信するのは最大2台です。</p>
        </header>

        <div className="space-y-4 px-5 py-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="sm:w-[190px]">
              <label htmlFor="diag-series" className="label">シリーズ</label>
              <select
                id="diag-series"
                className="input mt-0 h-10 px-2 text-[12.5px]"
                value={series}
                onChange={(event) => setSeries(event.target.value as SeriesFilter)}
                disabled={run.running}
              >
                <option value="all">すべてのシリーズ（{counts.all ?? 0}台）</option>
                {SERIES.map((item) => (
                  <option key={item.id} value={item.id} disabled={(counts[item.id] ?? 0) === 0}>
                    {item.label}（{counts[item.id] ?? 0}台）
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 flex-1">
              <label htmlFor="diag-search" className="label">
                検索（機器名・型番・シリアル・設置場所・親機）
              </label>
              <input
                id="diag-search"
                className="input mt-0 h-10 px-2 text-[12.5px]"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="例: Unit01 / 52830C0B / 木沢"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <button
              type="button"
              className="btn-primary h-10 px-4 text-[13px]"
              disabled={run.running || targetsAll.length === 0}
              onClick={handleRunAll}
            >
              全機器を一斉診断
            </button>
            <button
              type="button"
              className="btn-secondary h-10 px-4 text-[13px]"
              disabled={run.running || targetsVisible.length === 0}
              onClick={handleRunVisible}
            >
              表示中の機器を診断
            </button>
            {run.running && (
              <button type="button" className="btn-ghost h-10 px-3 text-[13px]" onClick={handleCancel}>
                診断を中止
              </button>
            )}
            <p className="text-[11px] leading-snug text-ink-mute">
              一斉診断はシリーズ・検索条件に関係なく、有効な全 {targetsAll.length} 台が対象です。
              表示中の診断は現在の絞り込み（{targetsVisible.length} 台）が対象です。
            </p>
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
                <p className="mt-1 font-mono text-[11px] text-warn">
                  API利用制限に合わせて待機中… 残り約 {remaining} 秒
                </p>
              )}
              {run.message && <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{run.message}</p>}
            </div>
          )}

          <p className="text-[10.5px] text-ink-mute">
            一覧の表示だけではAPIへリクエストを送信しません。診断中も他のタブ・他の機器の操作は可能です。
          </p>
        </div>
      </section>

      {/* 02 診断結果一覧 */}
      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">02</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">診断結果一覧</h2>
            {summary.diagnosed > 0 && (
              <span className="rounded-full border border-line bg-paper px-2 py-[2px] text-[10px] font-semibold text-ink-mute">
                前回診断結果
              </span>
            )}
          </div>
          <p className="text-[10.5px] text-ink-mute">
            表示中 {visible.length}台 / 登録 {summary.total}台（有効 {summary.enabled}台）
          </p>
        </header>

        <div className="space-y-3 px-5 py-4">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="診断済み" value={`${summary.diagnosed}台`} sub={`登録 ${summary.total}台`} />
            <Stat label="API接続成功" value={`${summary.apiOk}台`} sub={`失敗 ${summary.apiFail}台`} tone={summary.apiFail > 0 ? 'warn' : 'ok'} />
            <Stat label="観測データ取得可" value={`${summary.dataOk}台`} sub="取得可能＋過去データあり" tone={summary.dataOk > 0 ? 'ok' : undefined} />
            <Stat
              label="最終診断"
              value={lastAt ? statusTimeLabel(lastAt) : '—'}
              sub={lastAt ? 'このブラウザに保存された結果' : 'まだ診断していません'}
            />
          </div>

          <p className="text-[11px] leading-relaxed text-ink-soft">
            一覧の状態は、このブラウザに保存された「前回診断結果」です（最終診断日時を併記）。
            現在の通信状態を示すものではありません。必要な機器を「診断」で更新してください。
          </p>

          {notice && <Notice tone="info" title={notice} />}

          {visible.length === 0 ? (
            <p className="rounded border border-line bg-paper/50 px-4 py-6 text-center text-[12px] text-ink-mute">
              条件に一致する機器がありません。シリーズまたは検索条件を変更してください。
            </p>
          ) : (
            <DiagnosisTable
              devices={visible}
              all={devices}
              records={records}
              running={run.running}
              activeSerials={run.activeSerials}
              onDiagnose={handleRunOne}
            />
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <button
              type="button"
              className="btn-ghost h-8 px-2 text-[11px]"
              disabled={run.running || summary.diagnosed === 0}
              onClick={handleClear}
            >
              保存済みの診断結果を消去
            </button>
            <p className="text-[10px] text-ink-mute">
              保存するのはシリアル番号・最終診断日時・診断結果・エラー種別のみです（APIキー・パスワード・セッション情報は保存しません）。
            </p>
          </div>
        </div>
      </section>

      {/* 03 診断の範囲 */}
      <section className="card px-5 py-4">
        <h2 className="text-[12.5px] font-bold tracking-tight text-ink">診断の範囲と注意</h2>
        <ul className="mt-2 space-y-1.5 text-[11.5px] leading-relaxed text-ink-soft">
          <li className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ink-mute/50" />
            <span>診断で取得するのは現在値と直近データ（最大300件）だけです。月次CSVの一括取得は行いません。</span>
          </li>
          <li className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ink-mute/50" />
            <span>
              診断が取得失敗でも、月次CSV出力・ZIPダウンロードはそのまま利用できます。診断の成功は月次データの完全取得を保証しません。
            </span>
          </li>
          <li className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ink-mute/50" />
            <span>
              RTRシリーズは親機と子機を別々の機器として診断します。同じ子機が複数の親機に表示されても、シリアル番号で1台として扱います。
            </span>
          </li>
          <li className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ink-mute/50" />
            <span>
              親機（ベースユニット）は計測値を持たないため、通信状態は「不明」、取得可否は「API未対応」と表示します。推測で正常とは判定しません。
            </span>
          </li>
          <li className="flex gap-2">
            <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ink-mute/50" />
            <span>
              記録間隔が未設定の機器は、直近データから推定した間隔を使います（画面では「推定」と表示）。推定できない場合は24時間以上の遅れだけを「停止疑い」とします。
            </span>
          </li>
        </ul>
      </section>
    </div>
  );
}

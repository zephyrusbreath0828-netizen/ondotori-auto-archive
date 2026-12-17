import { useEffect, useState } from 'react';
import type { DeviceView, JobSummary } from '../types';
import { api } from '../lib/api';
import { formatIsoJst } from '../lib/format';
import { Notice } from '../components/Notice';
import type { TabKey } from '../components/Tabs';

const STATUS_LABEL: Record<string, string> = {
  pending: '待機中',
  running: '実行中',
  completed: '完了',
  partial: '一部失敗',
  failed: '失敗',
  skipped: '対象外',
};

const STATUS_TONE: Record<string, string> = {
  pending: 'border-line bg-paper text-ink-mute',
  running: 'border-accent/30 bg-accent-soft text-accent-dark',
  completed: 'border-ok/30 bg-ok/[0.07] text-ok',
  failed: 'border-err/30 bg-err/[0.06] text-err',
  partial: 'border-warn/30 bg-warn/[0.07] text-warn',
  skipped: 'border-line bg-paper text-ink-mute',
};

export function MonthlyView({
  onNavigate,
  initialSerials = null,
  onInitialConsumed,
}: {
  onNavigate: (tab: TabKey) => void;
  /** ホームで選択した機器のシリアル番号（null = 指定なし = 従来どおり有効な全機器） */
  initialSerials?: string[] | null;
  onInitialConsumed?: () => void;
}) {
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const [year, setYear] = useState(prev.getFullYear());
  const [month, setMonth] = useState(prev.getMonth() + 1);
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<JobSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progressNote, setProgressNote] = useState<string | null>(null);
  const [scopeNote, setScopeNote] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const result = await api.devices();
        setDevices(result.devices);
        const allEnabled = result.devices.filter((device) => device.enabled).map((device) => device.id);
        const wanted = (initialSerials ?? []).map((serial) => serial.trim().toUpperCase()).filter(Boolean);
        if (wanted.length === 0) {
          setSelected(allEnabled);
          setScopeNote(null);
        } else {
          const matched = result.devices.filter((device) => wanted.includes(device.serialNumber.toUpperCase()));
          const runnable = matched.filter((device) => device.enabled);
          if (matched.length === 0) {
            setSelected(allEnabled);
            setScopeNote(
              'ホームで選択した機器が、この画面の機器一覧（データベースの登録機器）に見つかりませんでした。有効な全機器を対象にしています。',
            );
          } else {
            setSelected(runnable.map((device) => device.id));
            setScopeNote(
              `ホームで選択した${wanted.length}台のうち、この画面の機器一覧と一致した${runnable.length}台を対象にしています。対象を変えるときは下のチェックを操作してください。`,
            );
          }
        }
        onInitialConsumed?.();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : '機器一覧の取得に失敗しました。');
      }
    })();
  }, []);

  const run = async () => {
    setBusy(true);
    setError(null);
    setJob(null);
    setProgressNote('取得を開始しました。データ量によっては1〜2分かかります。');
    try {
      let summary = await api.runArchive({
        year,
        month,
        deviceIds: selected.length === devices.filter((d) => d.enabled).length ? undefined : selected,
      });
      setJob(summary);
      let guard = 0;
      while (summary.hasPending && guard < 60) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        summary = await api.runArchive({ jobId: summary.job.id });
        setJob(summary);
        guard += 1;
        setProgressNote(`処理中… 保存 ${summary.job.savedRecords.toLocaleString('ja-JP')} 件`);
      }
      setProgressNote(
        summary.hasPending
          ? '処理が時間内に完了しませんでした。「取得履歴」から再開できます。'
          : '処理が完了しました。',
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '月次データ取得に失敗しました。');
      setProgressNote(null);
    } finally {
      setBusy(false);
    }
  };

  const years = Array.from({ length: 5 }, (_, index) => now.getFullYear() - index);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">月次データ取得</h1>
        <p className="mt-1 text-[12px] text-ink-mute">
          年月を指定して、登録機器の観測データを取得します。取得済みのデータは重複登録せず、不足分だけを補完します。
          ホームで機器を選択して「月次データ取得」を押すと、その機器だけを対象にします（選択がない場合は有効な全機器）。
        </p>
      </div>

      {scopeNote && <Notice tone="info" title={scopeNote} />}

      {error && <Notice tone="error" title={error} />}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(320px,392px)_1fr]">
        <section className="card">
          <header className="border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">01</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">取得条件</h2>
            </div>
          </header>
          <div className="space-y-4 px-5 py-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="year" className="label">対象年</label>
                <select id="year" className="input px-2" value={year} onChange={(event) => setYear(Number(event.target.value))}>
                  {years.map((value) => (
                    <option key={value} value={value}>{value}年</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="month" className="label">対象月</label>
                <select id="month" className="input px-2" value={month} onChange={(event) => setMonth(Number(event.target.value))}>
                  {Array.from({ length: 12 }, (_, index) => index + 1).map((value) => (
                    <option key={value} value={value}>{value}月</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <p className="label">対象機器</p>
              <ul className="mt-1.5 space-y-1.5">
                {devices.map((device) => (
                  <li key={device.id}>
                    <label className="flex items-start gap-2 text-[12.5px] text-ink">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={selected.includes(device.id)}
                        disabled={!device.enabled}
                        onChange={(event) =>
                          setSelected((current) =>
                            event.target.checked
                              ? [...current, device.id]
                              : current.filter((id) => id !== device.id),
                          )
                        }
                      />
                      <span>
                        {device.deviceName}
                        <span className="ml-1.5 font-mono text-[10.5px] text-ink-mute">{device.serialNumber}</span>
                        {!device.enabled && <span className="ml-1.5 text-[10.5px] text-ink-mute">（無効）</span>}
                      </span>
                    </label>
                  </li>
                ))}
                {devices.length === 0 && (
                  <li className="text-[12px] text-ink-mute">機器が登録されていません。</li>
                )}
              </ul>
            </div>

            <button
              type="button"
              className="btn-primary w-full"
              disabled={busy || selected.length === 0}
              onClick={run}
            >
              {busy ? '取得中…' : '月次データ取得開始'}
            </button>

            <p className="text-[10.5px] leading-relaxed text-ink-mute">
              対象期間は日本時間の月初 00:00〜翌月1日 00:00 です。境界の取りこぼしを防ぐため前後1時間を重複取得し、
              保存時に対象月のみを登録します。APIのレートリミット（20回/60秒）に配慮して順番に処理します。
            </p>
          </div>
        </section>

        <section className="card">
          <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-5 py-3.5">
            <div>
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[10px] font-bold text-accent">02</span>
                <h2 className="text-[13px] font-bold tracking-tight text-ink">処理状況</h2>
              </div>
              <p className="mt-0.5 text-[11px] text-ink-mute">
                {year}年{month}月分 / 対象 {selected.length} 台
              </p>
            </div>
            {job && (
              <span className={`rounded-full border px-3 py-1 text-[12px] font-semibold ${STATUS_TONE[job.job.status] ?? STATUS_TONE.pending}`}>
                {STATUS_LABEL[job.job.status] ?? job.job.status}
              </span>
            )}
          </header>

          <div className="px-5 py-4">
            {progressNote && <p className="mb-3 text-[12px] text-ink-soft">{progressNote}</p>}
            {!job && !progressNote && (
              <p className="py-10 text-center text-[12.5px] text-ink-mute">
                左の「月次データ取得開始」を押すと処理が始まります。
              </p>
            )}

            {job && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left">
                  <thead>
                    <tr className="border-b border-line">
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器</th>
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">状態</th>
                      <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">取得</th>
                      <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">保存</th>
                    </tr>
                  </thead>
                  <tbody>
                    {job.job.devices.map((device) => (
                      <tr key={device.serialNumber} className="border-b border-line/60 last:border-0">
                        <td className="py-2.5 text-[12.5px]">
                          {device.deviceName}
                          <span className="ml-1.5 font-mono text-[10.5px] text-ink-mute">{device.serialNumber}</span>
                          {device.errorMessage && (
                            <p className="mt-0.5 text-[11px] text-err">{device.errorMessage}</p>
                          )}
                        </td>
                        <td className="py-2.5">
                          <span className={`rounded border px-1.5 py-0.5 text-[11px] ${STATUS_TONE[device.status] ?? STATUS_TONE.pending}`}>
                            {STATUS_LABEL[device.status] ?? device.status}
                          </span>
                        </td>
                        <td className="num py-2.5 text-right text-[12px]">{device.fetchedCount.toLocaleString('ja-JP')}</td>
                        <td className="num py-2.5 text-right text-[12px]">{device.savedCount.toLocaleString('ja-JP')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                  <p className="font-mono text-[11px] text-ink-mute">
                    合計 保存 {job.job.savedRecords.toLocaleString('ja-JP')} 件 / 取得 {job.job.totalRecords.toLocaleString('ja-JP')} 件
                    {job.job.finishedAt && ` · ${formatIsoJst(job.job.finishedAt)}`}
                  </p>
                  <div className="flex gap-2">
                    {job.job.status === 'partial' || job.job.status === 'failed' ? (
                      <button
                        type="button"
                        className="btn-secondary h-8 px-2.5 text-[12px]"
                        onClick={() => onNavigate('history')}
                      >
                        失敗した機器を再実行
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn-ghost h-8 px-2.5 text-[12px]"
                      onClick={() => onNavigate('archive')}
                    >
                      アーカイブを見る
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

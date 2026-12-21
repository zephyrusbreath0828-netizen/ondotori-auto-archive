import { Fragment, useCallback, useEffect, useState } from 'react';
import type { JobView } from '../types';
import { api } from '../lib/api';
import { formatIsoJst, formatIsoJstSeconds } from '../lib/format';
import { Notice } from '../components/Notice';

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

const TRIGGER_LABEL: Record<string, string> = { manual: '手動', cron: '自動', retry: '再実行' };

export function HistoryView({ embedded = false }: { embedded?: boolean } = {}) {
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.jobs(30);
      setJobs(result.jobs);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '取得履歴の読み込みに失敗しました。');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const retry = async (job: JobView) => {
    setBusy(job.id);
    setError(null);
    setNotice(null);
    try {
      const summary = await api.retryArchive(job.id);
      setNotice(`${job.year}年${job.month}月分の失敗機器を再実行しました（保存 ${summary.job.savedRecords.toLocaleString('ja-JP')} 件）。`);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '再実行に失敗しました。');
    } finally {
      setBusy(null);
    }
  };

  const resume = async (job: JobView) => {
    setBusy(job.id);
    setError(null);
    try {
      let summary = await api.runArchive({ jobId: job.id });
      let guard = 0;
      while (summary.hasPending && guard < 30) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        summary = await api.runArchive({ jobId: job.id });
        guard += 1;
      }
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '再開に失敗しました。');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      {!embedded && (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">取得履歴</h1>
            <p className="mt-1 text-[12px] text-ink-mute">
              実行日時・対象年月・機器ごとの取得件数・結果を確認できます。失敗した機器だけを再実行できます。
            </p>
          </div>
          <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={() => void load()}>
            更新
          </button>
        </div>
      )}

      {error && <Notice tone="error" title={error} />}
      {notice && <Notice tone="success" title={notice} />}

      {/* ===== モバイル版: カード形式 ===== */}
      <div className="space-y-2.5 md:hidden">
        {jobs.length === 0 && (
          <p className="rounded-xl border border-line bg-white px-4 py-10 text-center text-[13px] text-ink-mute">
            取得履歴はありません。
          </p>
        )}
        {jobs.map((job) => {
          const failed = job.devices.filter((device) => device.status === 'failed').length;
          const isOpen = open === job.id;
          return (
            <article key={job.id} className="rounded-xl border border-line bg-white p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="num text-[12px] text-ink-mute">{formatIsoJstSeconds(job.startedAt)}</p>
                  <p className="mt-0.5 text-[15px] font-bold leading-tight text-ink">
                    {job.year}年{job.month}月
                    <span className="ml-1.5 rounded border border-line px-1 py-0.5 align-middle text-[10px] font-normal text-ink-mute">
                      {TRIGGER_LABEL[job.trigger] ?? job.trigger}
                    </span>
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded border px-1.5 py-0.5 text-[11.5px] ${
                    STATUS_TONE[job.status] ?? STATUS_TONE.pending
                  }`}
                >
                  {STATUS_LABEL[job.status] ?? job.status}
                </span>
              </div>

              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-line/70 pt-2 text-[12px]">
                <div className="flex items-baseline justify-between gap-1">
                  <dt className="text-ink-mute">対象デバイス</dt>
                  <dd className="num">{job.devices.length}台</dd>
                </div>
                <div className="flex items-baseline justify-between gap-1">
                  <dt className="text-ink-mute">取得件数</dt>
                  <dd className="num">{job.totalRecords.toLocaleString('ja-JP')}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-1">
                  <dt className="text-ink-mute">保存件数</dt>
                  <dd className="num">{job.savedRecords.toLocaleString('ja-JP')}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-1">
                  <dt className="text-ink-mute">完了</dt>
                  <dd className="num">{job.finishedAt ? formatIsoJst(job.finishedAt) : '—'}</dd>
                </div>
              </dl>

              {job.errorMessage && (
                <p className="mt-2 rounded border border-err/25 bg-err/[0.05] px-2.5 py-2 text-[11.5px] leading-relaxed text-err">
                  {job.errorMessage}
                </p>
              )}
              {failed > 0 && !job.errorMessage && (
                <p className="mt-2 text-[11.5px] text-err">失敗した機器が {failed} 台あります（詳細を確認してください）。</p>
              )}

              <div className="mt-2 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="h-11 rounded-lg border border-line bg-white px-3 text-[13px] font-semibold text-ink"
                  aria-expanded={isOpen}
                  onClick={() => setOpen(isOpen ? null : job.id)}
                >
                  {isOpen ? '詳細を閉じる' : '機器ごとの結果'}
                </button>
                {failed > 0 && (
                  <button
                    type="button"
                    className="h-11 rounded-lg border border-err/30 px-3 text-[13px] font-semibold text-err disabled:opacity-40"
                    disabled={busy !== null}
                    onClick={() => void retry(job)}
                  >
                    {busy === job.id ? '実行中…' : `失敗${failed}台を再実行`}
                  </button>
                )}
                {job.status === 'running' && (
                  <button
                    type="button"
                    className="h-11 rounded-lg border border-line px-3 text-[13px] font-semibold text-ink-soft disabled:opacity-40"
                    disabled={busy !== null}
                    onClick={() => void resume(job)}
                  >
                    再開
                  </button>
                )}
              </div>

              {isOpen && (
                <ul className="mt-2 space-y-1.5 border-t border-line/70 pt-2">
                  {job.devices.map((device) => (
                    <li key={device.serialNumber} className="text-[12px]">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                        <span className="min-w-0 break-words font-semibold text-ink">{device.deviceName}</span>
                        <span className="text-[11px] text-ink-soft">{STATUS_LABEL[device.status] ?? device.status}</span>
                      </div>
                      <p className="num text-[10.5px] text-ink-mute">
                        {device.serialNumber} · 取得 {device.fetchedCount.toLocaleString('ja-JP')} / 保存{' '}
                        {device.savedCount.toLocaleString('ja-JP')}
                      </p>
                      {device.errorMessage && <p className="text-[11px] leading-snug text-err">{device.errorMessage}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </article>
          );
        })}
      </div>

      {/* ===== PC・タブレット版: 一覧表（既存） ===== */}
      <section className="card hidden overflow-x-auto md:block">
        <table className="w-full min-w-[860px] text-left">
          <thead>
            <tr className="border-b border-line bg-paper/60">
              <th className="px-5 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">実行日時</th>
              <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">対象年月</th>
              <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">対象機器</th>
              <th className="px-3 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">取得件数</th>
              <th className="px-3 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">保存件数</th>
              <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">結果</th>
              <th className="px-5 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => {
              const failed = job.devices.filter((device) => device.status === 'failed').length;
              const isOpen = open === job.id;
              return (
                <Fragment key={job.id}>
                  <tr className="border-b border-line/60">
                    <td className="num px-5 py-2.5 text-[11.5px]">{formatIsoJstSeconds(job.startedAt)}</td>
                    <td className="px-3 py-2.5 text-[12.5px]">
                      {job.year}年{job.month}月
                      <span className="ml-1.5 rounded border border-line px-1 py-0.5 text-[10px] text-ink-mute">
                        {TRIGGER_LABEL[job.trigger] ?? job.trigger}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-[12px] text-ink-soft">{job.devices.length} 台</td>
                    <td className="num px-3 py-2.5 text-right text-[12px]">{job.totalRecords.toLocaleString('ja-JP')}</td>
                    <td className="num px-3 py-2.5 text-right text-[12px]">{job.savedRecords.toLocaleString('ja-JP')}</td>
                    <td className="px-3 py-2.5">
                      <span className={`rounded border px-1.5 py-0.5 text-[11px] ${STATUS_TONE[job.status] ?? STATUS_TONE.pending}`}>
                        {STATUS_LABEL[job.status] ?? job.status}
                      </span>
                      {job.finishedAt && (
                        <span className="ml-2 font-mono text-[10px] text-ink-mute">{formatIsoJst(job.finishedAt)}</span>
                      )}
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <div className="flex justify-end gap-1">
                        {failed > 0 && (
                          <button
                            type="button"
                            className="btn-ghost h-7 px-2 text-[11.5px] text-err"
                            disabled={busy !== null}
                            onClick={() => void retry(job)}
                          >
                            {busy === job.id ? '実行中…' : `失敗${failed}台を再実行`}
                          </button>
                        )}
                        {job.status === 'running' && (
                          <button
                            type="button"
                            className="btn-ghost h-7 px-2 text-[11.5px]"
                            disabled={busy !== null}
                            onClick={() => void resume(job)}
                          >
                            再開
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-ghost h-7 px-2 text-[11.5px]"
                          onClick={() => setOpen(isOpen ? null : job.id)}
                        >
                          {isOpen ? '閉じる' : '詳細'}
                        </button>
                      </div>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr key={`${job.id}-detail`} className="border-b border-line/60 bg-paper/30">
                      <td colSpan={7} className="px-5 py-3">
                        <table className="w-full text-left">
                          <thead>
                            <tr>
                              <th className="py-1 text-[10px] uppercase tracking-[0.1em] text-ink-mute">機器</th>
                              <th className="py-1 text-[10px] uppercase tracking-[0.1em] text-ink-mute">シリアル</th>
                              <th className="py-1 text-[10px] uppercase tracking-[0.1em] text-ink-mute">状態</th>
                              <th className="py-1 text-right text-[10px] uppercase tracking-[0.1em] text-ink-mute">取得</th>
                              <th className="py-1 text-right text-[10px] uppercase tracking-[0.1em] text-ink-mute">保存</th>
                            </tr>
                          </thead>
                          <tbody>
                            {job.devices.map((device) => (
                              <tr key={device.serialNumber}>
                                <td className="py-1 text-[11.5px]">
                                  {device.deviceName}
                                  {device.errorMessage && <p className="text-[10.5px] text-err">{device.errorMessage}</p>}
                                </td>
                                <td className="num py-1 text-[11px] text-ink-soft">{device.serialNumber}</td>
                                <td className="py-1 text-[11px] text-ink-soft">{STATUS_LABEL[device.status] ?? device.status}</td>
                                <td className="num py-1 text-right text-[11px]">{device.fetchedCount.toLocaleString('ja-JP')}</td>
                                <td className="num py-1 text-right text-[11px]">{device.savedCount.toLocaleString('ja-JP')}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {jobs.length === 0 && (
              <tr>
                <td colSpan={7} className="px-5 py-12 text-center text-[12.5px] text-ink-mute">
                  取得履歴はありません。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}

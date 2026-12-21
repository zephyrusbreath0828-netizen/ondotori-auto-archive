/**
 * v1.6.0: 保存データ画面
 *   タブ① バックアップCSV … 月次CSV（グループ名_機器名_yyyymm.csv）の一覧・ダウンロード・内容確認・保存結果の検証。
 *                          保存方式が「月次CSVへの継続統合」になったため、日次CSVの一覧は表示しない。
 *                          以前の方式でBoxに残っている日次CSVは自動削除せず、「旧日次CSV」として月次CSVとの照合だけができる。
 *   タブ② Excel解析     … 解析用Excelの生成・ダウンロード・Boxへ保存（月次CSVから生成）
 * 原本CSVの削除・編集機能は設けない。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiClientError } from '../lib/api';
import type {
  BoxStatusResponse,
  DataFilesResponse,
  DataLegacyCheckResponse,
  DataMonthlyFileView,
  DataPreviewResponse,
} from '../types';
import type { TabKey } from '../components/Tabs';
import { Notice } from '../components/Notice';
import { AnalysisExcelSection } from './BoxView';
import { formatEpochJst } from '../lib/format';

function messageOf(caught: unknown, fallback: string): string {
  return caught instanceof ApiClientError ? `${caught.message}${caught.hint ? `（${caught.hint}）` : ''}` : fallback;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function DataView({ onNavigate }: { onNavigate: (tab: TabKey) => void }) {
  const [tab, setTab] = useState<'csv' | 'excel'>('csv');
  const [box, setBox] = useState<BoxStatusResponse | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .boxStatus()
      .then((value) => {
        if (alive) setBox(value);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const boxConnected = box?.connection.state === 'connected';
  const folder = box?.connection.folder ?? null;

  return (
    <div className="space-y-4 pb-10">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink md:text-[24px]">保存データ</h1>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-mute">
          月次CSV（1機器・1か月につき1ファイル）の確認と、解析用Excelの作成を行います。原本のCSVは削除・編集しません（読み取り専用です）。
        </p>
      </div>

      <div role="tablist" aria-label="保存データの種類" className="flex gap-2">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'csv'}
          onClick={() => setTab('csv')}
          className={`min-h-[48px] flex-1 rounded-md border px-4 text-[14px] font-bold transition sm:flex-none sm:px-6 ${
            tab === 'csv' ? 'border-accent bg-white text-accent-dark shadow-card' : 'border-line bg-white/70 text-ink-soft hover:border-ink-mute/40'
          }`}
        >
          バックアップCSV
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'excel'}
          onClick={() => setTab('excel')}
          className={`min-h-[48px] flex-1 rounded-md border px-4 text-[14px] font-bold transition sm:flex-none sm:px-6 ${
            tab === 'excel' ? 'border-accent bg-white text-accent-dark shadow-card' : 'border-line bg-white/70 text-ink-soft hover:border-ink-mute/40'
          }`}
        >
          Excel解析
        </button>
      </div>

      {tab === 'csv' ? (
        <BackupCsvTab box={box} onGoSettings={() => onNavigate('settings')} />
      ) : (
        <AnalysisExcelSection boxConnected={boxConnected} folder={folder} />
      )}
    </div>
  );
}

/* ================================ タブ① バックアップCSV ================================ */

function BackupCsvTab({ box, onGoSettings }: { box: BoxStatusResponse | null; onGoSettings: () => void }) {
  const [data, setData] = useState<DataFilesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [serialFilter, setSerialFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState('all');
  const [preview, setPreview] = useState<DataPreviewResponse | null>(null);
  const [previewBusy, setPreviewBusy] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState<string | null>(null);
  const [legacyBusy, setLegacyBusy] = useState<string | null>(null);
  const [legacyResult, setLegacyResult] = useState<DataLegacyCheckResponse | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.dataFiles();
      setData(res);
      setError(null);
    } catch (caught) {
      setError(messageOf(caught, '保存データの一覧を取得できませんでした。'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openPreview = async (fileId: string) => {
    setPreviewBusy(fileId);
    setError(null);
    try {
      const res = await api.dataPreview('monthly', fileId);
      setPreview(res);
    } catch (caught) {
      setError(messageOf(caught, 'ファイルの内容を取得できませんでした。'));
    } finally {
      setPreviewBusy(null);
    }
  };

  /** 保存結果の検証: 月次CSVを再取得して、保存記録の件数・観測期間・チェックサムと照合する（作り直さない） */
  const verifyMonthly = async (row: DataMonthlyFileView) => {
    setVerifyBusy(row.fileId);
    setError(null);
    setNotice(null);
    try {
      const res = await api.analysisMonthly({
        serial: row.serial,
        year: Number(row.yyyymm.slice(0, 4)),
        months: [Number(row.yyyymm.slice(4, 6))],
      });
      const first = res.results[0];
      setNotice(first ? `${row.fileName}：${first.verified ? '確認済み' : '要確認'} — ${first.message}` : `${row.fileName}：${res.message}`);
      await load();
    } catch (caught) {
      setError(messageOf(caught, '保存結果を検証できませんでした。'));
    } finally {
      setVerifyBusy(null);
    }
  };

  /** 旧日次CSV（以前の方式で保存されたもの）と月次CSVの内容照合。削除はしない */
  const checkLegacy = async (serial: string, yyyymm: string) => {
    setLegacyBusy(`${serial}-${yyyymm}`);
    setError(null);
    setLegacyResult(null);
    try {
      const res = await api.dataLegacyCheck({ serial, yyyymm });
      setLegacyResult(res);
    } catch (caught) {
      setError(messageOf(caught, '旧日次CSVとの照合ができませんでした。'));
    } finally {
      setLegacyBusy(null);
    }
  };

  const monthly = useMemo(() => {
    const list = data?.monthly ?? [];
    return list.filter((m) => (serialFilter === 'all' || m.serial === serialFilter) && (yearFilter === 'all' || m.yyyymm.startsWith(yearFilter)));
  }, [data, serialFilter, yearFilter]);

  const legacyMonths = useMemo(() => {
    const list = data?.legacyDaily.months ?? [];
    return list.filter((m) => (serialFilter === 'all' || m.serial === serialFilter) && (yearFilter === 'all' || m.yyyymm.startsWith(yearFilter)));
  }, [data, serialFilter, yearFilter]);

  const years = useMemo(() => {
    const set = new Set<string>();
    for (const m of data?.monthly ?? []) set.add(m.yyyymm.slice(0, 4));
    for (const m of data?.legacyDaily.months ?? []) set.add(m.yyyymm.slice(0, 4));
    return [...set].sort().reverse();
  }, [data]);

  const deviceOptions = data?.devices ?? [];

  return (
    <div className="space-y-4">
      {error && (
        <Notice tone="error" title="保存データの操作を完了できませんでした">
          <p>{error}</p>
        </Notice>
      )}
      {notice && <Notice tone="success" title={notice} />}

      {box && !(box.connection.state === 'connected') && (
        <Notice tone="info" title="Boxに接続されていません">
          <p>
            保存データを確認するには、設定画面でBoxに接続してください。{' '}
            <button type="button" className="font-semibold text-accent underline underline-offset-2" onClick={onGoSettings}>
              設定画面を開く
            </button>
          </p>
        </Notice>
      )}

      <section className="card">
        <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
          <div>
            <h2 className="text-[13.5px] font-bold text-ink">月次CSV</h2>
            <p className="text-[11px] leading-relaxed text-ink-mute">
              1機器・1か月につき1つのCSV（<span className="font-mono">グループ名_機器名_yyyymm.csv</span>）です。毎日の取得データはこの月次CSVへ統合されます（日次CSVは作りません）。
            </p>
          </div>
          <button type="button" className="btn-secondary h-9 px-3 text-[12px]" disabled={loading} onClick={() => void load()}>
            {loading ? '読み込み中…' : '一覧を更新'}
          </button>
        </header>

        <div className="flex flex-wrap items-end gap-3 px-4 py-3 md:px-5">
          <div>
            <label className="label" htmlFor="data-serial">
              機器
            </label>
            <select id="data-serial" className="input mt-1 h-10 font-sans text-[13px]" value={serialFilter} onChange={(e) => setSerialFilter(e.target.value)}>
              <option value="all">すべての機器</option>
              {deviceOptions.map((d) => (
                <option key={d.serial} value={d.serial}>
                  {(d.groupName ? `${d.groupName} / ` : '') + d.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="data-year">
              年
            </label>
            <select id="data-year" className="input mt-1 h-10 font-sans text-[13px]" value={yearFilter} onChange={(e) => setYearFilter(e.target.value)}>
              <option value="all">すべての年</option>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}年
                </option>
              ))}
            </select>
          </div>
          <p className="ml-auto text-[11.5px] text-ink-mute">月次CSV {monthly.length}件</p>
        </div>
      </section>

      {/* 月次CSV（優先表示） */}
      <section className="card" aria-labelledby="monthly-csv-title">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
          <h2 id="monthly-csv-title" className="text-[13.5px] font-bold text-ink">月次CSVの一覧</h2>
          <span className="font-mono text-[10.5px] text-ink-mute">グループ名_機器名_yyyymm.csv</span>
        </header>
        {loading ? (
          <p className="px-4 py-8 text-center text-[12.5px] text-ink-mute">読み込み中…</p>
        ) : monthly.length === 0 ? (
          <p className="px-4 py-8 text-center text-[12.5px] text-ink-mute">条件に合う月次CSVはありません（ホームの月次バックアップで作成されます）。</p>
        ) : (
          <ul className="divide-y divide-line/70">
            {monthly.map((m) => (
              <li key={`${m.serial}-${m.yyyymm}`} className="px-4 py-3 md:px-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] text-ink-mute">{m.groupName || '未分類'}</p>
                    <p className="break-words text-[13.5px] font-bold text-ink">
                      {m.name}{' '}
                      <span className="ml-1 font-normal text-ink-soft">
                        {m.yyyymm.slice(0, 4)}年{Number(m.yyyymm.slice(4, 6))}月
                      </span>
                    </p>
                    <p className="break-all font-mono text-[11px] text-ink-soft">{m.fileName}</p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${
                      m.verified ? 'border-ok/30 bg-ok/[0.07] text-ok' : 'border-warn/30 bg-warn/[0.07] text-warn'
                    }`}
                  >
                    {m.verified ? '保存・確認済み' : '要確認'}
                  </span>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11.5px] sm:grid-cols-4">
                  <div>
                    <dt className="text-ink-mute">観測データ件数</dt>
                    <dd className="num text-ink">{m.rows.toLocaleString('ja-JP')} 件</dd>
                  </div>
                  <div>
                    <dt className="text-ink-mute">最終更新（統合）</dt>
                    <dd className="num text-ink">{formatEpochJst(m.updatedAt ?? m.verifiedAt ?? m.generatedAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-mute">観測データの日数</dt>
                    <dd className="num text-ink">
                      {m.daysCovered}日{m.missingDays > 0 ? `（データなし ${m.missingDays}日）` : ''}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-mute">サイズ / 版</dt>
                    <dd className="num text-ink">
                      {formatBytes(m.bytes)}
                      {typeof m.version === 'number' && m.version > 0 ? ` · 第${m.version}版` : ''}
                    </dd>
                  </div>
                </dl>
                {(m.corrections ?? 0) > 0 && (
                  <p className="mt-1 text-[11px] text-ink-soft">
                    訂正を {m.corrections} 件記録しています（変更履歴 <span className="font-mono">{m.fileName.replace(/\.csv$/, '_history.csv')}</span> に保持）。
                  </p>
                )}
                {m.missingDays > 0 && Array.isArray(m.missingDayList) && m.missingDayList.length > 0 && (
                  <p className="mt-1 text-[11px] text-warn">
                    観測データが無い日があります（データ取得できない期間の警告）：{m.missingDayList.join('、')}
                    {m.missingDays > m.missingDayList.length ? ` ほか${m.missingDays - m.missingDayList.length}日` : ''}
                  </p>
                )}
                {m.verifyError && <p className="mt-1 text-[11.5px] text-err">{m.verifyError}</p>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <a
                    href={api.dataFileUrl('monthly', m.fileId)}
                    className="inline-flex min-h-[40px] items-center rounded border border-line bg-white px-3 text-[12.5px] font-semibold text-ink hover:border-ink-mute/50"
                  >
                    ダウンロード
                  </a>
                  <button
                    type="button"
                    className="min-h-[40px] rounded border border-line bg-white px-3 text-[12.5px] font-semibold text-ink hover:border-ink-mute/50 disabled:opacity-40"
                    disabled={previewBusy !== null || verifyBusy !== null}
                    onClick={() => void openPreview(m.fileId)}
                  >
                    {previewBusy === m.fileId ? '読み込み中…' : '内容確認'}
                  </button>
                  <button
                    type="button"
                    className="min-h-[40px] rounded border border-line bg-white px-3 text-[12.5px] font-semibold text-ink hover:border-ink-mute/50 disabled:opacity-40"
                    disabled={previewBusy !== null || verifyBusy !== null}
                    onClick={() => void verifyMonthly(m)}
                  >
                    {verifyBusy === m.fileId ? '検証中…' : '保存結果の検証'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 内容確認（先頭20行） */}
      {preview && (
        <section className="card" aria-labelledby="preview-title">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
            <div>
              <h2 id="preview-title" className="text-[13.5px] font-bold text-ink">内容確認（月次CSV）</h2>
              <p className="break-all font-mono text-[11px] text-ink-soft">{preview.fileName}</p>
              <p className="text-[11px] text-ink-mute">
                全 {preview.totalRows.toLocaleString('ja-JP')} 行のうち先頭 {preview.shown} 行を表示 · {formatBytes(preview.bytes)}
              </p>
            </div>
            <button type="button" className="btn-ghost h-9 px-3 text-[12px]" onClick={() => setPreview(null)}>
              閉じる
            </button>
          </header>
          <div className="overflow-x-auto px-4 py-3 md:px-5">
            <table className="w-full min-w-[720px] text-left text-[11.5px]">
              <thead>
                <tr className="border-b border-line bg-paper/60">
                  {preview.header.map((h, i) => (
                    <th key={`${h}-${i}`} className="whitespace-nowrap px-2 py-1.5 font-semibold text-ink-soft">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row, ri) => (
                  <tr key={ri} className="border-b border-line/50">
                    {row.map((cell, ci) => (
                      <td key={ci} className="whitespace-nowrap px-2 py-1 font-mono text-ink-soft">
                        {cell === '' ? <span className="text-ink-mute">（空欄）</span> : cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 旧日次CSV（以前の方式で保存されたもの。自動削除しない） */}
      {data && data.legacyDaily.count > 0 && (
        <section className="card" aria-labelledby="legacy-title">
          <header className="border-b border-line px-4 py-3 md:px-5">
            <h2 id="legacy-title" className="text-[13.5px] font-bold text-ink">旧日次CSV（以前の方式で保存されたもの）</h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-ink-mute">
              保存方式を変える前に作られた日次CSVです。<strong className="font-semibold text-ink-soft">自動削除しません。</strong>
              月次CSVと照合して、内容がすべて月次CSVに含まれていることを確認してから、必要に応じてBoxで削除してください。
            </p>
          </header>
          <ul className="divide-y divide-line/70">
            {legacyMonths.map((l) => (
              <li key={`${l.serial}-${l.yyyymm}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 md:px-5">
                <div className="min-w-0">
                  <p className="text-[11px] text-ink-mute">{l.groupName || '未分類'}</p>
                  <p className="break-words text-[13px] font-bold text-ink">
                    {l.name} <span className="ml-1 font-normal text-ink-soft">{l.yyyymm.slice(0, 4)}年{Number(l.yyyymm.slice(4, 6))}月</span>
                  </p>
                  <p className="text-[11px] text-ink-mute">
                    日次CSV {l.files}ファイル · 観測データ {l.rows.toLocaleString('ja-JP')} 件（保持中）
                  </p>
                </div>
                <button
                  type="button"
                  className="min-h-[40px] rounded border border-line bg-white px-3 text-[12.5px] font-semibold text-ink hover:border-ink-mute/50 disabled:opacity-40"
                  disabled={legacyBusy !== null}
                  onClick={() => void checkLegacy(l.serial, l.yyyymm)}
                >
                  {legacyBusy === `${l.serial}-${l.yyyymm}` ? '照合中…' : '月次CSVと照合'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {legacyResult && (
        <section className="card" aria-labelledby="legacy-result-title">
          <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
            <div>
              <h2 id="legacy-result-title" className="text-[13.5px] font-bold text-ink">旧日次CSVとの照合結果</h2>
              <p className="text-[11px] text-ink-mute">
                {legacyResult.yyyymm.slice(0, 4)}年{Number(legacyResult.yyyymm.slice(4, 6))}月 · 月次CSV {legacyResult.monthly.fileName}（{legacyResult.monthly.rows.toLocaleString('ja-JP')}件）
              </p>
            </div>
            <span
              className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${
                legacyResult.clean ? 'border-ok/30 bg-ok/[0.07] text-ok' : 'border-warn/30 bg-warn/[0.07] text-warn'
              }`}
            >
              {legacyResult.clean ? '月次CSVにすべて含まれています' : '確認が必要'}
            </span>
          </header>
          <div className="px-4 py-3 md:px-5">
            <p className="text-[12.5px] leading-relaxed text-ink-soft">{legacyResult.message}</p>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11.5px] sm:grid-cols-4">
              <div>
                <dt className="text-ink-mute">一致した行</dt>
                <dd className="num text-ink">{legacyResult.matched.toLocaleString('ja-JP')} 件</dd>
              </div>
              <div>
                <dt className="text-ink-mute">月次CSVに無い行</dt>
                <dd className={`num ${legacyResult.onlyInLegacy > 0 ? 'text-err' : 'text-ink'}`}>{legacyResult.onlyInLegacy} 件</dd>
              </div>
              <div>
                <dt className="text-ink-mute">値の違い</dt>
                <dd className={`num ${legacyResult.valueDiff > 0 ? 'text-warn' : 'text-ink'}`}>{legacyResult.valueDiff} 件</dd>
              </div>
              <div>
                <dt className="text-ink-mute">旧日次CSVだけに無い行（月次CSVのみ）</dt>
                <dd className="num text-ink-mute">{legacyResult.onlyInMonthly} 件</dd>
              </div>
            </dl>
            {legacyResult.samples.length > 0 && (
              <table className="mt-3 w-full text-left text-[11.5px]">
                <thead>
                  <tr className="text-[10px] uppercase tracking-[0.08em] text-ink-mute">
                    <th className="py-1 pr-2 font-semibold">観測日時</th>
                    <th className="py-1 pr-2 font-semibold">チャンネル</th>
                    <th className="py-1 pr-2 font-semibold">旧日次CSV</th>
                    <th className="py-1 pr-2 font-semibold">月次CSV</th>
                    <th className="py-1 font-semibold">内容</th>
                  </tr>
                </thead>
                <tbody>
                  {legacyResult.samples.map((s, i) => (
                    <tr key={i} className="border-t border-line/50">
                      <td className="whitespace-nowrap py-1 pr-2 font-mono text-ink-soft">{s.observedAt}</td>
                      <td className="py-1 pr-2 text-ink-soft">{s.channel}</td>
                      <td className="py-1 pr-2 font-mono text-ink-soft">{s.legacyValue}</td>
                      <td className="py-1 pr-2 font-mono text-ink-soft">{s.monthlyValue || '（なし）'}</td>
                      <td className="py-1 text-ink-soft">{s.kind === 'only_legacy' ? '月次CSVに無い' : '値が違う'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {legacyResult.legacy.truncated && (
              <p className="mt-2 text-[11px] text-warn">旧日次CSVが多いため、先頭40ファイルだけを照合しました。</p>
            )}
            <p className="mt-2 text-[10.5px] leading-relaxed text-ink-mute">
              この照合は読み取りだけで、ファイルを削除・変更しません。削除が必要な場合は、Box上で対象ファイルを選んで利用者が明示的に操作してください。
            </p>
          </div>
        </section>
      )}

      <p className="text-[10.5px] leading-relaxed text-ink-mute">
        月次CSVは Box の保存先フォルダに置かれます。毎日の取得時に新しいバージョンとして保存され、更新前の内容は Box のファイル履歴に残ります。観測データが0件の日は月次CSVに空の行を作らず、欠測（0扱い）にもしません。
      </p>
    </div>
  );
}

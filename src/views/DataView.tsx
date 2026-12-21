/**
 * v1.5.0: 保存データ画面
 *   タブ① バックアップCSV … Boxに保存した日次原本CSV・月次CSVの一覧、ダウンロード、内容確認、保存結果の検証（読み取りのみ）
 *   タブ② Excel解析     … 解析用Excelの生成・ダウンロード・Boxへ保存（v1.4.0 の機能をそのまま配置）
 * 原本CSVの削除・編集機能は設けない。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiClientError } from '../lib/api';
import type {
  BoxStatusResponse,
  DataDailyFileView,
  DataFilesResponse,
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
          Boxに保存したバックアップCSVの確認と、解析用Excelの作成を行います。原本のCSVは削除・編集しません（読み取り専用です）。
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

  const openPreview = async (fileKind: 'daily' | 'monthly', fileId: string) => {
    setPreviewBusy(fileId);
    setError(null);
    try {
      const res = await api.dataPreview(fileKind, fileId);
      setPreview(res);
    } catch (caught) {
      setError(messageOf(caught, 'ファイルの内容を取得できませんでした。'));
    } finally {
      setPreviewBusy(null);
    }
  };

  /** 保存結果の検証: 月次CSVは月次CSVの再生成・照合（内容が同じなら再アップロードしない）、日次原本CSVは保存状態の照合を行う */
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
      setNotice(
        first
          ? `${row.fileName}：${first.verified ? '確認済み' : '要確認'} — ${first.message}`
          : `${row.fileName}：${res.message}`,
      );
      await load();
    } catch (caught) {
      setError(messageOf(caught, '保存結果を検証できませんでした。'));
    } finally {
      setVerifyBusy(null);
    }
  };

  const verifyDaily = async (row: DataDailyFileView) => {
    setVerifyBusy(row.fileId);
    setError(null);
    setNotice(null);
    try {
      const res = await api.backupVerify(row.date);
      const hit = res.results.find((r) => r.serial === row.serial && r.date === row.date);
      setNotice(
        hit
          ? `${hit.fileName || row.fileName}：${hit.ok ? '確認済み' : '要確認'} — ${hit.message}`
          : `${row.date} の保存状態を確認しました（一致 ${res.passed}件 / 不一致 ${res.failed}件）。`,
      );
      await load();
    } catch (caught) {
      setError(messageOf(caught, '保存結果を検証できませんでした。'));
    } finally {
      setVerifyBusy(null);
    }
  };

  const monthly = useMemo(() => {
    const list = data?.monthly ?? [];
    return list.filter((m) => (serialFilter === 'all' || m.serial === serialFilter) && (yearFilter === 'all' || m.yyyymm.startsWith(yearFilter)));
  }, [data, serialFilter, yearFilter]);
  const daily = useMemo(() => {
    const list = data?.daily ?? [];
    return list.filter((d) => (serialFilter === 'all' || d.serial === serialFilter) && (yearFilter === 'all' || d.date.startsWith(yearFilter)));
  }, [data, serialFilter, yearFilter]);

  const years = useMemo(() => {
    const set = new Set<string>();
    for (const m of data?.monthly ?? []) set.add(m.yyyymm.slice(0, 4));
    for (const d of data?.daily ?? []) set.add(d.date.slice(0, 4));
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
            <h2 className="text-[13.5px] font-bold text-ink">バックアップCSV</h2>
            <p className="text-[11px] text-ink-mute">月次CSV・日次原本CSVの一覧です。ダウンロード・内容確認・保存結果の検証ができます（削除・編集はできません）。</p>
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
          <p className="ml-auto text-[11.5px] text-ink-mute">
            月次CSV {monthly.length}件 · 日次原本CSV {daily.length}件
          </p>
        </div>
      </section>

      {/* 月次CSV */}
      <section className="card" aria-labelledby="monthly-csv-title">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
          <h2 id="monthly-csv-title" className="text-[13.5px] font-bold text-ink">月次CSV</h2>
          <span className="font-mono text-[10.5px] text-ink-mute">グループ名_機器名_yyyymm.csv</span>
        </header>
        {monthly.length === 0 ? (
          <p className="px-4 py-8 text-center text-[12.5px] text-ink-mute">条件に合う月次CSVはありません（ホームの月次バックアップで生成できます）。</p>
        ) : (
          <ul className="divide-y divide-line/70">
            {monthly.map((m) => (
              <li key={`${m.serial}-${m.yyyymm}`} className="px-4 py-3 md:px-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] text-ink-mute">{m.groupName || '未分類'}</p>
                    <p className="break-words text-[13.5px] font-bold text-ink">
                      {m.name} <span className="ml-1 font-normal text-ink-soft">{m.yyyymm.slice(0, 4)}年{Number(m.yyyymm.slice(4, 6))}月</span>
                    </p>
                    <p className="break-all font-mono text-[11px] text-ink-soft">{m.fileName}</p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${
                      m.verified ? 'border-ok/30 bg-ok/[0.07] text-ok' : 'border-warn/30 bg-warn/[0.07] text-warn'
                    }`}
                  >
                    {m.verified ? '確認済み' : '要確認'}
                  </span>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11.5px] sm:grid-cols-4">
                  <div>
                    <dt className="text-ink-mute">観測データ件数</dt>
                    <dd className="num text-ink">{m.rows.toLocaleString('ja-JP')} 件</dd>
                  </div>
                  <div>
                    <dt className="text-ink-mute">保存日時</dt>
                    <dd className="num text-ink">{formatEpochJst(m.verifiedAt ?? m.generatedAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-mute">データ日数</dt>
                    <dd className="num text-ink">{m.daysCovered}日（欠測日 {m.missingDays}日）</dd>
                  </div>
                  <div>
                    <dt className="text-ink-mute">サイズ</dt>
                    <dd className="num text-ink">{formatBytes(m.bytes)}</dd>
                  </div>
                </dl>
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
                    onClick={() => void openPreview('monthly', m.fileId)}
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
              <h2 id="preview-title" className="text-[13.5px] font-bold text-ink">内容確認（{preview.kind === 'monthly' ? '月次CSV' : '日次原本CSV'}）</h2>
              <p className="break-all font-mono text-[11px] text-ink-soft">{preview.fileName}</p>
              <p className="text-[11px] text-ink-mute">全 {preview.totalRows.toLocaleString('ja-JP')} 行のうち先頭 {preview.shown} 行を表示 · {formatBytes(preview.bytes)}</p>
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

      {/* 日次原本CSV */}
      <section className="card" aria-labelledby="daily-csv-title">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
          <h2 id="daily-csv-title" className="text-[13.5px] font-bold text-ink">日次原本CSV</h2>
          <span className="font-mono text-[10.5px] text-ink-mute">グループ名_機器名_yyyymmdd.csv</span>
        </header>
        {daily.length === 0 ? (
          <p className="px-4 py-8 text-center text-[12.5px] text-ink-mute">条件に合う日次原本CSVはありません。</p>
        ) : (
          <ul className="divide-y divide-line/70">
            {daily.map((d) => (
              <li key={`${d.serial}-${d.date}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 md:px-5">
                <div className="min-w-0">
                  <p className="text-[11px] text-ink-mute">{d.groupName || '未分類'}</p>
                  <p className="break-words text-[13px] font-bold text-ink">
                    {d.name} <span className="ml-1 font-normal text-ink-soft">{d.date}</span>
                  </p>
                  <p className="break-all font-mono text-[10.5px] text-ink-mute">{d.fileName}</p>
                  <p className="mt-0.5 text-[11px] text-ink-mute">
                    観測データ {d.rows.toLocaleString('ja-JP')} 件 · {formatBytes(d.bytes)} · 保存 {formatEpochJst(d.verifiedAt)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-[3px] text-[11px] font-semibold ${
                      d.verified ? 'border-ok/30 bg-ok/[0.07] text-ok' : 'border-warn/30 bg-warn/[0.07] text-warn'
                    }`}
                  >
                    {d.verified ? '確認済み' : '要確認'}
                  </span>
                  <a
                    href={api.dataFileUrl('daily', d.fileId)}
                    className="inline-flex min-h-[40px] items-center rounded border border-line bg-white px-3 text-[12.5px] font-semibold text-ink hover:border-ink-mute/50"
                  >
                    ダウンロード
                  </a>
                  <button
                    type="button"
                    className="min-h-[40px] rounded border border-line bg-white px-3 text-[12.5px] font-semibold text-ink hover:border-ink-mute/50 disabled:opacity-40"
                    disabled={previewBusy !== null || verifyBusy !== null}
                    onClick={() => void openPreview('daily', d.fileId)}
                  >
                    {previewBusy === d.fileId ? '読み込み中…' : '内容確認'}
                  </button>
                  <button
                    type="button"
                    className="min-h-[40px] rounded border border-line bg-white px-3 text-[12.5px] font-semibold text-ink hover:border-ink-mute/50 disabled:opacity-40"
                    disabled={previewBusy !== null || verifyBusy !== null}
                    onClick={() => void verifyDaily(d)}
                  >
                    {verifyBusy === d.fileId ? '検証中…' : '検証'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="text-[10.5px] leading-relaxed text-ink-mute">
        一覧は直近に保存・検証したファイルです（日次原本CSVは最大120件）。容量の大きいファイルのダウンロードはBoxの上限に満たない場合があります。
      </p>
    </div>
  );
}

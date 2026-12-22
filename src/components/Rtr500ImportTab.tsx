/**
 * v1.7.0: 機器管理「一括登録」タブ
 * CSVから親機・子機の情報をまとめて登録する。取り込み前にプレビューし、
 * 同じシリアル番号が既にあれば新規登録せず「統合候補」として表示する。
 * 確認後にだけ保存する（この画面では勝手に保存しない）。
 */
import { useState } from 'react';
import type { MonthlyDevice } from '../types';
import { api } from '../lib/api';
import { Notice } from './Notice';
import { downloadBlob } from '../lib/zip';
import { upsertDevice } from '../lib/deviceStore';
import {
  RTR500_CSV_TEMPLATE,
  buildImportPreview,
  findBaseModel,
  childModelId,
  childSeriesLabel,
  parseRtr500Csv,
  type ImportPreviewItem,
  type Rtr500ImportResultRow,
  type Rtr500UnitsResponse,
} from '../lib/rtr500';

interface Props {
  devices: MonthlyDevice[];
  units: Rtr500UnitsResponse | null;
  onDevices: (devices: MonthlyDevice[]) => void;
  onUnits: (units: Rtr500UnitsResponse) => void;
}

const BADGE = 'rounded border px-1.5 py-0.5 text-[11px]';

export function Rtr500ImportTab({ devices, units, onDevices, onUnits }: Props) {
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<ImportPreviewItem[] | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Rtr500ImportResultRow[] | null>(null);

  const buildPreview = (raw: string, name: string) => {
    setError(null);
    setInfo(null);
    setResults(null);
    setPreview(null);
    setWarnings([]);
    const parsed = parseRtr500Csv(raw);
    if (!parsed.ok) {
      setError(parsed.message);
      setText(raw);
      setFileName(name);
      return;
    }
    setText(raw);
    setFileName(name);
    setWarnings(parsed.warnings);
    setPreview(buildImportPreview(parsed.rows, devices, units));
    setInfo(`${parsed.message}内容を確認してから「この内容で登録する」を押してください。`);
  };

  const onFile = async (file: File) => {
    const raw = await file.text();
    buildPreview(raw, file.name);
  };

  const apply = async () => {
    if (!preview) return;
    const valid = preview.filter((item) => item.ok);
    if (valid.length === 0) {
      setError('取り込める行がありません。プレビューの「取り込み不可」の理由を確認してください。');
      return;
    }
    const okRows = valid.filter((item) => item.child.exists || item.base.exists).length;
    const message = `新規で登録する候補 ${valid.length - okRows}件、既存と統合する候補 ${okRows}件を保存します。\n既存の親機・子機の情報は上書きしません。よろしいですか？`;
    if (!window.confirm(message)) return;

    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const response = await api.rtr500Import(
        valid.map((item) => ({ line: item.line, ...item.row })),
      );
      onUnits(response.units);
      setResults(response.rows);

      // 子機（新規のものだけ）をこのブラウザの機器一覧へ追加する。既存の機器は変更しない
      let nextDevices = devices;
      let addedDevices = 0;
      for (const item of valid) {
        if (!item.child.newDevice) continue;
        const result = response.rows.find((row) => row.line === item.line);
        if (!result || result.action === 'error') continue;
        const baseSpec = findBaseModel(item.row.baseModel);
        const spec = childModelId(item.row.childModel);
        const upsert = upsertDevice(nextDevices, {
          serialNumber: item.row.childSerial,
          deviceName: item.row.deviceName || item.row.childSerial,
          model: spec,
          location: item.row.groupName,
          channelLabels: [],
          parents: baseSpec ? [{ serial: item.row.baseSerial, model: baseSpec.id }] : [],
          intervalMinutes: null,
          enabled: true,
          visibleByDefault: true,
          note: 'CSV一括登録',
        });
        if (upsert.ok) {
          nextDevices = upsert.devices;
          addedDevices += 1;
        }
      }
      if (addedDevices > 0) {
        onDevices(nextDevices);
      }
      const kept = response.rows.filter((row) => row.action === 'kept').length;
      const errors = response.rows.filter((row) => row.action === 'error').length;
      setInfo(
        `一括登録を保存しました。子機を新しく追加 ${addedDevices}台、既存の親機設定を維持 ${kept}件、取り込み不可 ${errors}件。` +
          '「機器一覧」タブで内容を確認し、取得診断を実行してください。',
      );
      setPreview(null);
      setText('');
      setFileName('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '一括登録の内容を保存できませんでした。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <Notice tone="info" title="CSV一括登録の手順">
        <ol className="ml-4 list-decimal space-y-0.5">
          <li>テンプレートを参考にCSVファイルを用意します（列: 親機型式・親機シリアル番号・子機型式・子機シリアル番号・グループ名・機器名・通信方式）。</li>
          <li>CSVファイルを選ぶ（または貼り付け）と、下にプレビューが表示されます。まだ保存されません。</li>
          <li>内容を確認して「この内容で登録する」を押すと保存されます。同じシリアル番号の既存情報は「統合候補」と表示され、上書きしません。</li>
        </ol>
      </Notice>

      {error && <Notice tone="error" title="エラー">{error}</Notice>}
      {info && <Notice tone="info" title="状況">{info}</Notice>}

      <section className="card px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <label className="btn-secondary h-9 cursor-pointer px-3 text-[12.5px] leading-9">
            CSVファイルを選ぶ
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void onFile(file);
                event.target.value = '';
              }}
            />
          </label>
          <button
            type="button"
            className="btn-ghost h-9 px-3 text-[12.5px]"
            onClick={() => downloadBlob('rtr500_template.csv', new Blob([`\uFEFF${RTR500_CSV_TEMPLATE}`], { type: 'text/csv' }))}
          >
            テンプレートを保存
          </button>
          {fileName && <span className="font-mono text-[11px] text-ink-mute">{fileName}</span>}
        </div>
        <label htmlFor="csv-text" className="label mt-3 block">CSVの内容（貼り付けでも可）</label>
        <textarea
          id="csv-text"
          className="input h-28 font-mono text-[11px] leading-relaxed"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={'親機型式,親機シリアル番号,子機型式,子機シリアル番号,グループ名,機器名,通信方式\nRTR500BW,58580001,RTR502B,52BA0001,神山,給液タンクA,HTTPS'}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary h-9 px-3 text-[12.5px]" onClick={() => buildPreview(text, fileName || '貼り付けた内容')} disabled={busy || !text.trim()}>
            プレビューを表示
          </button>
          {preview && (
            <button type="button" className="btn-secondary h-9 px-3 text-[12.5px]" onClick={() => { setPreview(null); setInfo(null); }} disabled={busy}>
              プレビューを閉じる
            </button>
          )}
        </div>
        {warnings.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-[11px] text-warn">
            {warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        )}
      </section>

      {preview && (
        <section className="card overflow-x-auto px-0" aria-label="取り込み前のプレビュー">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
            <h2 className="text-[13px] font-bold tracking-tight text-ink">
              取り込み前のプレビュー <span className="num text-[12px] text-ink-mute">{preview.length}行</span>
            </h2>
            <button type="button" className="btn-primary h-9 px-3 text-[12.5px]" onClick={() => void apply()} disabled={busy || preview.filter((item) => item.ok).length === 0}>
              {busy ? '保存しています…' : `この内容で登録する（${preview.filter((item) => item.ok).length}行）`}
            </button>
          </header>
          <table className="w-full min-w-[1040px] text-left">
            <thead>
              <tr className="border-b border-line bg-paper/60">
                <th className="px-4 py-2 text-[10.5px] font-semibold text-ink-mute">行</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold text-ink-mute">判定</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold text-ink-mute">親機（型式／シリアル）</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold text-ink-mute">子機（型式／シリアル）</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold text-ink-mute">グループ名</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold text-ink-mute">機器名</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold text-ink-mute">通信方式</th>
                <th className="px-4 py-2 text-[10.5px] font-semibold text-ink-mute">備考</th>
              </tr>
            </thead>
            <tbody>
              {preview.map((item) => (
                <tr key={`${item.line}-${item.row.childSerial}`} className="border-b border-line/60 align-top last:border-0">
                  <td className="num px-4 py-2 font-mono text-[11px] text-ink-mute">{item.line}</td>
                  <td className="px-3 py-2">
                    {!item.ok ? (
                      <span className={`${BADGE} border-err/30 bg-err/[0.06] text-err`}>取り込み不可</span>
                    ) : item.merge ? (
                      <span className={`${BADGE} border-warn/30 bg-warn/[0.06] text-warn`}>統合候補</span>
                    ) : (
                      <span className={`${BADGE} border-ok/30 bg-ok/[0.07] text-ok`}>新規登録</span>
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-ink-soft">{item.row.baseModel}／{item.row.baseSerial}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-ink-soft">
                    {item.row.childModel}／{item.row.childSerial}
                    <p className="font-sans text-[10px] text-ink-mute">{childSeriesLabel(childModelId(item.row.childModel))}</p>
                  </td>
                  <td className="px-3 py-2 text-[11.5px] text-ink-soft">{item.row.groupName || '—'}</td>
                  <td className="px-3 py-2 text-[11.5px] text-ink-soft">{item.row.deviceName || '—'}</td>
                  <td className="px-3 py-2 text-[11.5px] text-ink-soft">{item.row.method === 'https' ? 'HTTPS' : item.row.method === 'ftp' ? 'FTP' : '不明'}</td>
                  <td className="px-4 py-2 text-[10.5px] leading-snug text-ink-mute">
                    {item.problems.length > 0 && <ul className="list-disc pl-3 text-err">{item.problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>}
                    {item.problems.length === 0 && (
                      <ul className="list-disc pl-3">
                        {item.base.exists ? <li>親機 {item.base.serial} は登録済み（統合）</li> : <li>親機 {item.base.serial} を新規登録</li>}
                        {item.child.newDevice ? (
                          <li>子機を新規追加</li>
                        ) : (
                          <li>
                            子機は登録済み{item.child.linkedBaseSerial ? `（現在の親機: ${item.child.linkedBaseSerial}${item.child.linkedToSameBase ? '・同じ' : '・維持'}）` : '（親機未設定）'}
                          </li>
                        )}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {results && (
        <section className="card overflow-x-auto" aria-label="一括登録の結果">
          <header className="border-b border-line px-5 py-3">
            <h2 className="text-[13px] font-bold tracking-tight text-ink">一括登録の結果</h2>
          </header>
          <table className="w-full min-w-[720px] text-left">
            <thead>
              <tr className="border-b border-line bg-paper/60">
                <th className="px-4 py-2 text-[10.5px] font-semibold text-ink-mute">行</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold text-ink-mute">子機シリアル</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold text-ink-mute">結果</th>
                <th className="px-4 py-2 text-[10.5px] font-semibold text-ink-mute">内容</th>
              </tr>
            </thead>
            <tbody>
              {results.map((row) => (
                <tr key={`${row.line}-${row.childSerial}`} className="border-b border-line/60 last:border-0">
                  <td className="num px-4 py-2 font-mono text-[11px] text-ink-mute">{row.line}</td>
                  <td className="num px-3 py-2 font-mono text-[11px] text-ink-soft">{row.childSerial}</td>
                  <td className="px-3 py-2 text-[11.5px] text-ink-soft">
                    {row.action === 'created' ? '新規登録' : row.action === 'merged' ? '統合' : row.action === 'kept' ? '維持' : '取込不可'}
                  </td>
                  <td className="px-4 py-2 text-[11.5px] text-ink-soft">{row.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

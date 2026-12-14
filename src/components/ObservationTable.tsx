import type { ObservationResult } from '../types';
import { deviceOffsetSeconds, formatUnixtime, isErrorValue } from '../lib/format';
import { Notice } from './Notice';

const VISIBLE_ROWS = 500;

const ERROR_VALUE_LABEL: Record<string, string> = {
  E0: '通信エラー',
  E1: 'センサー異常',
  E2: '測定範囲外（下）',
  E3: '測定範囲外（上）',
};

interface ObservationTableProps {
  result: ObservationResult | null;
  fallbackName: string;
  onDownload: () => void;
}

export function ObservationTable({ result, fallbackName, onDownload }: ObservationTableProps) {
  if (!result) {
    return (
      <section className="card mt-5">
        <header className="border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">03</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">観測データ</h2>
          </div>
        </header>
        <p className="px-5 py-8 text-center text-[12.5px] text-ink-mute">
          まだデータを取得していません。「観測データ取得」を押してください。
        </p>
      </section>
    );
  }

  const offset = deviceOffsetSeconds(result.timeDiff, result.dstFlg);
  const ch1 = result.channels.find((channel) => channel.num === '0');
  const ch2 = result.channels.find((channel) => channel.num === '1');
  const displayName = result.name || fallbackName || '（機器名称なし）';
  const hasErrorValues = result.rows.some(
    (row) => isErrorValue(row.ch1) || isErrorValue(row.ch2),
  );
  const visibleRows = result.rows.slice(0, VISIBLE_ROWS);
  const offsetLabel = `UTC${offset >= 0 ? '+' : '-'}${String(Math.abs(offset) / 3600)}`;

  return (
    <section className="card mt-5 overflow-hidden">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-line px-5 py-3.5">
        <div>
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">03</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">観測データ</h2>
          </div>
          <p className="mt-1 text-[12px] text-ink-soft">
            {displayName}
            <span className="mx-1.5 text-line">/</span>
            <span className="font-mono text-[11.5px]">{result.serial}</span>
            <span className="mx-1.5 text-line">/</span>
            <span className="font-mono text-[11.5px]">{result.model || '機種不明'}</span>
          </p>
        </div>
        <div className="flex items-center gap-3">
          <p className="text-right font-mono text-[11px] text-ink-mute">
            {result.rows.length.toLocaleString('ja-JP')} 件
            <span className="mx-1.5 text-line">|</span>
            {formatUnixtime(result.request.from, offset)} 〜 {formatUnixtime(result.request.to, offset)}
            <span className="mx-1.5 text-line">|</span>
            {offsetLabel}
          </p>
          <button
            type="button"
            className="btn-secondary h-9 px-3 text-[12px]"
            onClick={onDownload}
            disabled={result.rows.length === 0}
          >
            CSV
          </button>
        </div>
      </header>

      <div className="space-y-3 px-5 py-4">
        {result.rows.length === 0 && (
          <Notice tone="warning" title="指定期間に観測データがありません">
            期間を広げるか、機器がWebStorageへデータ送信できているか（機器の通信設定・電池残量）を確認してください。
          </Notice>
        )}

        {result.truncated && (
          <Notice tone="warning" title={`取得件数が上限（${result.request.limit.toLocaleString('ja-JP')}件）に達しました`}>
            期間を短く分割して取得してください。表示中のデータは期間内の新しい方から
            {result.request.limit.toLocaleString('ja-JP')}件です（日時昇順に並べ替えて表示）。
          </Notice>
        )}

        {result.rows.length > 0 && (
          <>
            <div className="max-h-[560px] overflow-auto rounded border border-line">
              <table className="w-full border-collapse text-[12.5px]">
                <thead className="sticky top-0 z-10 bg-paper">
                  <tr className="text-left">
                    <th className="whitespace-nowrap border-b border-line px-3 py-2 font-semibold text-ink-soft">
                      観測日時
                    </th>
                    <th className="whitespace-nowrap border-b border-line px-3 py-2 font-semibold text-ink-soft">
                      シリアル番号
                    </th>
                    <th className="border-b border-line px-3 py-2 font-semibold text-ink-soft">機器名称</th>
                    <th className="whitespace-nowrap border-b border-line px-3 py-2 text-right font-semibold text-ink-soft">
                      CH1 {ch1?.name || '温度'}
                      {ch1?.unit ? <span className="ml-1 font-mono text-[10px] text-ink-mute">[{ch1.unit}]</span> : null}
                    </th>
                    <th className="whitespace-nowrap border-b border-line px-3 py-2 text-right font-semibold text-ink-soft">
                      CH2 {ch2?.name || '温度'}
                      {ch2?.unit ? <span className="ml-1 font-mono text-[10px] text-ink-mute">[{ch2.unit}]</span> : null}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => (
                    <tr key={`${row.unixtime}-${row.dataId ?? ''}`} className="odd:bg-white even:bg-paper/40">
                      <td className="whitespace-nowrap border-b border-line/70 px-3 py-1.5 num text-ink">
                        {formatUnixtime(row.unixtime, offset)}
                      </td>
                      <td className="whitespace-nowrap border-b border-line/70 px-3 py-1.5 num text-ink-soft">
                        {result.serial}
                      </td>
                      <td className="border-b border-line/70 px-3 py-1.5 text-ink-soft">{displayName}</td>
                      <td
                        className={`border-b border-line/70 px-3 py-1.5 text-right num ${
                          isErrorValue(row.ch1) ? 'text-err' : 'text-ink'
                        }`}
                        title={isErrorValue(row.ch1) ? ERROR_VALUE_LABEL[row.ch1 ?? ''] : undefined}
                      >
                        {row.ch1 ?? '—'}
                      </td>
                      <td
                        className={`border-b border-line/70 px-3 py-1.5 text-right num ${
                          isErrorValue(row.ch2) ? 'text-err' : 'text-ink'
                        }`}
                        title={isErrorValue(row.ch2) ? ERROR_VALUE_LABEL[row.ch2 ?? ''] : undefined}
                      >
                        {row.ch2 ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-ink-mute">
              <p>
                日時の昇順で表示。{result.rows.length > VISIBLE_ROWS
                  ? `画面は先頭${VISIBLE_ROWS}件のみ表示（CSVは全件出力）。`
                  : '全件を表示しています。'}
              </p>
              <p className="font-mono">
                期間指定は「より新しい時刻／より古い時刻」の排他条件です（公式仕様）。
              </p>
            </div>

            {hasErrorValues && (
              <p className="rounded border border-line bg-paper/70 px-3 py-2 text-[10.5px] leading-relaxed text-ink-mute">
                赤色の値は測定エラーです：
                {Object.entries(ERROR_VALUE_LABEL)
                  .map(([code, label]) => `${code} ${label}`)
                  .join(' / ')}
                （公式ドキュメント「エラーコード一覧（記録データ内）」）
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}

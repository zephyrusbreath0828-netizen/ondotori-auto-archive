import type { MonthlyPoint } from '../lib/monthlyChunks';
import { fullTimeLabel } from './TimeSeriesChart';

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

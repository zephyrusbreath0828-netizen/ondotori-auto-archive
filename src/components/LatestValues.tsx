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

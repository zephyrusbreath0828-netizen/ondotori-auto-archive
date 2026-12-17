import { useMemo, useState } from 'react';
import type { MonthlyPoint } from '../lib/monthlyChunks';

/**
 * v1.1.2 観測データの時系列グラフ（外部ライブラリ不使用のSVG）
 *
 * - 機種に応じてチャンネル数が変わる（1〜8）
 * - 描画負荷を抑えるため、表示点数が多い場合だけ間引く（元データは変更しない）
 * - null（欠測・エラー値）は線を途切れさせる（0として描かない）
 */

export interface ChartChannel {
  label: string;
  unit: string;
}

const COLORS = ['#b8451d', '#1f7a4d', '#2a5d8f', '#9a6700', '#6b4c9a', '#b3261e', '#0f766e', '#7c5c2e'];

const W = 760;
const H = 300;
const PAD = { left: 58, right: 20, top: 16, bottom: 34 };
const MAX_RENDER_POINTS = 720;

const pad2 = (value: number): string => String(value).padStart(2, '0');

function clockLabel(unix: number, span: number): string {
  const date = new Date((unix + 9 * 3600) * 1000);
  if (span <= 3 * 86400) return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
  return `${pad2(date.getUTCMonth() + 1)}/${pad2(date.getUTCDate())}`;
}

export function fullTimeLabel(unix: number): string {
  const date = new Date((unix + 9 * 3600) * 1000);
  return `${date.getUTCFullYear()}/${pad2(date.getUTCMonth() + 1)}/${pad2(date.getUTCDate())} ${pad2(
    date.getUTCHours(),
  )}:${pad2(date.getUTCMinutes())}`;
}

export function downsamplePoints(points: MonthlyPoint[], max: number = MAX_RENDER_POINTS): MonthlyPoint[] {
  if (points.length <= max) return points;
  const stride = Math.ceil(points.length / max);
  const sampled: MonthlyPoint[] = [];
  for (let index = 0; index < points.length; index += stride) sampled.push(points[index]);
  const last = points[points.length - 1];
  if (sampled[sampled.length - 1] !== last) sampled.push(last);
  return sampled;
}

function toNumber(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return Number.NaN;
  const value = Number(raw);
  return Number.isFinite(value) ? value : Number.NaN;
}

function tickText(value: number, range: number): string {
  if (range >= 100) return value.toFixed(0);
  if (range >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

export function TimeSeriesChart({ points, channels }: { points: MonthlyPoint[]; channels: ChartChannel[] }) {
  const [hover, setHover] = useState<number | null>(null);

  const view = useMemo(() => {
    const data = downsamplePoints(points);
    if (data.length === 0 || channels.length === 0) return null;

    const t0 = data[0].t;
    const t1 = data[data.length - 1].t;
    const span = Math.max(1, t1 - t0);

    const seriesValues = channels.map((_, channelIndex) =>
      data.map((point) => toNumber(point.values[channelIndex])),
    );

    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const values of seriesValues) {
      for (const value of values) {
        if (Number.isFinite(value)) {
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    if (min === max) {
      min -= 1;
      max += 1;
    }
    const margin = (max - min) * 0.08;
    min -= margin;
    max += margin;

    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const x = (t: number): number => PAD.left + ((t - t0) / span) * plotW;
    const y = (value: number): number => PAD.top + (1 - (value - min) / (max - min)) * plotH;

    const paths = seriesValues.map((values) => {
      let path = '';
      let started = false;
      values.forEach((value, index) => {
        if (!Number.isFinite(value)) {
          started = false;
          return;
        }
        path += `${started ? 'L' : 'M'}${x(data[index].t).toFixed(1)},${y(value).toFixed(1)} `;
        started = true;
      });
      return path.trim();
    });

    const yTicks = Array.from({ length: 5 }, (_, index) => min + ((max - min) * index) / 4);
    const xTicks = Array.from({ length: 5 }, (_, index) => t0 + (span * index) / 4);

    return { data, t0, span, min, max, x, y, paths, yTicks, xTicks, plotW, seriesValues };
  }, [points, channels]);

  if (!view) {
    return <p className="py-10 text-center text-[12px] text-ink-mute">グラフ化できる数値データがありません。</p>;
  }

  const nearestIndex = (svgX: number): number => {
    let best = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    view.data.forEach((point, index) => {
      const distance = Math.abs(view.x(point.t) - svgX);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    });
    return best;
  };

  const handleMove = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    setHover(nearestIndex(ratio * W));
  };

  const hoverPoint = hover === null ? null : view.data[hover];
  const hoverLeft = hoverPoint ? Math.min(88, Math.max(12, (view.x(hoverPoint.t) / W) * 100)) : 0;
  const yRange = view.max - view.min;

  return (
    <div className="relative">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        {channels.map((channel, index) => (
          <span key={`${channel.label}-${index}`} className="flex items-center gap-1.5 text-[11px] text-ink-soft">
            <span className="h-[2px] w-4 rounded" style={{ backgroundColor: COLORS[index % COLORS.length] }} />
            {channel.label}
            {channel.unit ? ` (${channel.unit})` : ''}
          </span>
        ))}
        <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.12em] text-ink-mute">JST</span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full touch-none"
        role="img"
        aria-label="観測データの時系列グラフ"
        onMouseMove={handleMove}
        onMouseLeave={() => setHover(null)}
      >
        {view.yTicks.map((value, index) => {
          const yPos = view.y(value);
          return (
            <g key={`y-${index}`}>
              <line x1={PAD.left} x2={W - PAD.right} y1={yPos} y2={yPos} stroke="#e3ded3" strokeWidth={1} />
              <text x={PAD.left - 8} y={yPos + 3} textAnchor="end" fontSize={9.5} fill="#6f6a60">
                {tickText(value, yRange)}
              </text>
            </g>
          );
        })}

        {view.xTicks.map((value, index) => (
          <text
            key={`x-${index}`}
            x={view.x(value)}
            y={H - 12}
            textAnchor={index === 0 ? 'start' : index === view.xTicks.length - 1 ? 'end' : 'middle'}
            fontSize={9.5}
            fill="#6f6a60"
          >
            {clockLabel(value, view.span)}
          </text>
        ))}

        {view.paths.map((path, index) =>
          path ? (
            <path
              key={`line-${index}`}
              d={path}
              fill="none"
              stroke={COLORS[index % COLORS.length]}
              strokeWidth={1.6}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null,
        )}

        {hoverPoint && (
          <g pointerEvents="none">
            <line
              x1={view.x(hoverPoint.t)}
              x2={view.x(hoverPoint.t)}
              y1={PAD.top}
              y2={H - PAD.bottom}
              stroke="#15181a"
              strokeWidth={0.8}
              strokeDasharray="3 3"
              opacity={0.5}
            />
            {view.seriesValues.map((values, index) => {
              const value = values[hover as number];
              if (!Number.isFinite(value)) return null;
              return (
                <circle
                  key={`dot-${index}`}
                  cx={view.x(hoverPoint.t)}
                  cy={view.y(value)}
                  r={2.8}
                  fill={COLORS[index % COLORS.length]}
                  stroke="#ffffff"
                  strokeWidth={1}
                />
              );
            })}
          </g>
        )}
      </svg>

      {hoverPoint && (
        <div
          className="pointer-events-none absolute top-6 z-10 -translate-x-1/2 rounded border border-line bg-white/95 px-2.5 py-2 shadow-sm"
          style={{ left: `${hoverLeft}%` }}
        >
          <p className="num text-[10.5px] font-semibold text-ink">{fullTimeLabel(hoverPoint.t)}</p>
          <ul className="mt-1 space-y-0.5">
            {channels.map((channel, index) => {
              const value = hoverPoint.values[index];
              return (
                <li key={`tip-${index}`} className="flex items-center gap-1.5 text-[10.5px] text-ink-soft">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }} />
                  <span>{channel.label}</span>
                  <span className="num ml-auto pl-2 font-semibold text-ink">
                    {value === null || value === undefined || value === '' ? '—' : value}
                    {channel.unit ? ` ${channel.unit}` : ''}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

import type { DeviceStatusItem, MonthlyDevice } from '../types';
import { HEALTH_LABEL, HEALTH_TONE, judgeHealth, statusTimeLabel } from '../lib/deviceStatus';
import { SERIES, type SeriesId } from '../lib/models';
import { hasKnownParent } from '../lib/seriesResolve';

/**
 * v1.1.2 シリーズ選択とデバイス選択（ホーム画面用）
 *
 * - シリーズはプルダウン。選ぶとそのシリーズの機器だけを一覧に出す
 * - 機器名・シリアル番号・型番・設置場所で絞り込める
 * - 一覧には最終更新日時と通信状態（保存済みの確認結果）を表示する
 */

interface Props {
  /** 選択中シリーズの機器だけを渡す */
  devices: MonthlyDevice[];
  /** 全機器から数えたシリーズ別の台数 */
  counts: Record<SeriesId, number>;
  series: SeriesId;
  deviceId: string | null;
  search: string;
  statusMap: Record<string, DeviceStatusItem>;
  disabled: boolean;
  onSeriesChange: (series: SeriesId) => void;
  onSearchChange: (text: string) => void;
  onDeviceChange: (device: MonthlyDevice) => void;
}

export function DevicePicker({
  devices,
  counts,
  series,
  deviceId,
  search,
  statusMap,
  disabled,
  onSeriesChange,
  onSearchChange,
  onDeviceChange,
}: Props) {
  const keyword = search.trim().toUpperCase();
  const now = Math.floor(Date.now() / 1000);

  const visible = devices.filter((device) => {
    if (!keyword) return true;
    return [device.deviceName, device.serialNumber, device.model, device.location]
      .join(' ')
      .toUpperCase()
      .includes(keyword);
  });

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(180px,240px)_1fr]">
        <div>
          <label htmlFor="home-series" className="label">シリーズ</label>
          <select
            id="home-series"
            className="input px-2"
            value={series}
            onChange={(event) => onSeriesChange(event.target.value as SeriesId)}
            disabled={disabled}
          >
            {SERIES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}（{counts[item.id]}台）
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="home-search" className="label">機器名・シリアル番号で絞り込み</label>
          <input
            id="home-search"
            type="search"
            className="input px-2"
            value={search}
            placeholder="例: 給液タンク / 5234177C / TR-71wb"
            onChange={(event) => onSearchChange(event.target.value)}
            disabled={disabled}
          />
        </div>
      </div>

      <div className="overflow-hidden rounded border border-line bg-white">
        <ul className="max-h-[286px] divide-y divide-line/60 overflow-y-auto">
          {visible.map((device) => {
            const status = statusMap[device.serialNumber] ?? null;
            const verdict = judgeHealth(device, status, now);
            const isSelected = device.id === deviceId;
            const blocked = !device.enabled || device.role === 'base';
            const parentUnknown = device.role !== 'base' && !hasKnownParent(device, devices);
            return (
              <li key={device.id}>
                <button
                  type="button"
                  className={`flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition ${
                    isSelected ? 'bg-accent/[0.05]' : 'hover:bg-paper/70'
                  } ${blocked ? 'opacity-60' : ''}`}
                  onClick={() => onDeviceChange(device)}
                  disabled={disabled || blocked}
                  aria-pressed={isSelected}
                >
                  <span
                    className={`mt-[3px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                      isSelected ? 'border-accent bg-accent' : 'border-line bg-white'
                    }`}
                  >
                    {isSelected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className={`text-[12.5px] font-semibold ${isSelected ? 'text-accent' : 'text-ink'}`}>
                        {device.deviceName}
                      </span>
                      <span className="font-mono text-[10.5px] text-ink-mute">
                        {device.model}／{device.serialNumber}
                      </span>
                      {device.role === 'base' && (
                        <span className="rounded border border-line px-1 py-[1px] text-[9.5px] text-ink-mute">親機</span>
                      )}
                      {!device.enabled && (
                        <span className="rounded border border-line px-1 py-[1px] text-[9.5px] text-ink-mute">無効</span>
                      )}
                      {parentUnknown && (
                        <span className="rounded border border-warn/30 px-1 py-[1px] text-[9.5px] text-warn">
                          親機未設定
                        </span>
                      )}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-ink-mute">
                      <span>最終更新 {status ? statusTimeLabel(status.currentAt ?? status.recordAt) : '未確認'}</span>
                      {device.location && <span>{device.location}</span>}
                      {device.intervalMinutes !== null && <span>記録間隔 {device.intervalMinutes}分</span>}
                    </span>
                  </span>

                  <span
                    className={`mt-0.5 shrink-0 rounded-full border px-2 py-[2px] text-[10px] font-semibold ${
                      status ? HEALTH_TONE[verdict.health] : 'border-line bg-paper text-ink-mute'
                    }`}
                  >
                    {status ? HEALTH_LABEL[verdict.health] : '未確認'}
                  </span>
                </button>
              </li>
            );
          })}

          {visible.length === 0 && (
            <li className="px-4 py-8 text-center text-[12px] text-ink-mute">
              {keyword
                ? '条件に一致する機器がありません。検索語を変えてください。'
                : 'このシリーズに登録された機器がありません。「機器管理」から追加できます。'}
            </li>
          )}
        </ul>
      </div>

      <p className="text-[10.5px] leading-relaxed text-ink-mute">
        一覧の「最終更新」「通信状態」は、この端末で最後に確認した結果です。最新の状態は「接続確認・データ表示」で更新されます。
        親機（ベースユニット）は計測値を持たないため選択できません。
      </p>
    </div>
  );
}

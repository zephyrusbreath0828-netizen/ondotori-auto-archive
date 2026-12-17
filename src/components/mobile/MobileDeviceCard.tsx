import type { DeviceHealth, DiagnosisDataState, DiagnosisRecord, MonthlyDevice } from '../../types';
import { DATA_STATE_LABEL, DATA_STATE_TONE, seriesOfDevice } from '../../lib/diagnosis';
import { HEALTH_LABEL, statusTimeLabel } from '../../lib/deviceStatus';
import { isDefaultVisible, isStaleRecord } from '../../lib/deviceFilter';

/**
 * v1.1.5 モバイル版のデバイスカード
 *
 * カードには 選択チェック・機器名称・機種/シリアル・診断ボタン、
 * 通信状態・データ取得可否（色＋文字）、前回診断日時を表示する。
 * 表示している状態は保存済みの「前回診断結果」であり、現在の通信状態ではない。
 */

/** 通信状態の色（正常=緑 / 更新遅延=黄 / 通信エラー・停止疑い=赤 / 不明=グレー） */
const HEALTH_BADGE: Record<DeviceHealth, string> = {
  normal: 'border-ok/30 bg-ok/[0.08] text-ok',
  delayed: 'border-warn/35 bg-warn/[0.09] text-warn',
  error: 'border-err/30 bg-err/[0.07] text-err',
  stopped: 'border-err/50 bg-err/[0.12] text-err',
  unknown: 'border-line bg-paper text-ink-mute',
};

/** データ取得可否の色（取得可能=緑 / 過去データのみ=青 / 取得失敗=赤 / 未診断・未対応=グレー） */
const DATA_BADGE: Record<DiagnosisDataState, string> = {
  ok: DATA_STATE_TONE.ok,
  past: 'border-info/35 bg-info/[0.07] text-info',
  fail: DATA_STATE_TONE.fail,
  none: 'border-line bg-paper text-ink-mute',
  unsupported: 'border-line bg-paper text-ink-mute',
  unknown: 'border-line bg-paper text-ink-mute',
};

function StateBadge({ tone, label, title }: { tone: string; label: string; title?: string }) {
  return (
    <span
      title={title}
      className={`inline-flex max-w-full items-center rounded-full border px-2 py-[3px] text-[12px] font-semibold leading-tight ${tone}`}
    >
      {label}
    </span>
  );
}

export function MobileDeviceCard({
  device,
  all,
  record,
  selected,
  running,
  active,
  now,
  onToggle,
  onDiagnose,
}: {
  device: MonthlyDevice;
  all: MonthlyDevice[];
  record: DiagnosisRecord | null;
  selected: boolean;
  running: boolean;
  active: boolean;
  /** 鮮度判定に使う現在時刻（UNIX秒） */
  now: number;
  onToggle: (device: MonthlyDevice) => void;
  onDiagnose: (device: MonthlyDevice) => void;
}) {
  const stale = record ? isStaleRecord(record, now) : false;
  const health = record ? record.health : null;
  const data = record ? record.data : null;

  return (
    <article
      className={`rounded-xl border bg-white p-3 ${
        active ? 'border-accent shadow-card' : selected ? 'border-accent/50 ring-1 ring-accent/15' : 'border-line'
      }`}
    >
      <div className="flex items-start gap-2">
        <label className="-ml-1.5 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg">
          <input
            type="checkbox"
            aria-label={`${device.deviceName} を選択`}
            checked={selected}
            disabled={!device.enabled}
            title={device.enabled ? 'この機器を操作対象に選択' : '無効な機器は選択できません（機器管理で有効にできます）'}
            onChange={() => onToggle(device)}
            className="h-5 w-5 accent-accent"
          />
        </label>

        <div className="min-w-0 flex-1 pt-0.5">
          <p className="break-words text-[15px] font-bold leading-snug text-ink">
            {device.deviceName}
            {device.role === 'base' && (
              <span className="ml-1.5 align-middle rounded border border-line bg-paper px-1 py-[1px] text-[10px] font-normal text-ink-mute">
                親機
              </span>
            )}
            {!device.enabled && (
              <span className="ml-1.5 align-middle rounded border border-line bg-paper px-1 py-[1px] text-[10px] font-normal text-ink-mute">
                無効
              </span>
            )}
            {!isDefaultVisible(device) && (
              <span className="ml-1.5 align-middle rounded border border-warn/30 bg-warn/[0.06] px-1 py-[1px] text-[10px] font-normal text-warn">
                通常非表示
              </span>
            )}
          </p>
          <p className="mt-0.5 break-all font-mono text-[11.5px] leading-snug text-ink-mute">
            {device.model}／{device.serialNumber}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-ink-mute">
            {seriesOfDevice(device, all)}
            {device.location ? ` · ${device.location}` : ''}
          </p>
        </div>

        <button
          type="button"
          className="flex h-11 min-w-[64px] shrink-0 items-center justify-center rounded-lg border border-line bg-white px-3 text-[13px] font-semibold text-ink disabled:opacity-40"
          disabled={running || !device.enabled}
          title={device.enabled ? 'この機器だけを診断する' : '無効な機器は診断対象外です'}
          onClick={() => onDiagnose(device)}
        >
          {active ? '診断中…' : '診断'}
        </button>
      </div>

      <dl className="mt-2.5 space-y-2 border-t border-line/70 pt-2.5">
        <div className="flex items-center justify-between gap-3">
          <dt className="shrink-0 text-[12px] text-ink-mute">通信状態</dt>
          <dd className="min-w-0 text-right">
            <StateBadge
              tone={health ? HEALTH_BADGE[health] : 'border-line bg-paper text-ink-mute'}
              label={health ? HEALTH_LABEL[health] : '未診断'}
              title={record ? record.healthReason : 'まだ診断していません。'}
            />
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="shrink-0 text-[12px] text-ink-mute">データ取得可否</dt>
          <dd className="min-w-0 text-right">
            <StateBadge
              tone={data ? DATA_BADGE[data] : 'border-line bg-paper text-ink-mute'}
              label={data ? DATA_STATE_LABEL[data] : '未診断'}
              title={record ? record.dataMessage : 'まだ診断していません。'}
            />
          </dd>
        </div>
      </dl>

      {record && (record.healthReason || record.dataMessage) && (
        <p className="mt-2 line-clamp-2 break-words text-[11px] leading-relaxed text-ink-mute">
          {record.dataMessage || record.healthReason}
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-1">
        <p className="text-[11.5px] text-ink-soft">
          前回診断：
          <span className="num">{record ? statusTimeLabel(record.lastDiagnosedAt) : '未診断'}</span>
        </p>
        {stale && <p className="text-[10.5px] font-semibold text-warn">24時間以上前の結果</p>}
      </div>
      {active && <p className="mt-1 text-[11.5px] font-semibold text-accent">診断を実行しています…</p>}
    </article>
  );
}

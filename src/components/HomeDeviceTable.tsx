import type { DiagnosisRecord, MonthlyDevice } from '../types';
import { DATA_STATE_LABEL, DATA_STATE_TONE, seriesOfDevice } from '../lib/diagnosis';
import { HEALTH_LABEL, HEALTH_TONE, statusTimeLabel } from '../lib/deviceStatus';
import { isDefaultVisible, isStaleRecord } from '../lib/deviceFilter';

/**
 * v1.1.4 ホーム画面のデバイス一覧
 *
 * 表示するだけでAPIは呼ばない（保存済みの前回診断結果を表示する）。
 * 診断前（診断結果なし）でも全機器を一覧に表示し、状態は「未診断」と示す。
 * 選択チェックボックスは月次CSV・観測データ取得などの操作対象を選ぶためのもの。
 * フィルターで非表示になっても選択（チェック）は解除しない。
 */

function Badge({ tone, label, title }: { tone: string; label: string; title?: string }) {
  return (
    <span
      title={title}
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-[2px] text-[10.5px] font-semibold ${tone}`}
    >
      {label}
    </span>
  );
}

const UNDIAGNOSED_TONE = 'border-line bg-paper text-ink-mute';
const TH = 'px-2 py-2 text-[10.5px] font-semibold text-ink-mute';

export function HomeDeviceTable({
  devices,
  all,
  records,
  selectedIds,
  running,
  activeSerials,
  now,
  onToggle,
  onToggleAll,
  onDiagnose,
}: {
  devices: MonthlyDevice[];
  all: MonthlyDevice[];
  records: Record<string, DiagnosisRecord>;
  selectedIds: string[];
  running: boolean;
  activeSerials: string[];
  /** 診断結果の鮮度判定に使う現在時刻（UNIX秒） */
  now: number;
  onToggle: (device: MonthlyDevice) => void;
  onToggleAll: () => void;
  onDiagnose: (device: MonthlyDevice) => void;
}) {
  const selectableDevices = devices.filter((device) => device.enabled);
  const allSelected = selectableDevices.length > 0 && selectableDevices.every((device) => selectedIds.includes(device.id));

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[940px] border-collapse text-left align-top">
        <thead>
          <tr className="border-b border-line">
            <th className="w-8 px-2 py-2" aria-label="選択">
              <input
                type="checkbox"
                aria-label="表示中の機器をすべて選択"
                checked={allSelected}
                disabled={selectableDevices.length === 0}
                onChange={onToggleAll}
                title={allSelected ? '表示中の選択を解除' : '表示中の機器をすべて選択'}
              />
            </th>
            <th className={TH}>シリーズ</th>
            <th className={TH}>機器名称</th>
            <th className={TH}>型番</th>
            <th className={TH}>シリアル番号</th>
            <th className={TH}>通信状態</th>
            <th className={TH}>データ取得可否</th>
            <th className={TH}>最終診断日時</th>
            <th className={`${TH} text-right`}>個別診断</th>
          </tr>
        </thead>
        <tbody>
          {devices.map((device) => {
            const record = records[device.serialNumber] ?? null;
            const active = activeSerials.includes(device.serialNumber);
            const checked = selectedIds.includes(device.id);
            const stale = record ? isStaleRecord(record, now) : false;
            return (
              <tr
                key={device.id}
                className={`border-b border-line/60 align-top last:border-0 ${
                  active ? 'bg-accent/[0.04]' : checked ? 'bg-accent/[0.02]' : ''
                }`}
              >
                <td className="px-2 py-2.5">
                  <input
                    type="checkbox"
                    aria-label={`${device.deviceName} を選択`}
                    checked={checked}
                    disabled={!device.enabled}
                    title={device.enabled ? 'この機器を操作対象に選択' : '無効な機器は選択できません（機器管理で有効にできます）'}
                    onChange={() => onToggle(device)}
                  />
                </td>
                <td className="whitespace-nowrap px-2 py-2.5 text-[11px] text-ink-mute">
                  {seriesOfDevice(device, all)}
                </td>
                <td className="px-2 py-2.5">
                  <p className="text-[12px] font-semibold leading-tight text-ink">
                    {device.deviceName}
                    {device.role === 'base' && (
                      <span className="ml-1.5 rounded border border-line bg-paper px-1 py-[1px] text-[9.5px] font-normal text-ink-mute">
                        親機
                      </span>
                    )}
                    {!device.enabled && (
                      <span className="ml-1.5 rounded border border-line bg-paper px-1 py-[1px] text-[9.5px] font-normal text-ink-mute">
                        無効
                      </span>
                    )}
                    {!isDefaultVisible(device) && (
                      <span
                        className="ml-1.5 rounded border border-warn/30 bg-warn/[0.06] px-1 py-[1px] text-[9.5px] font-normal text-warn"
                        title="通常非表示の設定です。登録情報と診断履歴は保持されています（機器管理で変更できます）。"
                      >
                        通常非表示
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[10px] text-ink-mute">
                    {device.location || '設置場所未設定'}
                    {device.intervalMinutes !== null ? ` · 記録間隔 ${device.intervalMinutes}分` : ''}
                  </p>
                </td>
                <td className="whitespace-nowrap px-2 py-2.5 text-[11px] text-ink-soft">{device.model}</td>
                <td className="num whitespace-nowrap px-2 py-2.5 text-[11px] text-ink-soft">{device.serialNumber}</td>
                <td className="px-2 py-2.5">
                  <Badge
                    tone={record ? HEALTH_TONE[record.health] : UNDIAGNOSED_TONE}
                    label={record ? HEALTH_LABEL[record.health] : '未診断'}
                    title={
                      record
                        ? stale
                          ? `${record.healthReason}（診断日時が古いため参考値です。再診断してください）`
                          : record.healthReason
                        : 'まだ診断していません。'
                    }
                  />
                  {record?.healthReason && (
                    <p className="mt-1 line-clamp-2 max-w-[200px] text-[10px] leading-snug text-ink-mute" title={record.healthReason}>
                      {record.healthReason}
                    </p>
                  )}
                </td>
                <td className="px-2 py-2.5">
                  <Badge
                    tone={record ? DATA_STATE_TONE[record.data] : UNDIAGNOSED_TONE}
                    label={record ? DATA_STATE_LABEL[record.data] : '未診断'}
                    title={record?.dataMessage ?? 'まだ診断していません。'}
                  />
                  {record?.dataMessage && (
                    <p className="mt-1 line-clamp-2 max-w-[220px] text-[10px] leading-snug text-ink-mute" title={record.dataMessage}>
                      {record.dataMessage}
                    </p>
                  )}
                </td>
                <td className="whitespace-nowrap px-2 py-2.5">
                  {record ? (
                    <>
                      <p className="num text-[11px] text-ink-soft">{statusTimeLabel(record.lastDiagnosedAt)}</p>
                      <p className={`mt-0.5 text-[9.5px] ${stale ? 'font-semibold text-warn' : 'text-ink-mute'}`}>
                        {stale ? '24時間以上前の結果' : '前回診断結果'}
                      </p>
                    </>
                  ) : (
                    <p className="text-[11px] text-ink-mute">—</p>
                  )}
                </td>
                <td className="px-2 py-2.5 text-right">
                  <button
                    type="button"
                    className="btn-secondary h-7 whitespace-nowrap px-2 text-[11px]"
                    disabled={running || !device.enabled}
                    title={device.enabled ? 'この機器だけを診断する' : '無効な機器は診断対象外です'}
                    onClick={() => onDiagnose(device)}
                  >
                    {active ? '診断中…' : '診断'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

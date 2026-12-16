import type { DiagnosisRecord, MonthlyDevice } from '../types';
import {
  API_STATE_LABEL,
  API_STATE_TONE,
  DATA_STATE_LABEL,
  DATA_STATE_TONE,
  parentCompact,
  seriesOfDevice,
} from '../lib/diagnosis';
import { HEALTH_LABEL, HEALTH_TONE, statusTimeLabel } from '../lib/deviceStatus';

/**
 * v1.1.3 診断結果一覧
 * 一覧の表示ではAPIを呼ばない（保存済みの診断結果を表示するだけ）。
 */

function Badge({ tone, label }: { tone: string; label: string }) {
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-[2px] text-[10.5px] font-semibold ${tone}`}
    >
      {label}
    </span>
  );
}

function SubText({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="mt-1 line-clamp-2 max-w-[210px] text-[10px] leading-snug text-ink-mute" title={text}>
      {text}
    </p>
  );
}

const TH = 'px-2 py-2 text-[10.5px] font-semibold text-ink-mute';

export function DiagnosisTable({
  devices,
  all,
  records,
  running,
  activeSerials,
  onDiagnose,
}: {
  devices: MonthlyDevice[];
  all: MonthlyDevice[];
  records: Record<string, DiagnosisRecord>;
  running: boolean;
  activeSerials: string[];
  onDiagnose: (device: MonthlyDevice) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[760px] border-collapse text-left align-top">
        <thead>
          <tr className="border-b border-line">
            <th className={`${TH} hidden lg:table-cell`}>シリーズ</th>
            <th className={TH}>機器名</th>
            <th className={`${TH} hidden lg:table-cell`}>型番</th>
            <th className={TH}>シリアル番号</th>
            <th className={`${TH} hidden xl:table-cell`}>親機名</th>
            <th className={TH}>最終診断日時</th>
            <th className={TH}>API接続状態</th>
            <th className={TH}>通信状態</th>
            <th className={TH}>観測データ取得可否</th>
            <th className={`${TH} text-right`}>診断</th>
          </tr>
        </thead>
        <tbody>
          {devices.map((device) => {
            const record = records[device.serialNumber] ?? null;
            const active = activeSerials.includes(device.serialNumber);
            const api = record?.api ?? 'unknown';
            const health = record?.health ?? 'unknown';
            const data = record?.data ?? 'unknown';
            const seriesName = seriesOfDevice(device, all);
            const parent = parentCompact(device, all);

            return (
              <tr
                key={device.id}
                className={`border-b border-line/60 align-top last:border-0 ${active ? 'bg-accent/[0.04]' : ''}`}
              >
                <td className="hidden whitespace-nowrap px-2 py-2.5 text-[11px] text-ink-mute lg:table-cell">
                  {seriesName}
                </td>
                <td className="px-2 py-2.5">
                  <p className="text-[12px] font-semibold leading-tight text-ink">
                    {device.deviceName}
                    {!device.enabled && (
                      <span className="ml-1.5 rounded border border-line bg-paper px-1 py-[1px] text-[9.5px] font-normal text-ink-mute">
                        無効
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[10px] text-ink-mute lg:hidden">
                    {device.model}／{device.serialNumber}
                  </p>
                  {device.role === 'base' && (
                    <p className="mt-0.5 text-[10px] text-ink-mute">親機（計測値なし）</p>
                  )}
                </td>
                <td className="hidden whitespace-nowrap px-2 py-2.5 text-[11px] text-ink-soft lg:table-cell">
                  {device.model}
                </td>
                <td className="num whitespace-nowrap px-2 py-2.5 text-[11px] text-ink-soft">{device.serialNumber}</td>
                <td className="hidden max-w-[220px] px-2 py-2.5 text-[10.5px] leading-snug text-ink-mute xl:table-cell">
                  <span className="line-clamp-2" title={parent}>
                    {parent}
                  </span>
                </td>
                <td className="whitespace-nowrap px-2 py-2.5">
                  {record ? (
                    <>
                      <p className="num text-[11px] text-ink-soft">{statusTimeLabel(record.lastDiagnosedAt)}</p>
                      <p className="mt-0.5 text-[9.5px] text-ink-mute">前回診断結果</p>
                    </>
                  ) : (
                    <p className="text-[11px] text-ink-mute">—</p>
                  )}
                </td>
                <td className="px-2 py-2.5">
                  <Badge tone={API_STATE_TONE[api]} label={API_STATE_LABEL[api]} />
                  {record?.errorKind && (
                    <p className="mt-1 text-[9.5px] text-err" title={record.errorMessage ?? ''}>
                      {record.errorKind}
                    </p>
                  )}
                </td>
                <td className="px-2 py-2.5">
                  <Badge tone={record ? HEALTH_TONE[health] : HEALTH_TONE.unknown} label={HEALTH_LABEL[health]} />
                  <SubText text={record?.healthReason ?? 'まだ診断していません。'} />
                </td>
                <td className="px-2 py-2.5">
                  <Badge tone={DATA_STATE_TONE[data]} label={DATA_STATE_LABEL[data]} />
                  <SubText text={record?.dataMessage ?? 'まだ診断していません。'} />
                </td>
                <td className="px-2 py-2.5 text-right">
                  <button
                    type="button"
                    className="btn-secondary h-7 whitespace-nowrap px-2 text-[11px]"
                    disabled={running || !device.enabled}
                    title={device.enabled ? undefined : '無効な機器は診断対象外です'}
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

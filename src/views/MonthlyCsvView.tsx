import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DeviceMonthResult, DeviceStatusItem, MonthlyDevice, MonthlyStatus } from '../types';
import { api } from '../lib/api';
import {
  buildDeviceCsv,
  csvFileName,
  formatJst,
  mergeMonthlyPoints,
  monthRangeJst,
  planChunks,
  theoreticalCount,
  type MonthlyPoint,
} from '../lib/monthlyChunks';
import {
  loadDevices,
  loadStatusCache,
  mergeRegisteredDevices,
  monthLabel,
  parentLabel,
  saveStatusCache,
  yearOptions,
} from '../lib/deviceStore';
import { HEALTH_LABEL, HEALTH_TONE, judgeHealth, statusTimeLabel } from '../lib/deviceStatus';
import { SERIES, dataNoteOf, findModel, isDataSupported } from '../lib/models';
import { createZip, downloadBlob } from '../lib/zip';
import { downloadCsv } from '../lib/csv';
import { Notice } from '../components/Notice';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** レートリミット（/devices/current は 10回/120秒）に配慮した最短間隔 */
const REFRESH_COOLDOWN_MS = 20_000;
/** 1回の状態確認で指定できる台数（サーバー側 MAX_STATUS_SERIALS と揃える） */
const STATUS_BATCH = 10;
const STATUS_BATCH_GAP_MS = 1_500;

const STATUS_LABEL: Record<MonthlyStatus, string> = {
  ok: '成功',
  partial: '不完全',
  failed: '失敗',
};

const STATUS_TONE: Record<MonthlyStatus, string> = {
  ok: 'border-ok/30 bg-ok/[0.07] text-ok',
  partial: 'border-warn/30 bg-warn/[0.07] text-warn',
  failed: 'border-err/30 bg-err/[0.06] text-err',
};

/** 選択できる機器か（親機・無効・履歴取得対象外は選択不可） */
function selectable(device: MonthlyDevice): boolean {
  return device.enabled && device.role !== 'base' && isDataSupported(device.model);
}

function unselectableReason(device: MonthlyDevice): string {
  if (device.role === 'base') return '親機（ベースユニット）は計測値を持たないため、月次CSVの対象外です。';
  if (!device.enabled) return 'この機器は「無効」に設定されています（機器管理で有効にできます）。';
  if (!isDataSupported(device.model)) return dataNoteOf(device.model);
  return '';
}

export interface MonthlyCsvViewProps {
  /** ホーム画面から引き継いだシリアル番号（1台。v1.1.2 互換） */
  initialSerial?: string | null;
  /** ホーム画面で選択したシリアル番号（複数。v1.1.4） */
  initialSerials?: string[] | null;
  /** 引き継ぎを使い終えたことを親へ通知する */
  onInitialConsumed?: () => void;
}

export function MonthlyCsvView({
  initialSerial = null,
  initialSerials = null,
  onInitialConsumed,
}: MonthlyCsvViewProps = {}) {
  const now = new Date();
  const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const [devices, setDevices] = useState<MonthlyDevice[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [statusMap, setStatusMap] = useState<Record<string, DeviceStatusItem>>({});
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);

  const [year, setYear] = useState(previous.getFullYear());
  const [month, setMonth] = useState(previous.getMonth() + 1);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ device: string; index: number; total: number; rows: number } | null>(null);
  const [results, setResults] = useState<DeviceMonthResult[]>([]);
  const cancelRef = useRef(false);
  const lastRefreshRef = useRef(0);

  useEffect(() => {
    const stored = loadDevices();
    setDevices(stored);
    setSelected(stored.filter((device) => selectable(device)).map((device) => device.id));
    const cache = loadStatusCache();
    setStatusMap(cache.items);
    setCheckedAt(cache.checkedAt);
  }, []);

  /* v1.1.4: ホーム画面で選択した機器（複数可）を引き継ぐ（対象外は理由を添えて除外する） */
  const wantedSerials = useMemo(() => {
    if (initialSerials && initialSerials.length > 0) return initialSerials;
    if (initialSerial) return [initialSerial];
    return [];
  }, [initialSerial, initialSerials]);
  const wantedKey = wantedSerials.join(',');

  useEffect(() => {
    if (!wantedKey) return;
    if (devices.length === 0) return;
    const wanted = new Set(wantedKey.split(',').map((serial) => serial.trim().toUpperCase()));
    const matched = devices.filter((device) => wanted.has(device.serialNumber));
    const usable = matched.filter((device) => selectable(device));
    const skipped = matched.filter((device) => !selectable(device));
    const missing = wanted.size - matched.length;
    setSelected(usable.map((device) => device.id));
    const parts = [
      `ホーム画面で選択した ${usable.length} 台を対象にしました。年月を確認して「取得を実行」してください。`,
    ];
    if (skipped.length > 0) {
      parts.push(
        `対象外の ${skipped.length} 台（${skipped.map((device) => device.deviceName).join('・')}）は選択していません。`,
      );
    }
    if (missing > 0) parts.push(`機器一覧に見つからないシリアルが ${missing} 件あります。`);
    setInfo(parts.join(''));
    onInitialConsumed?.();
  }, [wantedKey, devices, onInitialConsumed]);

  const { start, end } = monthRangeJst(year, month);

  const selectedDevices = useMemo(
    () => devices.filter((device) => selected.includes(device.id) && selectable(device)),
    [devices, selected],
  );

  const selectableDevices = useMemo(() => devices.filter((device) => selectable(device)), [devices]);

  const grouped = useMemo(
    () =>
      SERIES.map((series) => ({
        ...series,
        devices: devices.filter((device) => device.series === series.id),
      })).filter((group) => group.devices.length > 0),
    [devices],
  );

  const toggle = (device: MonthlyDevice) => {
    if (!selectable(device)) return;
    setSelected((current) =>
      current.includes(device.id) ? current.filter((id) => id !== device.id) : [...current, device.id],
    );
  };

  const selectAll = () => setSelected(selectableDevices.map((device) => device.id));
  const clearSelection = () => setSelected([]);

  const refreshStatus = useCallback(
    async (serials: string[]) => {
      const unique = [...new Set(serials)];
      if (unique.length === 0) {
        setInfo('状態を確認する機器がありません。');
        return;
      }
      if (Date.now() - lastRefreshRef.current < REFRESH_COOLDOWN_MS) {
        setInfo('APIのレートリミット（10回/120秒）に配慮し、20秒以内の連続更新は行いません。少し待ってから実行してください。');
        return;
      }
      setStatusBusy(true);
      setError(null);
      try {
        const next: Record<string, DeviceStatusItem> = { ...statusMap };
        let latestCheckedAt = checkedAt;
        for (let index = 0; index < unique.length; index += STATUS_BATCH) {
          const batch = unique.slice(index, index + STATUS_BATCH);
          const result = await api.deviceStatus(batch);
          for (const item of result.items) next[item.serial] = item;
          latestCheckedAt = result.checkedAt;
          if (index + STATUS_BATCH < unique.length) await sleep(STATUS_BATCH_GAP_MS);
        }
        saveStatusCache(next, latestCheckedAt ?? Math.floor(Date.now() / 1000));
        setStatusMap(next);
        setCheckedAt(latestCheckedAt);
        lastRefreshRef.current = Date.now();
        setInfo(`${unique.length}台の状態を更新しました（${STATUS_BATCH}台ずつに分けて取得）。`);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : '状態の取得に失敗しました。');
      } finally {
        setStatusBusy(false);
      }
    },
    [statusMap, checkedAt],
  );

  const refreshRegistered = async () => {
    if (Date.now() - lastRefreshRef.current < REFRESH_COOLDOWN_MS) {
      setInfo('APIのレートリミット（10回/120秒）に配慮し、20秒以内の連続更新は行いません。少し待ってから実行してください。');
      return;
    }
    setStatusBusy(true);
    setError(null);
    try {
      const result = await api.registeredDevices();
      const merged = mergeRegisteredDevices(devices, result.devices);
      setDevices(merged.devices);
      lastRefreshRef.current = Date.now();
      setInfo(
        `WebStorage の登録機器 ${result.devices.length} 台を確認しました。新規 ${merged.added.length} 台を候補に追加し、${merged.updated} 台の関連付けを更新しました。`,
      );
    } catch (caught) {
      setError(
        `機器一覧を取得できませんでした（既存の候補はそのまま残しています）: ${
          caught instanceof Error ? caught.message : '不明なエラー'
        }`,
      );
    } finally {
      setStatusBusy(false);
    }
  };

  const fetchDevice = async (
    device: MonthlyDevice,
    targetYear: number,
    targetMonth: number,
  ): Promise<DeviceMonthResult> => {
    const range = monthRangeJst(targetYear, targetMonth);
    const plans = planChunks(range.start, range.end);
    const intervalSeconds = device.intervalMinutes === null ? null : Math.max(60, device.intervalMinutes * 60);
    const points: MonthlyPoint[] = [];
    let truncatedChunks = 0;

    for (const plan of plans) {
      if (cancelRef.current) throw new Error('取得を中止しました。');
      setProgress({ device: device.deviceName, index: plan.index + 1, total: plans.length, rows: points.length });

      const response = await api.monthlyChunk({ serial: device.serialNumber, from: plan.from, to: plan.to });
      if (!response.complete) truncatedChunks += 1;
      for (const row of response.rows) points.push({ t: row.t, values: row.values });

      if (plan.index < plans.length - 1) await sleep(3400);
    }

    const merged = mergeMonthlyPoints(points, range.start, range.end, intervalSeconds);
    const theoretical = intervalSeconds === null ? null : theoreticalCount(range.start, range.end, intervalSeconds);

    let status: MonthlyStatus = 'ok';
    let message = '';
    if (merged.points.length === 0) {
      status = 'failed';
      message = '観測データが0件でした。機器の記録設定とシリアル番号を確認してください。';
    } else if (truncatedChunks > 0) {
      status = 'partial';
      message = `APIの件数上限により ${truncatedChunks} 区間で取得が途中終了しました。実際の欠測とは別の理由です。`;
    } else if (intervalSeconds === null) {
      message = '記録間隔が未設定のため、欠測は算定していません。件数のみ参考にしてください。';
    } else if (merged.gaps.length > 0) {
      status = 'partial';
      message = `欠測が ${merged.gaps.length} か所（合計 ${merged.missing.toLocaleString('ja-JP')} 時点）あります。機器側の記録停止や通信断の可能性があります。`;
    }

    return {
      deviceId: device.id,
      serialNumber: device.serialNumber,
      deviceName: device.deviceName,
      model: device.model,
      year: targetYear,
      month: targetMonth,
      status,
      message,
      chunks: plans.length,
      truncatedChunks,
      records: merged.points.length,
      duplicates: merged.duplicates,
      missing: intervalSeconds === null ? null : merged.missing,
      theoretical,
      gapCount: intervalSeconds === null ? null : merged.gaps.length,
      errorValues: merged.errorValues,
      firstAt: merged.points.length > 0 ? merged.points[0].t : null,
      lastAt: merged.points.length > 0 ? merged.points[merged.points.length - 1].t : null,
      fileName: csvFileName(device.serialNumber, targetYear, targetMonth),
      csv:
        merged.points.length > 0
          ? buildDeviceCsv(
              {
                serialNumber: device.serialNumber,
                deviceName: device.deviceName,
                model: device.model,
                channels: device.channels.length > 0 ? device.channels : [{ label: 'CH1', unit: '' }],
              },
              merged.points,
            )
          : null,
    };
  };

  const runAll = async () => {
    if (selectedDevices.length === 0) {
      setError('取得する機器を1台以上選んでください（親機と取得対象外の機種は選択できません）。');
      return;
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    setResults([]);
    cancelRef.current = false;

    const collected: DeviceMonthResult[] = [];
    try {
      for (let index = 0; index < selectedDevices.length; index += 1) {
        if (cancelRef.current) break;
        const device = selectedDevices[index];
        try {
          collected.push(await fetchDevice(device, year, month));
        } catch (caught) {
          collected.push({
            deviceId: device.id,
            serialNumber: device.serialNumber,
            deviceName: device.deviceName,
            model: device.model,
            year,
            month,
            status: 'failed',
            message: caught instanceof Error ? caught.message : '取得に失敗しました。',
            chunks: 0,
            truncatedChunks: 0,
            records: 0,
            duplicates: 0,
            missing: null,
            theoretical: null,
            gapCount: null,
            errorValues: 0,
            firstAt: null,
            lastAt: null,
            fileName: csvFileName(device.serialNumber, year, month),
            csv: null,
          });
        }
        // 1台失敗しても、他の機器の取得結果は保持したまま次へ進む
        setResults([...collected]);
        if (index < selectedDevices.length - 1) await sleep(3400);
      }
      setInfo(`${collected.filter((item) => item.status === 'ok').length}台が完全に取得できました。`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const retryOne = async (result: DeviceMonthResult) => {
    const device = devices.find((item) => item.id === result.deviceId);
    if (!device) return;
    setBusy(true);
    setError(null);
    try {
      const next = await fetchDevice(device, result.year, result.month);
      setResults((current) => current.map((item) => (item.deviceId === result.deviceId ? next : item)));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '再実行に失敗しました。');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const downloadOne = (result: DeviceMonthResult) => {
    if (!result.csv) {
      setError('この機器は取得に失敗したため、CSVを作成できませんでした。');
      return;
    }
    if (
      result.status !== 'ok' &&
      !window.confirm('この機器のデータは不完全です（欠測または取得途中終了）。CSVをダウンロードしますか？')
    ) {
      return;
    }
    downloadCsv(result.fileName, result.csv);
  };

  const downloadZip = () => {
    const complete = results.filter((item) => item.status === 'ok' && item.csv);
    if (complete.length === 0) {
      setError('完全に取得できた機器がないため、一括ダウンロードできません。個別に再実行してください。');
      return;
    }
    const blob = createZip(complete.map((item) => ({ name: item.fileName, content: item.csv ?? '' })));
    downloadBlob(`ondotori_${year}_${String(month).padStart(2, '0')}.zip`, blob);
    if (complete.length < results.length) {
      setInfo(`完全に取得できた ${complete.length} 台分のみZIPに収録しました（不完全な機器は除外）。`);
    }
  };

  const nowSeconds = Math.floor(Date.now() / 1000);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">月次CSV出力</h1>
        <p className="mt-1 text-[12px] text-ink-mute">
          年と月を選び、シリーズ別の一覧から機器にチェックを入れるだけで、月次データを取得してCSVにします。
          シリアル番号を入力し直す必要はありません。機器情報はこのブラウザに保存されます。
        </p>
      </div>

      {error && <Notice tone="error" title="エラー">{error}</Notice>}
      {info && <Notice tone="info" title="状況">{info}</Notice>}

      <section className="card">
        <header className="border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">01</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">対象年月</h2>
          </div>
        </header>
        <div className="flex flex-wrap items-end gap-3 px-5 py-4">
          <div>
            <label htmlFor="csv-year" className="label">対象年</label>
            <select id="csv-year" className="input px-2" value={year} onChange={(event) => setYear(Number(event.target.value))}>
              {yearOptions(now).map((value) => (
                <option key={value} value={value}>{value}年</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="csv-month" className="label">対象月</label>
            <select id="csv-month" className="input px-2" value={month} onChange={(event) => setMonth(Number(event.target.value))}>
              {Array.from({ length: 12 }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>{value}月</option>
              ))}
            </select>
          </div>
          <p className="max-w-[520px] text-[11px] leading-relaxed text-ink-mute">
            {monthLabel(year, month)} の取得範囲は {formatJst(start)} 〜 {formatJst(end)}（日本時間）です。
          </p>
        </div>
      </section>

      <section className="card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">02</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">機器を選択（シリーズ別）</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={selectAll} disabled={busy}>
              全選択
            </button>
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={clearSelection} disabled={busy}>
              選択解除
            </button>
            <button
              type="button"
              className="btn-secondary h-8 px-2.5 text-[12px]"
              onClick={() => void refreshStatus(selectedDevices.map((device) => device.serialNumber))}
              disabled={statusBusy || busy}
            >
              {statusBusy ? '確認中…' : '選択機器の状態を更新'}
            </button>
            <button
              type="button"
              className="btn-secondary h-8 px-2.5 text-[12px]"
              onClick={() => void refreshRegistered()}
              disabled={statusBusy || busy}
            >
              登録機器一覧を更新
            </button>
          </div>
        </header>

        <div className="space-y-5 px-5 py-4">
          <p className="text-[11.5px] text-ink-mute">
            選択中 <strong className="text-ink">{selectedDevices.length}</strong> 台 / 取得可能 {selectableDevices.length} 台。
            機器名の行をクリックすると、その機器のシリアル番号が取得対象に設定されます。
            親機と、履歴データ取得の対象外機種（RTR500B／RTR-500 シリーズ）は選択できません。
          </p>

          {grouped.map((group) => (
            <div key={group.id} className="space-y-2">
              <div className="flex items-baseline gap-2 border-b border-line pb-1.5">
                <h3 className="text-[12px] font-bold tracking-tight text-ink">{group.label}</h3>
                <span className="font-mono text-[10.5px] text-ink-mute">
                  {group.devices.filter((device) => selectable(device)).length} / {group.devices.length} 台 取得可
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1020px] text-left">
                  <thead>
                    <tr className="border-b border-line">
                      <th className="w-8 py-2" aria-label="選択" />
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器名</th>
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">型番</th>
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル番号</th>
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">グループ</th>
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">親機名</th>
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">最終更新</th>
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">通信状態</th>
                      <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">取得対応</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.devices.map((device) => {
                      const status = statusMap[device.serialNumber];
                      const verdict = judgeHealth(device, status, nowSeconds);
                      const canSelect = selectable(device);
                      const isSelected = selected.includes(device.id) && canSelect;
                      return (
                        <tr
                          key={device.id}
                          className={`border-b border-line/60 last:border-0 align-top ${
                            isSelected ? 'bg-accent/[0.04]' : device.enabled ? '' : 'bg-paper/50'
                          }`}
                        >
                          <td className="py-2.5">
                            <input
                              type="checkbox"
                              aria-label={`${device.deviceName} を選択`}
                              checked={isSelected}
                              disabled={!canSelect || busy}
                              title={canSelect ? 'この機器を取得対象にする' : unselectableReason(device)}
                              onChange={() => toggle(device)}
                            />
                          </td>
                          <td className="py-2.5 text-[12.5px]">
                            <button
                              type="button"
                              className="text-left hover:underline disabled:no-underline"
                              onClick={() => toggle(device)}
                              disabled={!canSelect || busy}
                              title={canSelect ? 'クリックでシリアル番号を取得対象に設定' : unselectableReason(device)}
                            >
                              {device.deviceName}
                            </button>
                            {!device.enabled && <span className="ml-1.5 text-[10.5px] text-ink-mute">（無効）</span>}
                            {device.note && <p className="text-[10px] leading-snug text-ink-mute">{device.note}</p>}
                          </td>
                          <td className="py-2.5 text-[11.5px] text-ink-soft">{device.model}</td>
                          <td className="py-2.5 font-mono text-[11.5px] text-ink-soft">{device.serialNumber}</td>
                          <td className="py-2.5 text-[11.5px] text-ink-soft">{device.location || '—'}</td>
                          <td className="py-2.5 text-[11px] text-ink-soft">{parentLabel(device)}</td>
                          <td className="py-2.5 font-mono text-[11px] text-ink-soft">
                            {device.role === 'base' ? '—' : statusTimeLabel(status?.currentAt ?? null)}
                            {device.role !== 'base' && (
                              <span className="block text-[10px] text-ink-mute">
                                記録 {status?.recordSupported === false ? '取得対象外' : statusTimeLabel(status?.recordAt ?? null)}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5">
                            <span
                              title={verdict.reason}
                              className={`rounded border px-1.5 py-0.5 text-[11px] ${HEALTH_TONE[verdict.health]}`}
                            >
                              {HEALTH_LABEL[verdict.health]}
                            </span>
                            <p className="mt-0.5 max-w-[240px] text-[10.5px] leading-snug text-ink-mute">{verdict.reason}</p>
                          </td>
                          <td className="py-2.5 text-[11px]">
                            {canSelect ? (
                              <span className="text-ok">取得可</span>
                            ) : (
                              <span className="text-warn" title={unselectableReason(device)}>
                                {device.role === 'base' ? '親機' : '取得不可'}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}

          {grouped.length === 0 && (
            <p className="rounded border border-dashed border-line px-4 py-8 text-center text-[12.5px] text-ink-mute">
              機器がありません。「登録機器一覧を更新」で WebStorage から取得するか、機器管理で追加してください。
            </p>
          )}

          <p className="border-t border-line pt-3 text-[10.5px] leading-relaxed text-ink-mute">
            更新状況は「現在値の最終更新」（上段）と「記録データの最終日時」（下段）を別々に表示します。
            判定は記録間隔が設定されている機器のみ行い、未設定の機器は「状態不明」として時間差で断定しません。
            {checkedAt ? ` 最終確認: ${statusTimeLabel(checkedAt)}` : ' まだ状態を確認していません。'}
          </p>
        </div>
      </section>

      <section className="card">
        <header className="border-b border-line px-5 py-3.5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">03</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">取得の実行</h2>
          </div>
        </header>
        <div className="space-y-3 px-5 py-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-primary h-9 px-4 text-[12.5px]"
              disabled={busy || selectedDevices.length === 0}
              onClick={() => void runAll()}
            >
              {busy ? '取得中…' : '月次データを取得してCSVを作成'}
            </button>
            {busy && (
              <button type="button" className="btn-ghost h-9 px-3 text-[12px]" onClick={() => { cancelRef.current = true; }}>
                中止
              </button>
            )}
            <span className="text-[11.5px] text-ink-mute">対象 {selectedDevices.length} 台・1台あたり約20〜40秒</span>
          </div>

          <p className="text-[11px] leading-relaxed text-ink-mute">
            7日ごとに分割し、境界の取りこぼしを防ぐため前後1時間を重複取得してから重複を除去します。
            全機器を選んだ場合もAPIの利用制限を守り、機器ごとに順番に取得します。1台失敗しても他の機器の結果は保持します。
          </p>

          {progress && (
            <p className="text-[12px] text-ink-soft">
              {progress.device} を取得中… {progress.index} / {progress.total} 区間（累計 {progress.rows.toLocaleString('ja-JP')} 件）
            </p>
          )}
        </div>
      </section>

      {results.length > 0 && (
        <section className="card">
          <header className="flex flex-wrap items-end justify-between gap-2 border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">04</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">取得結果とダウンロード</h2>
            </div>
            <button type="button" className="btn-secondary h-8 px-2.5 text-[12px]" onClick={downloadZip}>
              全機器をまとめてZIPでダウンロード
            </button>
          </header>
          <div className="px-5 py-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left">
                <thead>
                  <tr className="border-b border-line">
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">結果</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">観測開始</th>
                    <th className="py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">観測終了</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">レコード</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">重複除去</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">欠測</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">理論値</th>
                    <th className="py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((result) => (
                    <tr key={result.deviceId} className="border-b border-line/60 last:border-0 align-top">
                      <td className="py-2.5 text-[12.5px]">
                        {result.deviceName}
                        <span className="ml-1.5 font-mono text-[10.5px] text-ink-mute">{result.model}</span>
                        <p className="font-mono text-[10.5px] text-ink-mute">{result.fileName}</p>
                        {result.message && <p className="mt-1 max-w-[320px] text-[11px] leading-relaxed text-ink-soft">{result.message}</p>}
                      </td>
                      <td className="py-2.5">
                        <span className={`rounded border px-1.5 py-0.5 text-[11px] ${STATUS_TONE[result.status]}`}>
                          {STATUS_LABEL[result.status]}
                        </span>
                      </td>
                      <td className="py-2.5 font-mono text-[11px] text-ink-soft">{formatJst(result.firstAt)}</td>
                      <td className="py-2.5 font-mono text-[11px] text-ink-soft">{formatJst(result.lastAt)}</td>
                      <td className="num py-2.5 text-right text-[12px]">{result.records.toLocaleString('ja-JP')}</td>
                      <td className="num py-2.5 text-right text-[12px]">{result.duplicates.toLocaleString('ja-JP')}</td>
                      <td className="num py-2.5 text-right text-[12px]">
                        {result.missing === null ? (
                          <span className="text-[11px] text-ink-mute" title="記録間隔が未設定のため欠測を算定していません">
                            算定不可
                          </span>
                        ) : (
                          <>
                            {result.missing.toLocaleString('ja-JP')}
                            {result.gapCount !== null && result.gapCount > 0 && (
                              <span className="ml-1 text-[10.5px] text-ink-mute">({result.gapCount}か所)</span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="num py-2.5 text-right text-[12px] text-ink-mute">
                        {result.theoretical === null ? '—' : result.theoretical.toLocaleString('ja-JP')}
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => downloadOne(result)} disabled={!result.csv}>
                          CSV
                        </button>
                        <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => void retryOne(result)} disabled={busy}>
                          再実行
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 border-t border-line pt-3 text-[10.5px] leading-relaxed text-ink-mute">
              理論値は「記録間隔 × 対象期間」から求めた件数です（10分・30日で4,320件、1分・30日で43,200件）。
              「欠測」は記録間隔が設定されている機器のみ算出し、未設定の機器は「算定不可」と表示します。
              APIの件数上限による途中終了（不完全）と、実際の欠測はメッセージで区別しています。
              取得できるのは機種ごとのチャンネル数までです（{findModel('TR-72wb')?.channels.length ?? 2}ch機種は温度・湿度の2列）。
            </p>
          </div>
        </section>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { DeviceStatusItem, MonthlyDevice } from '../types';
import { api } from '../lib/api';
import {
  devicesFromJson,
  devicesToJson,
  loadDevices,
  loadStatusCache,
  mergeRegisteredDevices,
  removeDevice,
  saveDevices,
  saveStatusCache,
  serialExists,
  setEnabled,
  upsertDevice,
  validateDevice,
} from '../lib/deviceStore';
import { HEALTH_LABEL, HEALTH_TONE, judgeHealth, statusTimeLabel } from '../lib/deviceStatus';
import { DEFAULT_MODEL, MODELS, isSupportedModel, modelNote } from '../lib/models';
import { downloadBlob } from '../lib/zip';
import { Notice } from '../components/Notice';
import { SupabaseDevices } from '../components/SupabaseDevices';

const REFRESH_COOLDOWN_MS = 20_000;

const INTERVAL_OPTIONS = [1, 2, 5, 10, 15, 30, 60];

interface FormState {
  id: string;
  deviceName: string;
  serialNumber: string;
  model: string;
  location: string;
  ch1Name: string;
  ch2Name: string;
  intervalChoice: string;
  customInterval: string;
  enabled: boolean;
}

const EMPTY_FORM: FormState = {
  id: '',
  deviceName: '',
  serialNumber: '',
  model: DEFAULT_MODEL,
  location: '',
  ch1Name: '気温',
  ch2Name: '水温',
  intervalChoice: '',
  customInterval: '10',
  enabled: true,
};

export function DevicesView({ supabaseReady = false }: { supabaseReady?: boolean }) {
  const [devices, setDevices] = useState<MonthlyDevice[]>([]);
  const [statusMap, setStatusMap] = useState<Record<string, DeviceStatusItem>>({});
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const lastRefreshRef = useRef(0);

  useEffect(() => {
    setDevices(loadDevices());
    const cache = loadStatusCache();
    setStatusMap(cache.items);
    setCheckedAt(cache.checkedAt);
  }, []);

  const editing = form.id !== '';

  const persist = (next: MonthlyDevice[]) => {
    setDevices(next);
    saveDevices(next);
  };

  const beginEdit = (device: MonthlyDevice) => {
    const interval = device.intervalMinutes;
    const isPreset = interval !== null && INTERVAL_OPTIONS.includes(interval);
    setForm({
      id: device.id,
      deviceName: device.deviceName,
      serialNumber: device.serialNumber,
      model: device.model,
      location: device.location,
      ch1Name: device.ch1Name,
      ch2Name: device.ch2Name,
      intervalChoice: interval === null ? '' : isPreset ? String(interval) : 'custom',
      customInterval: interval === null ? '10' : String(interval),
      enabled: device.enabled,
    });
    setFormError(null);
  };

  const save = () => {
    const intervalMinutes =
      form.intervalChoice === ''
        ? null
        : form.intervalChoice === 'custom'
          ? Number(form.customInterval)
          : Number(form.intervalChoice);

    const input = {
      id: form.id || undefined,
      serialNumber: form.serialNumber,
      deviceName: form.deviceName,
      model: form.model,
      location: form.location,
      ch1Name: form.ch1Name,
      ch2Name: form.ch2Name,
      intervalMinutes,
      enabled: form.enabled,
    };

    const problem = validateDevice(input, devices);
    if (problem) {
      setFormError(problem);
      return;
    }
    const result = upsertDevice(devices, input);
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    setDevices(result.devices);
    setForm(EMPTY_FORM);
    setFormError(null);
    setInfo(editing ? '機器情報を更新しました。' : '機器を追加しました。');
  };

  const remove = (device: MonthlyDevice) => {
    if (!window.confirm(`「${device.deviceName}」（${device.serialNumber}）を一覧から削除します。よろしいですか？`)) return;
    persist(removeDevice(devices, device.id));
    setInfo('機器を削除しました。');
  };

  const toggle = (device: MonthlyDevice) => {
    persist(setEnabled(devices, device.id, !device.enabled));
  };

  const refreshRegistered = async () => {
    if (Date.now() - lastRefreshRef.current < REFRESH_COOLDOWN_MS) {
      setInfo('APIのレートリミット（10回/120秒）に配慮し、20秒以内の連続更新は行いません。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.registeredDevices();
      const merged = mergeRegisteredDevices(devices, result.devices);
      setDevices(merged.devices);
      lastRefreshRef.current = Date.now();
      setInfo(
        `WebStorage の登録機器 ${result.devices.length} 台を確認しました。新規 ${merged.added.length} 台を追加${
          merged.added.length > 0 ? `（${merged.added.map((item) => item.serialNumber).join(', ')}）` : ''
        }。既存の機器名称・CH名称は上書きしていません。`,
      );
    } catch (caught) {
      setError(
        `機器一覧を取得できませんでした。既存の候補はそのまま残しています。${
          caught instanceof Error ? `（${caught.message}）` : ''
        }`,
      );
    } finally {
      setBusy(false);
    }
  };

  const refreshStatus = async (serials: string[]) => {
    if (serials.length === 0) {
      setInfo('状態を確認する機器がありません。');
      return;
    }
    if (Date.now() - lastRefreshRef.current < REFRESH_COOLDOWN_MS) {
      setInfo('APIのレートリミット（10回/120秒）に配慮し、20秒以内の連続更新は行いません。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.deviceStatus(serials.slice(0, 10));
      const next: Record<string, DeviceStatusItem> = { ...statusMap };
      for (const item of result.items) next[item.serial] = item;
      saveStatusCache(next, result.checkedAt);
      setStatusMap(next);
      setCheckedAt(result.checkedAt);
      lastRefreshRef.current = Date.now();
      setInfo(`${serials.length}台の稼働状態を更新しました。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '稼働状態の取得に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const exportJson = () => {
    downloadBlob('ondotori_devices.json', new Blob([devicesToJson(devices)], { type: 'application/json' }));
  };

  const importJson = async (file: File) => {
    const text = await file.text();
    const parsed = devicesFromJson(text);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    persist(parsed.devices);
    setInfo(`${parsed.devices.length}台の機器情報を読み込みました（このブラウザに保存）。`);
    setError(null);
  };

  const nowSeconds = Math.floor(Date.now() / 1000);
  const enabledCount = devices.filter((device) => device.enabled).length;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">機器管理</h1>
        <p className="mt-1 text-[12px] text-ink-mute">
          WebStorage に登録されている機器を、月次CSV出力の選択候補として管理します。シリアル番号が8文字の識別子です。
        </p>
      </div>

      <Notice tone="info" title="保存場所と保存範囲（データベース不使用）">
        この一覧は<strong>このブラウザの localStorage</strong>（キー <code className="font-mono">ondotori.monthlyDevices.v2</code>
        ）にだけ保存されます。サーバー・データベースには保存されず、
        <strong>別のPC・別のブラウザには自動で同期されません</strong>。
        端末を変えるときは「JSON保存」で書き出し、別の端末で「JSON読み込み」してください。
      </Notice>

      {error && <Notice tone="error" title="エラー">{error}</Notice>}
      {info && <Notice tone="info" title="状況">{info}</Notice>}

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary h-9 px-3 text-[12.5px]" onClick={() => void refreshRegistered()} disabled={busy}>
          機器一覧を更新（WebStorage）
        </button>
        <button
          type="button"
          className="btn-secondary h-9 px-3 text-[12.5px]"
          onClick={() => void refreshStatus(devices.map((device) => device.serialNumber))}
          disabled={busy}
        >
          稼働状態を更新
        </button>
        <button type="button" className="btn-ghost h-9 px-3 text-[12.5px]" onClick={exportJson} disabled={devices.length === 0}>
          JSON保存
        </button>
        <label className="btn-ghost h-9 cursor-pointer px-3 text-[12.5px] leading-9">
          JSON読み込み
          <input
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importJson(file);
              event.target.value = '';
            }}
          />
        </label>
        <span className="self-center font-mono text-[11px] text-ink-mute">
          {enabledCount} / {devices.length} 有効
          {checkedAt ? ` · 状態確認 ${statusTimeLabel(checkedAt)}` : ' · 状態未確認'}
        </span>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(320px,392px)_1fr]">
        <section className="card">
          <header className="border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">01</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">{editing ? '機器を編集' : '機器を追加'}</h2>
            </div>
          </header>
          <form
            className="space-y-3.5 px-5 py-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div>
              <label htmlFor="m-name" className="label">機器名称 <span className="text-accent">必須</span></label>
              <input
                id="m-name"
                className="input font-sans"
                placeholder="例: アッケシソ"
                value={form.deviceName}
                onChange={(event) => setForm({ ...form, deviceName: event.target.value })}
                maxLength={32}
                required
              />
            </div>
            <div>
              <label htmlFor="m-serial" className="label">シリアル番号 <span className="text-accent">必須</span></label>
              <input
                id="m-serial"
                className="input font-mono tracking-[0.08em]"
                placeholder="5234177B"
                value={form.serialNumber}
                onChange={(event) => setForm({ ...form, serialNumber: event.target.value.toUpperCase() })}
                maxLength={8}
                readOnly={editing}
                required
              />
              <p className="mt-1 text-[10.5px] text-ink-mute">
                8文字の英数字。重複登録はできません（編集中は変更不可）。
                {form.serialNumber && serialExists(devices, form.serialNumber, form.id || undefined) && (
                  <span className="ml-1 text-err">このシリアル番号は既に登録されています。</span>
                )}
              </p>
            </div>
            <div>
              <label htmlFor="m-model" className="label">機種</label>
              <select id="m-model" className="input px-2" value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })}>
                {MODELS.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label}{model.supported ? '' : '（未対応）'}
                  </option>
                ))}
              </select>
              <p className={`mt-1 text-[10.5px] ${isSupportedModel(form.model) ? 'text-ink-mute' : 'text-warn'}`}>
                {modelNote(form.model)}
              </p>
            </div>
            <div>
              <label htmlFor="m-loc" className="label">設置グループ／設置場所</label>
              <input
                id="m-loc"
                className="input font-sans"
                placeholder="例: 木沢"
                value={form.location}
                onChange={(event) => setForm({ ...form, location: event.target.value })}
                maxLength={32}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="m-ch1" className="label">CH1名称</label>
                <input id="m-ch1" className="input font-sans" value={form.ch1Name} onChange={(event) => setForm({ ...form, ch1Name: event.target.value })} maxLength={16} />
              </div>
              <div>
                <label htmlFor="m-ch2" className="label">CH2名称</label>
                <input id="m-ch2" className="input font-sans" value={form.ch2Name} onChange={(event) => setForm({ ...form, ch2Name: event.target.value })} maxLength={16} />
              </div>
            </div>
            <div>
              <label htmlFor="m-interval" className="label">記録間隔</label>
              <select
                id="m-interval"
                className="input px-2"
                value={form.intervalChoice}
                onChange={(event) => setForm({ ...form, intervalChoice: event.target.value })}
              >
                <option value="">未設定（わからない）</option>
                {INTERVAL_OPTIONS.map((value) => (
                  <option key={value} value={String(value)}>{value}分</option>
                ))}
                <option value="custom">その他（手入力）</option>
              </select>
              {form.intervalChoice === 'custom' && (
                <input
                  type="number"
                  min={1}
                  max={1440}
                  className="input num mt-2"
                  value={form.customInterval}
                  onChange={(event) => setForm({ ...form, customInterval: event.target.value })}
                  placeholder="分単位（例: 20）"
                />
              )}
              <p className="mt-1 text-[10.5px] leading-relaxed text-ink-mute">
                未設定の場合、欠測件数は算定しません（時間差だけで異常と断定しないため）。30日・10分間隔なら理論値は4,320件です。
              </p>
            </div>
            <label className="flex items-center gap-2 text-[12px] text-ink">
              <input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />
              有効（月次取得の選択候補に表示する）
            </label>

            {formError && <p className="text-[11.5px] text-err">{formError}</p>}

            <div className="flex gap-2 pt-1">
              <button type="submit" className="btn-primary flex-1" disabled={busy}>
                {editing ? '更新する' : '追加する'}
              </button>
              {editing && (
                <button type="button" className="btn-secondary" onClick={() => { setForm(EMPTY_FORM); setFormError(null); }} disabled={busy}>
                  取消
                </button>
              )}
            </div>
          </form>
        </section>

        <section className="card overflow-x-auto">
          <header className="border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">02</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">機器一覧</h2>
            </div>
          </header>
          <table className="w-full min-w-[960px] text-left">
            <thead>
              <tr className="border-b border-line bg-paper/60">
                <th className="px-4 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器名称</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機種</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">設置</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">CH1/CH2</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">間隔</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">最終更新</th>
                <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">更新状況</th>
                <th className="px-4 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => {
                const status = statusMap[device.serialNumber];
                const verdict = judgeHealth(device, status, nowSeconds);
                return (
                  <tr key={device.id} className={`border-b border-line/60 last:border-0 align-top ${device.enabled ? '' : 'bg-paper/40'}`}>
                    <td className="px-4 py-2.5 text-[12.5px]">
                      {device.deviceName}
                      {!device.enabled && <span className="ml-2 text-[10.5px] text-ink-mute">（無効）</span>}
                      {device.lastSyncAt && (
                        <p className="text-[10px] text-ink-mute">一覧同期 {statusTimeLabel(Date.parse(device.lastSyncAt) / 1000)}</p>
                      )}
                    </td>
                    <td className="num px-3 py-2.5 font-mono text-[11.5px] text-ink-soft">{device.serialNumber}</td>
                    <td className={`px-3 py-2.5 text-[11.5px] ${isSupportedModel(device.model) ? 'text-ink-soft' : 'text-warn'}`}>
                      {device.model}
                      {!isSupportedModel(device.model) && <p className="text-[10px]">取得対象外</p>}
                    </td>
                    <td className="px-3 py-2.5 text-[11.5px] text-ink-soft">{device.location || '—'}</td>
                    <td className="px-3 py-2.5 text-[11.5px] text-ink-soft">{device.ch1Name} / {device.ch2Name}</td>
                    <td className="num px-3 py-2.5 text-[11.5px] text-ink-soft">{device.intervalMinutes === null ? '未設定' : `${device.intervalMinutes}分`}</td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-ink-soft">
                      {statusTimeLabel(status?.currentAt ?? null)}
                      {status?.recordAt ? <span className="block text-[10px] text-ink-mute">記録 {statusTimeLabel(status.recordAt)}</span> : null}
                    </td>
                    <td className="px-3 py-2.5">
                      <span title={verdict.reason} className={`rounded border px-1.5 py-0.5 text-[11px] ${HEALTH_TONE[verdict.health]}`}>
                        {HEALTH_LABEL[verdict.health]}
                      </span>
                      <p className="mt-0.5 max-w-[220px] text-[10px] leading-snug text-ink-mute">{verdict.reason}</p>
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => beginEdit(device)} disabled={busy}>
                        編集
                      </button>
                      <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => toggle(device)} disabled={busy}>
                        {device.enabled ? '無効化' : '有効化'}
                      </button>
                      <button type="button" className="btn-ghost h-7 px-2 text-[11.5px] text-err" onClick={() => remove(device)} disabled={busy}>
                        削除
                      </button>
                    </td>
                  </tr>
                );
              })}
              {devices.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-5 py-10 text-center text-[12.5px] text-ink-mute">
                    まだ機器がありません。左のフォームから追加するか、「機器一覧を更新」で WebStorage から取得してください。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
      </div>

      <SupabaseDevices enabled={supabaseReady} />
    </div>
  );
}

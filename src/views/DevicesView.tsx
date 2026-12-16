import { useEffect, useRef, useState } from 'react';
import type { DeviceStatusItem, MonthlyDevice, ParentLink } from '../types';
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
  setVisibleByDefault,
  upsertDevice,
  validateDevice,
} from '../lib/deviceStore';
import { isDefaultVisible } from '../lib/deviceFilter';
import { seriesOfDevice } from '../lib/diagnosis';
import { HEALTH_LABEL, HEALTH_TONE, judgeHealth, statusTimeLabel } from '../lib/deviceStatus';
import {
  DEFAULT_MODEL,
  SERIES,
  dataNoteOf,
  defaultChannelsFor,
  findModel,
  isDataSupported,
  modelsBySeries,
} from '../lib/models';
import { downloadBlob } from '../lib/zip';
import { Notice } from '../components/Notice';
import { SupabaseDevices } from '../components/SupabaseDevices';

const REFRESH_COOLDOWN_MS = 20_000;
const STATUS_BATCH = 10;
const STATUS_BATCH_GAP_MS = 1_500;

const INTERVAL_OPTIONS = [1, 2, 5, 10, 15, 30, 60];

interface FormState {
  id: string;
  deviceName: string;
  serialNumber: string;
  model: string;
  location: string;
  channelLabels: string[];
  parents: ParentLink[];
  intervalChoice: string;
  customInterval: string;
  enabled: boolean;
  visibleByDefault: boolean;
  note: string;
}

const EMPTY_FORM: FormState = {
  id: '',
  deviceName: '',
  serialNumber: '',
  model: DEFAULT_MODEL,
  location: '',
  channelLabels: defaultChannelsFor(DEFAULT_MODEL).map((channel) => channel.label),
  parents: [],
  intervalChoice: '',
  customInterval: '10',
  enabled: true,
  visibleByDefault: true,
  note: '',
};

export function DevicesView({ supabaseReady = false }: { supabaseReady?: boolean }) {
  const [devices, setDevices] = useState<MonthlyDevice[]>([]);
  const [statusMap, setStatusMap] = useState<Record<string, DeviceStatusItem>>({});
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [parentPick, setParentPick] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const lastRefreshRef = useRef(0);
  /** モバイル版: 編集フォームをモーダル（画面下部）で開いているか */
  const [mobileFormOpen, setMobileFormOpen] = useState(false);

  useEffect(() => {
    setDevices(loadDevices());
    const cache = loadStatusCache();
    setStatusMap(cache.items);
    setCheckedAt(cache.checkedAt);
  }, []);

  const editing = form.id !== '';
  const formModel = findModel(form.model);
  const formRole = formModel?.role ?? 'logger';
  const baseDevices = devices.filter((device) => device.role === 'base' && device.serialNumber !== form.serialNumber);

  const persist = (next: MonthlyDevice[]) => {
    setDevices(next);
    saveDevices(next);
  };

  /** 1023px以下はモバイル扱い（編集はモーダルで開く） */
  const isNarrowLayout = () =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches;

  const closeMobileForm = () => {
    setMobileFormOpen(false);
    setForm(EMPTY_FORM);
    setFormError(null);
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
      channelLabels: device.channels.map((channel) => channel.label),
      parents: device.parents,
      intervalChoice: interval === null ? '' : isPreset ? String(interval) : 'custom',
      customInterval: interval === null ? '10' : String(interval),
      enabled: device.enabled,
      visibleByDefault: device.visibleByDefault !== false,
      note: device.note,
    });
    setParentPick('');
    setFormError(null);
    if (isNarrowLayout()) setMobileFormOpen(true);
  };

  const changeModel = (model: string) => {
    const spec = findModel(model);
    setForm({
      ...form,
      model,
      channelLabels: spec ? spec.channels.map((channel) => channel.label) : ['CH1'],
    });
  };

  const addParent = () => {
    const parent = devices.find((device) => device.id === parentPick);
    if (!parent) return;
    if (form.parents.some((item) => item.serial === parent.serialNumber)) {
      setFormError('同じ親機が既に追加されています。');
      return;
    }
    setForm({
      ...form,
      parents: [...form.parents, { serial: parent.serialNumber, model: parent.model }],
    });
    setParentPick('');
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
      channelLabels: form.channelLabels,
      parents: form.parents,
      intervalMinutes,
      enabled: form.enabled,
      visibleByDefault: form.visibleByDefault,
      note: form.note,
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
    setMobileFormOpen(false);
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
        }。既存の機器名称・CH表示名は上書きしていません。`,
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
    const unique = [...new Set(serials)];
    if (unique.length === 0) {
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
      const next: Record<string, DeviceStatusItem> = { ...statusMap };
      let latestCheckedAt = checkedAt;
      for (let index = 0; index < unique.length; index += STATUS_BATCH) {
        const batch = unique.slice(index, index + STATUS_BATCH);
        const result = await api.deviceStatus(batch);
        for (const item of result.items) next[item.serial] = item;
        latestCheckedAt = result.checkedAt;
        if (index + STATUS_BATCH < unique.length) {
          await new Promise((resolve) => setTimeout(resolve, STATUS_BATCH_GAP_MS));
        }
      }
      saveStatusCache(next, latestCheckedAt ?? Math.floor(Date.now() / 1000));
      setStatusMap(next);
      setCheckedAt(latestCheckedAt);
      lastRefreshRef.current = Date.now();
      setInfo(`${unique.length}台の状態を更新しました（${STATUS_BATCH}台ずつに分けて取得）。`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '状態の取得に失敗しました。');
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
  const hiddenCount = devices.filter((device) => !isDefaultVisible(device)).length;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">機器管理</h1>
        <p className="mt-1 text-[12px] text-ink-mute">
          TR7・RTR500B・RTR-500 シリーズの機器を、月次CSV出力の選択候補として管理します。
          シリアル番号が8文字の識別子で、同じシリアル番号は1台として扱います（親機の関連付けは複数保持できます）。
        </p>
      </div>

      <Notice tone="info" title="保存場所と保存範囲（データベース不使用）">
        この一覧は<strong>このブラウザの localStorage</strong>（キー <code className="font-mono">ondotori.monthlyDevices.v3</code>
        ）にだけ保存されます。サーバー・データベースには保存されず、
        <strong>別のPC・別のブラウザには自動で同期されません</strong>。
        端末を変えるときは「JSON保存」で書き出し、別の端末で「JSON読み込み」してください。
      </Notice>

      {error && <Notice tone="error" title="エラー">{error}</Notice>}
      {info && <Notice tone="info" title="状況">{info}</Notice>}

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary h-9 px-3 text-[12.5px]" onClick={() => void refreshRegistered()} disabled={busy}>
          登録機器一覧を更新（WebStorage）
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
          {enabledCount} / {devices.length} 有効 · 通常非表示 {hiddenCount} 台
          {checkedAt ? ` · 状態確認 ${statusTimeLabel(checkedAt)}` : ' · 状態未確認'}
        </span>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(320px,400px)_1fr]">
        {mobileFormOpen && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="編集画面を閉じる"
            className="fixed inset-0 z-40 cursor-default bg-ink/45 lg:hidden"
            onClick={closeMobileForm}
          />
        )}
        <section
          className={`card ${
            mobileFormOpen
              ? 'fixed inset-x-0 bottom-0 z-50 max-h-[92vh] overflow-y-auto rounded-t-2xl shadow-2xl'
              : 'hidden'
          } lg:relative lg:inset-auto lg:bottom-auto lg:z-auto lg:block lg:max-h-none lg:overflow-visible lg:rounded-md lg:shadow-card`}
          style={mobileFormOpen ? { paddingBottom: 'env(safe-area-inset-bottom)' } : undefined}
          aria-label={editing ? '機器を編集' : '機器を追加'}
        >
          <header className="flex items-center justify-between gap-2 border-b border-line px-5 py-3.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-[10px] font-bold text-accent">01</span>
              <h2 className="text-[13px] font-bold tracking-tight text-ink">{editing ? '機器を編集' : '機器を追加'}</h2>
            </div>
            {mobileFormOpen && (
              <button
                type="button"
                className="flex h-11 w-11 items-center justify-center rounded-lg text-ink-soft lg:hidden"
                aria-label="編集画面を閉じる"
                onClick={closeMobileForm}
              >
                <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                  <path d="M5 5l10 10" />
                  <path d="M15 5L5 15" />
                </svg>
              </button>
            )}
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
              <label htmlFor="m-model" className="label">機種（シリーズ別）</label>
              <select id="m-model" className="input px-2" value={form.model} onChange={(event) => changeModel(event.target.value)}>
                {modelsBySeries().map((group) => (
                  <optgroup key={group.id} label={group.label}>
                    {group.models.map((model) => (
                      <option key={model.id} value={model.id}>{model.label}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <p className={`mt-1 text-[10.5px] leading-relaxed ${isDataSupported(form.model) ? 'text-ink-mute' : 'text-warn'}`}>
                {dataNoteOf(form.model)}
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

            {formRole !== 'base' && (
              <div>
                <span className="label">測定項目の表示名（編集できます）</span>
                <div className="space-y-2">
                  {form.channelLabels.map((label, index) => (
                    <div key={`ch-${index}`} className="flex items-center gap-2">
                      <span className="w-10 shrink-0 font-mono text-[11px] text-ink-mute">CH{index + 1}</span>
                      <input
                        className="input font-sans"
                        value={label}
                        maxLength={16}
                        aria-label={`CH${index + 1}の表示名`}
                        onChange={(event) => {
                          const next = [...form.channelLabels];
                          next[index] = event.target.value;
                          setForm({ ...form, channelLabels: next });
                        }}
                      />
                      <span className="w-14 shrink-0 text-[11px] text-ink-mute">
                        {defaultChannelsFor(form.model)[index]?.unit || '—'}
                      </span>
                    </div>
                  ))}
                  {form.channelLabels.length === 0 && (
                    <p className="text-[11px] text-ink-mute">この機種のチャンネル情報がありません。</p>
                  )}
                </div>
                <p className="mt-1 text-[10.5px] text-ink-mute">
                  実際のチャンネル数・単位はAPIの応答に従います。ここでは表示名だけを変更します。
                </p>
              </div>
            )}

            {formRole !== 'base' && (
              <div>
                <span className="label">親機との関連付け（複数可）</span>
                <div className="flex flex-wrap gap-2">
                  <select
                    className="input flex-1 px-2"
                    value={parentPick}
                    onChange={(event) => setParentPick(event.target.value)}
                    aria-label="親機を選ぶ"
                  >
                    <option value="">{baseDevices.length === 0 ? '登録済みの親機がありません' : '親機を選択'}</option>
                    {baseDevices.map((device) => (
                      <option key={device.id} value={device.id}>
                        {device.deviceName}（{device.model}／{device.serialNumber}）
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn-secondary h-9 px-3 text-[12px]" onClick={addParent} disabled={!parentPick}>
                    追加
                  </button>
                </div>
                {form.parents.length > 0 ? (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {form.parents.map((parent) => (
                      <li key={parent.serial} className="flex items-center gap-1.5 rounded border border-line px-2 py-1 text-[11.5px]">
                        <span className="font-mono">{parent.serial}</span>
                        <span className="text-ink-mute">{parent.model || '親機'}</span>
                        <button
                          type="button"
                          className="text-ink-mute hover:text-err"
                          aria-label={`親機 ${parent.serial} の関連付けを解除`}
                          onClick={() => setForm({ ...form, parents: form.parents.filter((item) => item.serial !== parent.serial) })}
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1 text-[10.5px] text-ink-mute">
                    未設定です。WebStorage の登録機器一覧を更新すると、APIの親機情報から自動で関連付けます。
                  </p>
                )}
              </div>
            )}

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

            <div>
              <label htmlFor="m-visible" className="label">通常表示（ホーム画面の一覧）</label>
              <select
                id="m-visible"
                className="input px-2"
                value={form.visibleByDefault ? 'show' : 'hide'}
                onChange={(event) => setForm({ ...form, visibleByDefault: event.target.value === 'show' })}
              >
                <option value="show">通常表示（ホームの一覧に最初から表示する）</option>
                <option value="hide">通常非表示（「非表示機器も表示」で表示する）</option>
              </select>
              <p className="mt-1 text-[10.5px] leading-relaxed text-ink-mute">
                通常非表示でも登録情報と診断履歴は保持します（削除しません）。全機器一斉診断の対象からは除外しません。
                フィルターによる非表示と同じく、一時的な表示制御です。
              </p>
            </div>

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

        <div className="space-y-4">
          {/* ===== モバイル版: カード形式（1023px以下） ===== */}
          <div className="space-y-2.5 lg:hidden">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-bold tracking-tight text-ink">
                登録機器 <span className="num text-[12px] text-ink-mute">{devices.length}台</span>
              </h2>
              <button
                type="button"
                className="btn-primary h-11 px-3 text-[13px]"
                onClick={() => {
                  setForm(EMPTY_FORM);
                  setFormError(null);
                  setMobileFormOpen(true);
                }}
              >
                ＋ 機器を追加
              </button>
            </div>

            {devices.map((device) => {
              const status = statusMap[device.serialNumber];
              const verdict = judgeHealth(device, status, nowSeconds);
              return (
                <article key={device.id} className="rounded-xl border border-line bg-white p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words text-[15px] font-bold leading-snug text-ink">{device.deviceName}</p>
                      <p className="mt-0.5 break-all font-mono text-[11.5px] text-ink-mute">
                        {device.model}／{device.serialNumber}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="flex h-11 min-w-[64px] shrink-0 items-center justify-center rounded-lg border border-line bg-white px-3 text-[13px] font-semibold text-ink"
                      onClick={() => beginEdit(device)}
                      disabled={busy}
                    >
                      編集
                    </button>
                  </div>

                  <dl className="mt-2 space-y-1 border-t border-line/70 pt-2 text-[12px]">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <dt className="shrink-0 text-ink-mute">シリーズ</dt>
                      <dd className="min-w-0 break-words text-ink-soft">{seriesOfDevice(device, devices)}</dd>
                    </div>
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <dt className="shrink-0 text-ink-mute">グループ</dt>
                      <dd className="min-w-0 break-words text-ink-soft">{device.location || '—'}</dd>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <dt className="shrink-0 text-ink-mute">通常表示</dt>
                      <dd>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[11px] ${
                            isDefaultVisible(device)
                              ? 'border-line bg-white text-ink-soft'
                              : 'border-warn/30 bg-warn/[0.06] text-warn'
                          }`}
                        >
                          {isDefaultVisible(device) ? '通常表示' : '通常非表示'}
                        </span>
                      </dd>
                      <dt className="ml-1 shrink-0 text-ink-mute">有効</dt>
                      <dd>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[11px] ${
                            device.enabled
                              ? 'border-ok/30 bg-ok/[0.07] text-ok'
                              : 'border-line bg-paper text-ink-mute'
                          }`}
                        >
                          {device.enabled ? '有効' : '無効'}
                        </span>
                      </dd>
                    </div>
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <dt className="shrink-0 text-ink-mute">通信状態</dt>
                      <dd className="min-w-0">
                        <span title={verdict.reason} className={`rounded border px-1.5 py-0.5 text-[11px] ${HEALTH_TONE[verdict.health]}`}>
                          {HEALTH_LABEL[verdict.health]}
                        </span>
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-2 flex flex-wrap gap-1.5 border-t border-line/70 pt-2">
                    <button
                      type="button"
                      className="h-11 rounded-lg border border-line px-3 text-[12.5px] font-semibold text-ink"
                      onClick={() => persist(setVisibleByDefault(devices, device.id, !isDefaultVisible(device)))}
                      disabled={busy}
                    >
                      {isDefaultVisible(device) ? '通常非表示に' : '通常表示に'}
                    </button>
                    <button
                      type="button"
                      className="h-11 rounded-lg border border-line px-3 text-[12.5px] font-semibold text-ink-soft"
                      onClick={() => toggle(device)}
                      disabled={busy}
                    >
                      {device.enabled ? '無効化' : '有効化'}
                    </button>
                    <button
                      type="button"
                      className="h-11 rounded-lg px-3 text-[12.5px] font-semibold text-err"
                      onClick={() => remove(device)}
                      disabled={busy}
                    >
                      削除
                    </button>
                  </div>
                </article>
              );
            })}

            {devices.length === 0 && (
              <p className="rounded-xl border border-dashed border-line bg-white px-4 py-8 text-center text-[12.5px] text-ink-mute">
                まだ機器がありません。「機器を追加」または「登録機器一覧を更新」から登録してください。
              </p>
            )}
          </div>

          {/* ===== PC・タブレット版: 一覧表（既存） ===== */}
          <div className="hidden space-y-4 lg:block">
          {SERIES.map((series) => {
            const rows = devices.filter((device) => device.series === series.id);
            if (rows.length === 0) return null;
            return (
              <section key={series.id} className="card overflow-x-auto">
                <header className="border-b border-line px-5 py-3">
                  <div className="flex items-baseline gap-2">
                    <span className="font-mono text-[10px] font-bold text-accent">02</span>
                    <h2 className="text-[13px] font-bold tracking-tight text-ink">{series.label}</h2>
                    <span className="font-mono text-[10.5px] text-ink-mute">{rows.length} 台</span>
                  </div>
                </header>
                <table className="w-full min-w-[980px] text-left">
                  <thead>
                    <tr className="border-b border-line bg-paper/60">
                      <th className="px-4 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">機器名称</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">シリアル</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">型番</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">グループ</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">親機</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">測定項目</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">間隔</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">最終更新</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">通信状態</th>
                      <th className="px-3 py-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">通常表示</th>
                      <th className="px-4 py-2 text-right text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((device) => {
                      const status = statusMap[device.serialNumber];
                      const verdict = judgeHealth(device, status, nowSeconds);
                      return (
                        <tr key={device.id} className={`border-b border-line/60 last:border-0 align-top ${device.enabled ? '' : 'bg-paper/40'}`}>
                          <td className="px-4 py-2.5 text-[12.5px]">
                            {device.deviceName}
                            {!device.enabled && <span className="ml-2 text-[10.5px] text-ink-mute">（無効）</span>}
                            {device.note && <p className="text-[10px] leading-snug text-ink-mute">{device.note}</p>}
                            {device.lastSyncAt && (
                              <p className="text-[10px] text-ink-mute">一覧同期 {statusTimeLabel(Date.parse(device.lastSyncAt) / 1000)}</p>
                            )}
                          </td>
                          <td className="num px-3 py-2.5 font-mono text-[11.5px] text-ink-soft">{device.serialNumber}</td>
                          <td className={`px-3 py-2.5 text-[11.5px] ${isDataSupported(device.model) ? 'text-ink-soft' : 'text-warn'}`}>
                            {device.model}
                            {!isDataSupported(device.model) && (
                              <p className="text-[10px]">{device.role === 'base' ? '親機' : '取得対象外'}</p>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-[11.5px] text-ink-soft">{device.location || '—'}</td>
                          <td className="px-3 py-2.5 font-mono text-[10.5px] text-ink-soft">
                            {device.parents.length === 0 ? '—' : device.parents.map((parent) => parent.serial).join(' / ')}
                          </td>
                          <td className="px-3 py-2.5 text-[11px] text-ink-soft">
                            {device.role === 'base'
                              ? '—'
                              : device.channels.map((channel) => channel.label).join(' / ') || '—'}
                          </td>
                          <td className="num px-3 py-2.5 text-[11.5px] text-ink-soft">
                            {device.intervalMinutes === null ? '未設定' : `${device.intervalMinutes}分`}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-ink-soft">
                            {device.role === 'base' ? '—' : statusTimeLabel(status?.currentAt ?? null)}
                            {device.role !== 'base' ? (
                              <span className="block text-[10px] text-ink-mute">
                                記録 {status?.recordSupported === false ? '取得対象外' : statusTimeLabel(status?.recordAt ?? null)}
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5">
                            <span title={verdict.reason} className={`rounded border px-1.5 py-0.5 text-[11px] ${HEALTH_TONE[verdict.health]}`}>
                              {HEALTH_LABEL[verdict.health]}
                            </span>
                            <p className="mt-0.5 max-w-[220px] text-[10px] leading-snug text-ink-mute">{verdict.reason}</p>
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[11px] ${
                                isDefaultVisible(device)
                                  ? 'border-line bg-white text-ink-soft'
                                  : 'border-warn/30 bg-warn/[0.06] text-warn'
                              }`}
                            >
                              {isDefaultVisible(device) ? '通常表示' : '通常非表示'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right whitespace-nowrap">
                            <button type="button" className="btn-ghost h-7 px-2 text-[11.5px]" onClick={() => beginEdit(device)} disabled={busy}>
                              編集
                            </button>
                            <button
                              type="button"
                              className="btn-ghost h-7 px-2 text-[11.5px]"
                              onClick={() => persist(setVisibleByDefault(devices, device.id, !isDefaultVisible(device)))}
                              disabled={busy}
                              title="登録情報と診断履歴は保持したまま、ホームの初期表示だけを切り替えます"
                            >
                              {isDefaultVisible(device) ? '通常非表示に' : '通常表示に'}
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
                  </tbody>
                </table>
              </section>
            );
          })}

          {devices.length === 0 && (
            <section className="card px-5 py-10 text-center text-[12.5px] text-ink-mute">
              まだ機器がありません。「機器を追加」から追加するか、「登録機器一覧を更新」で WebStorage から取得してください。
            </section>
          )}
          </div>
        </div>
      </div>

      <SupabaseDevices enabled={supabaseReady} />
    </div>
  );
}

/**
 * v1.1.1 機器リストの保存先（データベース不使用）
 *
 * 保存先はブラウザの localStorage（キー ondotori.monthlyDevices.v3）。
 * サーバーの一時領域もデータベースも使わない。別PC・別ブラウザには自動同期されない。
 * 端末を変えるときは JSON をエクスポート／インポートする。
 * サーバーには「シリアル番号」だけを送り、機器名・CH名称は画面側で CSV に埋め込む。
 *
 * v3 の変更点（v1.1.1 シリーズ統合）:
 *  - series / role を保持し、RTR500B・RTR-500 シリーズも登録できるようにした
 *  - 親機との関連付け（parents）を複数保持できるようにした
 *  - 固定2ch（ch1Name/ch2Name）を、機種ごとの channels 配列に変更した
 *  - 旧キー（v2 / v1）からは読み込み時に自動移行する（同一シリアルは1台に統合）
 */

import type { DeviceStatusItem, MonthlyDevice, ParentLink, RegisteredDevice } from '../types';
import { DEFAULT_MODEL, defaultChannelsFor, findModel, roleOf, seriesOf } from './models';

const STORAGE_KEY = 'ondotori.monthlyDevices.v3';
const LEGACY_KEYS = ['ondotori.monthlyDevices.v2', 'ondotori.monthlyDevices.v1'];
const STATUS_KEY = 'ondotori.monthlyStatus.v2';

const pad = (value: number): string => String(value).padStart(2, '0');

export interface DeviceInput {
  id?: string;
  serialNumber: string;
  deviceName: string;
  model: string;
  location: string;
  channelLabels: string[];
  parents: ParentLink[];
  intervalMinutes: number | null;
  enabled: boolean;
  /** 通常表示（true）/ 通常非表示（false）。省略時は true（既存データを保持したまま追加） */
  visibleByDefault: boolean;
  note?: string;
}

interface InitialSpec {
  serialNumber: string;
  deviceName: string;
  model: string;
  location: string;
  channelLabels?: string[];
  intervalMinutes?: number | null;
  note?: string;
}

/**
 * 初期候補（指定された20台）。
 * 親機との関連付けは指定情報に含まれていないため未設定（null）とし、
 * 稼働状態・最終更新も「過去のWebStorage表示」を固定値として持たない。
 */
export const INITIAL_DEVICES: InitialSpec[] = [
  /* TR7シリーズ */
  { serialNumber: '5234177B', deviceName: 'アッケシソ', model: 'TR-71wb', location: '木沢', channelLabels: ['気温', '水温'], intervalMinutes: 10 },
  { serialNumber: '5234177E', deviceName: 'トマト', model: 'TR-71wb', location: '木沢', channelLabels: ['気温', '地温'], intervalMinutes: null },
  { serialNumber: '5234177C', deviceName: '給液タンク', model: 'TR-71wb', location: '神山東棟', channelLabels: ['気温', '水温'], intervalMinutes: null },
  { serialNumber: '52162178', deviceName: '中3', model: 'TR-71nw', location: '神山', intervalMinutes: null },
  { serialNumber: '52365B32', deviceName: '屋外(机中)', model: 'TR-72wb', location: '神山', intervalMinutes: null },

  /* RTR500Bシリーズ（親機） */
  { serialNumber: '52A308CF', deviceName: 'RTR500BM_52A308CF', model: 'RTR500BM', location: '', note: '親機（ベースユニット）' },
  { serialNumber: '585822AC', deviceName: 'RTR500BW_585822AC', model: 'RTR500BW', location: '', note: '親機（ベースユニット）' },

  /* RTR500Bシリーズ（子機） */
  { serialNumber: '5282974F', deviceName: 'Unit01', model: 'RTR502B', location: '' },
  { serialNumber: '528290F7', deviceName: 'Unit02', model: 'RTR502B', location: '' },
  { serialNumber: '528290F6', deviceName: 'Unit03', model: 'RTR502B', location: '' },
  { serialNumber: '52830C0B', deviceName: '4号北気温④', model: 'RTR502B', location: '' },
  { serialNumber: '52830C09', deviceName: '4号南地温⑤', model: 'RTR502B', location: '' },
  { serialNumber: '52830C0C', deviceName: '6号地温②', model: 'RTR502B', location: '' },
  { serialNumber: '52830C00', deviceName: 'RTR502B_52830C00', model: 'RTR502B', location: '' },
  { serialNumber: '52846824', deviceName: 'RTR503B_52846824', model: 'RTR503B', location: '' },
  { serialNumber: '52846817', deviceName: '木沢外気', model: 'RTR503B', location: '木沢' },

  /* RTR-500シリーズ（子機） */
  {
    serialNumber: '52C42093',
    deviceName: 'tomato1',
    model: 'RTR-576',
    location: '',
    note: '別名「tomato」。同じシリアル番号のため1台として登録しています。',
  },
  { serialNumber: '52C015B6', deviceName: 'Unit04', model: 'RTR-574', location: '' },
  { serialNumber: '52C015A6', deviceName: 'Unit05', model: 'RTR-574', location: '' },
  { serialNumber: '52C015C0', deviceName: 'Unit06', model: 'RTR-574', location: '' },
];

export function newDeviceId(): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `dev_${Date.now().toString(36)}_${random}`;
}

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normaliseSerialText(value: string): string {
  return value.trim().toUpperCase();
}

export function serialExists(devices: MonthlyDevice[], serialNumber: string, exceptId?: string): boolean {
  const serial = normaliseSerialText(serialNumber);
  return devices.some((device) => device.serialNumber === serial && device.id !== exceptId);
}

/** 機種から測定チャンネルの既定値を返す（型番の表記ゆれは models.ts が吸収） */
export function channelsFor(model: string, labels?: string[]): MonthlyDevice['channels'] {
  const spec = findModel(model);
  const defaults = defaultChannelsFor(spec?.id ?? model);
  return defaults.map((channel, index) => ({
    key: channel.key,
    label: labels?.[index]?.trim() || channel.label,
    unit: channel.unit,
  }));
}

/** 画面の入力値を検証する（同一シリアル番号の重複登録は禁止） */
export function validateDevice(input: DeviceInput, devices: MonthlyDevice[] = []): string | null {
  const serial = normaliseSerialText(input.serialNumber);
  if (!/^[0-9A-Z]{8}$/.test(serial)) return 'シリアル番号は8文字の英数字で入力してください（例: 5234177B）。';
  if (serialExists(devices, serial, input.id)) {
    return `シリアル番号 ${serial} は既に登録されています。同じ機器を重複して登録することはできません。`;
  }
  if (!input.deviceName.trim()) return '機器名称を入力してください。';
  if (!input.model.trim()) return '機種を選択してください。';
  if (input.intervalMinutes !== null) {
    const interval = Number(input.intervalMinutes);
    if (!Number.isInteger(interval) || interval < 1 || interval > 1440) {
      return '記録間隔は1〜1440分の整数で入力してください（わからない場合は「未設定」）。';
    }
  }
  for (const parent of input.parents) {
    if (!/^[0-9A-Z]{8}$/.test(normaliseSerialText(parent.serial))) {
      return '親機のシリアル番号が正しくありません（8文字の英数字）。';
    }
    if (normaliseSerialText(parent.serial) === serial) return '親機と子機に同じシリアル番号は指定できません。';
  }
  return null;
}

function normaliseParents(raw: unknown): ParentLink[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const parents: ParentLink[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const serial = typeof item.serial === 'string' ? normaliseSerialText(item.serial) : '';
    if (!/^[0-9A-Z]{8}$/.test(serial) || seen.has(serial)) continue;
    seen.add(serial);
    parents.push({ serial, model: typeof item.model === 'string' ? item.model.trim() : '' });
  }
  return parents;
}

function normaliseChannels(raw: unknown, model: string): MonthlyDevice['channels'] {
  if (!Array.isArray(raw)) return [];
  const channels = raw
    .filter((item): item is Record<string, unknown> => isRecord(item))
    .map((item, index) => ({
      key: typeof item.key === 'string' && item.key.trim() ? item.key.trim() : `ch${index + 1}`,
      label: typeof item.label === 'string' ? item.label.trim() : '',
      unit: typeof item.unit === 'string' ? item.unit.trim() : '',
    }))
    .map((item, index) => {
      const fallback = defaultChannelsFor(findModel(model)?.id ?? model)[index];
      return {
        key: item.key,
        label: item.label || fallback?.label || `CH${index + 1}`,
        unit: item.unit || fallback?.unit || '',
      };
    });
  return channels.slice(0, 8);
}

function normaliseDevice(raw: unknown): MonthlyDevice | null {
  if (!isRecord(raw)) return null;
  const serialNumber = typeof raw.serialNumber === 'string' ? normaliseSerialText(raw.serialNumber) : '';
  if (!/^[0-9A-Z]{8}$/.test(serialNumber)) return null;

  const spec = findModel(typeof raw.model === 'string' ? raw.model : null);
  const model = spec?.id ?? (typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : DEFAULT_MODEL);
  const role = roleOf(model);

  let channels = normaliseChannels(raw.channels, model);
  if (channels.length === 0) {
    // v2 / v1 互換（ch1Name / ch2Name のみ保存されていた）
    const defaults = defaultChannelsFor(model);
    channels = defaults.map((channel, index) => {
      const legacy = index === 0 ? raw.ch1Name : index === 1 ? raw.ch2Name : undefined;
      return {
        key: channel.key,
        label: typeof legacy === 'string' && legacy.trim() ? legacy.trim() : channel.label,
        unit: channel.unit,
      };
    });
  }
  if (role === 'base') channels = [];

  const rawInterval = raw.intervalMinutes;
  const intervalNumber = rawInterval === null || rawInterval === undefined ? Number.NaN : Number(rawInterval);
  const intervalMinutes =
    Number.isInteger(intervalNumber) && intervalNumber >= 1 && intervalNumber <= 1440 ? intervalNumber : null;

  const source = raw.source === 'initial' || raw.source === 'manual' || raw.source === 'api' ? raw.source : 'manual';

  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newDeviceId(),
    serialNumber,
    deviceName: typeof raw.deviceName === 'string' && raw.deviceName.trim() ? raw.deviceName.trim() : serialNumber,
    model,
    series: seriesOf(model),
    role,
    location: typeof raw.location === 'string' ? raw.location : '',
    parents: normaliseParents(raw.parents),
    channels,
    intervalMinutes,
    enabled: raw.enabled !== false,
    // v1.1.4: 未設定の既存データは「通常表示」として読み込む（既存情報を消去しない）
    visibleByDefault: raw.visibleByDefault !== false,
    source,
    lastSyncAt: typeof raw.lastSyncAt === 'string' ? raw.lastSyncAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    note: typeof raw.note === 'string' ? raw.note : '',
  };
}

function parseList(text: string): MonthlyDevice[] {
  try {
    const parsed: unknown = JSON.parse(text);
    const list = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.devices)
        ? parsed.devices
        : [];
    const seen = new Set<string>();
    const devices: MonthlyDevice[] = [];
    for (const item of list) {
      const device = normaliseDevice(item);
      if (!device) continue;
      if (seen.has(device.serialNumber)) continue; // 同じシリアル番号は1台に統合
      seen.add(device.serialNumber);
      devices.push(device);
    }
    return devices;
  } catch {
    return [];
  }
}

/** 初期候補20台（ブラウザ保存前のオブジェクト） */
export function initialDevices(): MonthlyDevice[] {
  const now = new Date().toISOString();
  return INITIAL_DEVICES.map((item) => {
    const model = findModel(item.model)?.id ?? item.model;
    const role = roleOf(model);
    return {
      id: newDeviceId(),
      serialNumber: item.serialNumber,
      deviceName: item.deviceName,
      model,
      series: seriesOf(model),
      role,
      location: item.location,
      parents: [],
      channels: role === 'base' ? [] : channelsFor(model, item.channelLabels),
      intervalMinutes: item.intervalMinutes ?? null,
      enabled: true,
      visibleByDefault: true,
      source: 'initial' as const,
      lastSyncAt: null,
      updatedAt: now,
      note: item.note ?? '',
    };
  });
}

/**
 * 保存済みの機器リストを読み込む。
 * - v3 が無ければ v2 → v1 の順に移行（同一シリアルは1台に統合）
 * - どちらも無ければ初期候補を登録して返す
 */
export function loadDevices(): MonthlyDevice[] {
  const store = storage();
  if (!store) return initialDevices();

  const current = store.getItem(STORAGE_KEY);
  if (current) return parseList(current);

  for (const key of LEGACY_KEYS) {
    const legacy = store.getItem(key);
    if (!legacy) continue;
    const migrated = parseList(legacy).map((device) => ({ ...device, lastSyncAt: null }));
    if (migrated.length > 0) {
      store.setItem(STORAGE_KEY, JSON.stringify(migrated));
      return migrated;
    }
  }

  const seeded = initialDevices();
  store.setItem(STORAGE_KEY, JSON.stringify(seeded));
  return seeded;
}

export function saveDevices(devices: MonthlyDevice[]): void {
  const store = storage();
  if (!store) return;
  store.setItem(STORAGE_KEY, JSON.stringify(devices));
}

export type UpsertResult =
  | { ok: true; devices: MonthlyDevice[]; device: MonthlyDevice }
  | { ok: false; message: string };

export function upsertDevice(devices: MonthlyDevice[], input: DeviceInput): UpsertResult {
  const problem = validateDevice(input, devices);
  if (problem) return { ok: false, message: problem };

  const existing = input.id ? devices.find((item) => item.id === input.id) : undefined;
  const model = findModel(input.model)?.id ?? input.model.trim();
  const role = roleOf(model);

  const device: MonthlyDevice = {
    id: existing?.id ?? newDeviceId(),
    serialNumber: normaliseSerialText(input.serialNumber),
    deviceName: input.deviceName.trim(),
    model,
    series: seriesOf(model),
    role,
    location: input.location.trim(),
    parents: normaliseParents(input.parents),
    channels: role === 'base' ? [] : channelsFor(model, input.channelLabels),
    intervalMinutes: input.intervalMinutes,
    enabled: input.enabled,
    visibleByDefault: input.visibleByDefault,
    source: existing?.source ?? 'manual',
    lastSyncAt: existing?.lastSyncAt ?? null,
    updatedAt: new Date().toISOString(),
    note: input.note ?? existing?.note ?? '',
  };

  const next = existing
    ? devices.map((item) => (item.id === device.id ? device : item))
    : [...devices, device];
  saveDevices(next);
  return { ok: true, devices: next, device };
}

export function removeDevice(devices: MonthlyDevice[], id: string): MonthlyDevice[] {
  const next = devices.filter((item) => item.id !== id);
  saveDevices(next);
  return next;
}

export function setEnabled(devices: MonthlyDevice[], id: string, enabled: boolean): MonthlyDevice[] {
  const next = devices.map((item) =>
    item.id === id ? { ...item, enabled, updatedAt: new Date().toISOString() } : item,
  );
  saveDevices(next);
  return next;
}

/**
 * v1.1.4: 通常表示／通常非表示を切り替える。
 * 表示制御だけを変える。機器の登録情報・診断履歴は削除しない。
 */
export function setVisibleByDefault(devices: MonthlyDevice[], id: string, visibleByDefault: boolean): MonthlyDevice[] {
  const next = devices.map((item) =>
    item.id === id ? { ...item, visibleByDefault, updatedAt: new Date().toISOString() } : item,
  );
  saveDevices(next);
  return next;
}

export interface MergeResult {
  devices: MonthlyDevice[];
  added: MonthlyDevice[];
  updated: number;
}

function mergeParents(current: ParentLink[], incoming: ParentLink[]): ParentLink[] {
  const map = new Map<string, ParentLink>();
  for (const parent of [...current, ...incoming]) map.set(parent.serial, parent);
  return [...map.values()];
}

/**
 * WebStorage の登録機器一覧を、ブラウザの機器リストへ反映する。
 * - 未知のシリアル番号は「新規」として追加（記録間隔は未設定）
 * - 既存の機器は、機種・親機の関連付け・最終同期日時を更新
 * - 機器名称・CH表示名は利用者の編集を尊重して上書きしない
 * - 一覧取得に失敗した場合はこの関数を呼ばない（既存候補を維持）
 */
export function mergeRegisteredDevices(devices: MonthlyDevice[], registered: RegisteredDevice[]): MergeResult {
  const now = new Date().toISOString();
  const byserial = new Map(devices.map((device) => [device.serialNumber, device]));
  const added: MonthlyDevice[] = [];
  let updated = 0;

  for (const item of registered) {
    const serial = normaliseSerialText(item.serial);
    if (!/^[0-9A-Z]{8}$/.test(serial)) continue;

    const spec = findModel(item.model);
    const model = spec?.id ?? (item.model || DEFAULT_MODEL);
    const role = roleOf(model);
    const parents = normaliseParents(item.parents);
    const apiChannels = item.channels.map((channel, index) => ({
      key: `ch${index + 1}`,
      label: channel.name?.trim() || defaultChannelsFor(model)[index]?.label || `CH${index + 1}`,
      unit: channel.unit?.trim() || defaultChannelsFor(model)[index]?.unit || '',
    }));

    const existing = byserial.get(serial);
    if (!existing) {
      const device: MonthlyDevice = {
        id: newDeviceId(),
        serialNumber: serial,
        deviceName: item.name?.trim() || serial,
        model,
        series: seriesOf(model),
        role,
        location: item.groupName?.trim() || '',
        parents,
        channels: role === 'base' ? [] : apiChannels.length > 0 ? apiChannels : channelsFor(model),
        intervalMinutes: null,
        enabled: true,
        visibleByDefault: true,
        source: 'api',
        lastSyncAt: now,
        updatedAt: now,
        note: '',
      };
      added.push(device);
      byserial.set(serial, device);
      continue;
    }

    const before = JSON.stringify([existing.model, existing.parents, existing.location, existing.channels]);
    existing.model = item.model ? model : existing.model;
    existing.series = seriesOf(existing.model);
    existing.role = roleOf(existing.model);
    existing.parents = mergeParents(existing.parents, parents);
    if (!existing.location.trim() && item.groupName) existing.location = item.groupName.trim();
    if (existing.role === 'base') {
      existing.channels = [];
    } else if (apiChannels.length > 0) {
      // 表示名は利用者の編集を優先し、チャンネル数・単位だけAPIに合わせる
      existing.channels = apiChannels.map((channel, index) => ({
        key: channel.key,
        label: existing.channels[index]?.label || channel.label,
        unit: channel.unit || existing.channels[index]?.unit || '',
      }));
    }
    existing.lastSyncAt = now;
    existing.updatedAt = now;
    if (before !== JSON.stringify([existing.model, existing.parents, existing.location, existing.channels])) {
      updated += 1;
    }
  }

  const next = [...devices.map((device) => byserial.get(device.serialNumber) ?? device), ...added];
  saveDevices(next);
  return { devices: next, added, updated };
}

export function devicesToJson(devices: MonthlyDevice[]): string {
  return `${JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), devices }, null, 2)}\n`;
}

export function devicesFromJson(text: string): { ok: true; devices: MonthlyDevice[] } | { ok: false; message: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: 'JSONファイルを読み込めませんでした（形式が壊れています）。' };
  }

  const list = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.devices)
      ? parsed.devices
      : null;

  if (!list) return { ok: false, message: 'devices 配列が見つかりませんでした。' };

  const devices: MonthlyDevice[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const device = normaliseDevice(item);
    if (!device) continue;
    if (seen.has(device.serialNumber)) continue;
    seen.add(device.serialNumber);
    devices.push(device);
  }
  if (devices.length === 0) return { ok: false, message: '有効な機器が1件も見つかりませんでした（シリアル番号は8文字）。' };
  return { ok: true, devices };
}

/* ===== 稼働状態のキャッシュ（ブラウザのみ・サーバーには保存しない） ===== */

export interface StatusCache {
  checkedAt: number | null;
  items: Record<string, DeviceStatusItem>;
}

function normaliseStatusItem(raw: unknown): DeviceStatusItem | null {
  if (!isRecord(raw)) return null;
  const serial = typeof raw.serial === 'string' ? normaliseSerialText(raw.serial) : '';
  if (!serial) return null;
  return {
    serial,
    found: raw.found === true,
    apiModel: typeof raw.apiModel === 'string' ? raw.apiModel : null,
    apiName: typeof raw.apiName === 'string' ? raw.apiName : null,
    groupName: typeof raw.groupName === 'string' ? raw.groupName : null,
    currentAt: typeof raw.currentAt === 'number' ? raw.currentAt : null,
    recordAt: typeof raw.recordAt === 'number' ? raw.recordAt : null,
    recordCount: typeof raw.recordCount === 'number' ? raw.recordCount : null,
    estimatedIntervalSeconds:
      typeof raw.estimatedIntervalSeconds === 'number' ? raw.estimatedIntervalSeconds : null,
    battery: typeof raw.battery === 'string' ? raw.battery : null,
    lastValues: Array.isArray(raw.lastValues)
      ? raw.lastValues.map((value) => (typeof value === 'string' ? value : null))
      : [],
    recordSupported: raw.recordSupported !== false,
    error: typeof raw.error === 'string' ? raw.error : null,
  };
}

export function loadStatusCache(): StatusCache {
  const store = storage();
  if (!store) return { checkedAt: null, items: {} };
  const text = store.getItem(STATUS_KEY);
  if (!text) return { checkedAt: null, items: {} };
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return { checkedAt: null, items: {} };
    const items: Record<string, DeviceStatusItem> = {};
    if (isRecord(parsed.items)) {
      for (const value of Object.values(parsed.items)) {
        const item = normaliseStatusItem(value);
        if (item) items[item.serial] = item;
      }
    }
    const checkedAt = typeof parsed.checkedAt === 'number' ? parsed.checkedAt : null;
    return { checkedAt, items };
  } catch {
    return { checkedAt: null, items: {} };
  }
}

export function saveStatusCache(items: Record<string, DeviceStatusItem>, checkedAt: number): void {
  const store = storage();
  if (!store) return;
  store.setItem(STATUS_KEY, JSON.stringify({ checkedAt, items }));
}

/** 月選択用の候補（直近6年） */
export function yearOptions(now: Date = new Date()): number[] {
  return Array.from({ length: 6 }, (_, index) => now.getFullYear() - index);
}

/** 「2026年11月」表記 */
export function monthLabel(year: number, month: number): string {
  return `${year}年${pad(month).replace(/^0/, '')}月`;
}

/** プルダウン表示用「機器名（型番／シリアル番号）」 */
export function deviceOptionLabel(device: MonthlyDevice): string {
  return `${device.deviceName}（${device.model}／${device.serialNumber}）`;
}

/** 一覧表示用「親機 型番 シリアル」（未設定は「—」） */
export function parentLabel(device: MonthlyDevice): string {
  if (device.parents.length === 0) return '—';
  return device.parents.map((parent) => `${parent.model || '親機'} ${parent.serial}`).join(' / ');
}

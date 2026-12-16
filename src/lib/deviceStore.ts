/**
 * v1.1.1 機器リストの保存先（データベース不使用）
 *
 * 保存先はブラウザの localStorage（キー ondotori.monthlyDevices.v2）。
 * サーバーの一時領域もデータベースも使わない。別PC・別ブラウザには自動同期されない。
 * 端末を変えるときは JSON をエクスポート／インポートする。
 * サーバーには「シリアル番号」だけを送り、機器名・CH名称は画面側で CSV に埋め込む。
 */

import type { DeviceStatusItem, MonthlyDevice, RegisteredDevice } from '../types';
import { DEFAULT_MODEL } from './models';

const STORAGE_KEY = 'ondotori.monthlyDevices.v2';
const LEGACY_KEY = 'ondotori.monthlyDevices.v1';
const STATUS_KEY = 'ondotori.monthlyStatus.v1';

const pad = (value: number): string => String(value).padStart(2, '0');

export interface DeviceInput {
  id?: string;
  serialNumber: string;
  deviceName: string;
  model: string;
  location: string;
  ch1Name: string;
  ch2Name: string;
  intervalMinutes: number | null;
  enabled: boolean;
}

/** 初期候補（v1.1.1 指定の3台。更新時刻などの「状態」は含めない） */
export const INITIAL_DEVICES: Array<
  Pick<MonthlyDevice, 'serialNumber' | 'deviceName' | 'model' | 'location' | 'ch1Name' | 'ch2Name' | 'intervalMinutes'>
> = [
  {
    serialNumber: '5234177B',
    deviceName: 'アッケシソ',
    model: 'TR-71wb',
    location: '木沢',
    ch1Name: '気温',
    ch2Name: '水温',
    intervalMinutes: 10,
  },
  {
    serialNumber: '5234177E',
    deviceName: 'トマト',
    model: 'TR-71wb',
    location: '木沢',
    ch1Name: '気温',
    ch2Name: '地温',
    intervalMinutes: null,
  },
  {
    serialNumber: '5234177C',
    deviceName: '給液タンク',
    model: 'TR-71wb',
    location: '神山東棟',
    ch1Name: '気温',
    ch2Name: '水温',
    intervalMinutes: null,
  },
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
  return null;
}

function normaliseDevice(raw: unknown): MonthlyDevice | null {
  if (!isRecord(raw)) return null;
  const serialNumber = typeof raw.serialNumber === 'string' ? normaliseSerialText(raw.serialNumber) : '';
  if (!/^[0-9A-Z]{8}$/.test(serialNumber)) return null;
  const rawInterval = raw.intervalMinutes;
  const intervalNumber = rawInterval === null || rawInterval === undefined ? Number.NaN : Number(rawInterval);
  const intervalMinutes =
    Number.isInteger(intervalNumber) && intervalNumber >= 1 && intervalNumber <= 1440 ? intervalNumber : null;
  const source = raw.source === 'initial' || raw.source === 'manual' || raw.source === 'api' ? raw.source : 'manual';
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newDeviceId(),
    serialNumber,
    deviceName: typeof raw.deviceName === 'string' && raw.deviceName.trim() ? raw.deviceName.trim() : serialNumber,
    model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : DEFAULT_MODEL,
    location: typeof raw.location === 'string' ? raw.location : '',
    ch1Name: typeof raw.ch1Name === 'string' && raw.ch1Name.trim() ? raw.ch1Name.trim() : 'CH1',
    ch2Name: typeof raw.ch2Name === 'string' && raw.ch2Name.trim() ? raw.ch2Name.trim() : 'CH2',
    intervalMinutes,
    enabled: raw.enabled !== false,
    source,
    lastSyncAt: typeof raw.lastSyncAt === 'string' ? raw.lastSyncAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function parseList(text: string): MonthlyDevice[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const devices: MonthlyDevice[] = [];
    for (const item of parsed) {
      const device = normaliseDevice(item);
      if (!device) continue;
      if (seen.has(device.serialNumber)) continue; // 重複シリアルは捨てる
      seen.add(device.serialNumber);
      devices.push(device);
    }
    return devices;
  } catch {
    return [];
  }
}

/** 初期候補の3台（ブラウザ保存前のオブジェクト） */
export function initialDevices(): MonthlyDevice[] {
  const now = new Date().toISOString();
  return INITIAL_DEVICES.map((item) => ({
    ...item,
    id: newDeviceId(),
    enabled: true,
    source: 'initial' as const,
    lastSyncAt: null,
    updatedAt: now,
  }));
}

/**
 * 保存済みの機器リストを読み込む。
 * - v2 が無ければ v1（v1.1.0）から移行
 * - どちらも無ければ初期候補を登録して返す
 */
export function loadDevices(): MonthlyDevice[] {
  const store = storage();
  if (!store) return initialDevices();

  const current = store.getItem(STORAGE_KEY);
  if (current) {
    return parseList(current);
  }

  const legacy = store.getItem(LEGACY_KEY);
  if (legacy) {
    const migrated = parseList(legacy).map((device) => ({ ...device, source: 'manual' as const, lastSyncAt: null }));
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

  const device: MonthlyDevice = {
    id: existing?.id ?? newDeviceId(),
    serialNumber: normaliseSerialText(input.serialNumber),
    deviceName: input.deviceName.trim(),
    model: input.model.trim(),
    location: input.location.trim(),
    ch1Name: input.ch1Name.trim() || 'CH1',
    ch2Name: input.ch2Name.trim() || 'CH2',
    intervalMinutes: input.intervalMinutes,
    enabled: input.enabled,
    source: existing?.source ?? 'manual',
    lastSyncAt: existing?.lastSyncAt ?? null,
    updatedAt: new Date().toISOString(),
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

export interface MergeResult {
  devices: MonthlyDevice[];
  added: MonthlyDevice[];
  updated: number;
}

/**
 * WebStorage の登録機器一覧を、ブラウザの機器リストへ反映する。
 * - 未知のシリアル番号は「新規」として追加（記録間隔は未設定）
 * - 既存の機器は、機種・設置グループ（未入力時のみ）・最終同期日時を更新
 * - 機器名称・CH名称は利用者の編集を尊重して上書きしない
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
    const existing = byserial.get(serial);

    if (!existing) {
      const device: MonthlyDevice = {
        id: newDeviceId(),
        serialNumber: serial,
        deviceName: item.name?.trim() || serial,
        model: item.model?.trim() || DEFAULT_MODEL,
        location: item.groupName?.trim() || '',
        ch1Name: 'CH1',
        ch2Name: 'CH2',
        intervalMinutes: null,
        enabled: true,
        source: 'api',
        lastSyncAt: now,
        updatedAt: now,
      };
      added.push(device);
      byserial.set(serial, device);
      continue;
    }

    const nextModel = item.model?.trim() || existing.model;
    const nextLocation = existing.location.trim() || item.groupName?.trim() || '';
    if (nextModel !== existing.model || nextLocation !== existing.location) {
      existing.model = nextModel;
      existing.location = nextLocation;
      updated += 1;
    }
    existing.lastSyncAt = now;
    updated += 1;
  }

  const next = [...devices.map((device) => byserial.get(device.serialNumber) ?? device), ...added];
  saveDevices(next);
  return { devices: next, added, updated };
}

export function devicesToJson(devices: MonthlyDevice[]): string {
  return `${JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), devices }, null, 2)}\n`;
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

export function loadStatusCache(): StatusCache {
  const store = storage();
  if (!store) return { checkedAt: null, items: {} };
  const text = store.getItem(STATUS_KEY);
  if (!text) return { checkedAt: null, items: {} };
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return { checkedAt: null, items: {} };
    const items: Record<string, DeviceStatusItem> = {};
    const rawItems = parsed.items;
    if (isRecord(rawItems)) {
      for (const [serial, value] of Object.entries(rawItems)) {
        if (isRecord(value)) items[serial] = value as unknown as DeviceStatusItem;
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

/**
 * v1.1.0 機器リストの保存先（データベース不使用）
 *
 * 保存先はブラウザの localStorage。サーバーの一時領域は使わない。
 * 端末を変えるときは JSON をエクスポート／インポートする。
 * サーバーには「シリアル番号」だけを送り、機器名などは画面側で CSV に埋め込む。
 */

import type { MonthlyDevice } from '../types';

const STORAGE_KEY = 'ondotori.monthlyDevices.v1';

const pad = (value: number): string => String(value).padStart(2, '0');

export interface DeviceInput {
  id?: string;
  serialNumber: string;
  deviceName: string;
  location: string;
  ch1Name: string;
  ch2Name: string;
  intervalMinutes: number;
  enabled: boolean;
}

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

export function validateDevice(input: DeviceInput): string | null {
  const serial = input.serialNumber.trim().toUpperCase();
  if (!/^[0-9A-Z]{8}$/.test(serial)) return 'シリアル番号は8文字の英数字で入力してください（例: 52120001）。';
  if (!input.deviceName.trim()) return '機器名称を入力してください。';
  const interval = Number(input.intervalMinutes);
  if (!Number.isInteger(interval) || interval < 1 || interval > 1440) {
    return '記録間隔は1〜1440分の整数で入力してください（1分＝60秒）。';
  }
  return null;
}

function normaliseDevice(raw: unknown): MonthlyDevice | null {
  if (!isRecord(raw)) return null;
  const serialNumber = typeof raw.serialNumber === 'string' ? raw.serialNumber.trim().toUpperCase() : '';
  if (!/^[0-9A-Z]{8}$/.test(serialNumber)) return null;
  const interval = Number(raw.intervalMinutes);
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : newDeviceId(),
    serialNumber,
    deviceName: typeof raw.deviceName === 'string' && raw.deviceName.trim() ? raw.deviceName.trim() : serialNumber,
    location: typeof raw.location === 'string' ? raw.location : '',
    ch1Name: typeof raw.ch1Name === 'string' && raw.ch1Name.trim() ? raw.ch1Name.trim() : 'CH1',
    ch2Name: typeof raw.ch2Name === 'string' && raw.ch2Name.trim() ? raw.ch2Name.trim() : 'CH2',
    intervalMinutes: Number.isInteger(interval) && interval >= 1 && interval <= 1440 ? interval : 1,
    enabled: raw.enabled !== false,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

export function loadDevices(): MonthlyDevice[] {
  const store = storage();
  if (!store) return [];
  const text = store.getItem(STORAGE_KEY);
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normaliseDevice).filter((item): item is MonthlyDevice => item !== null);
  } catch {
    return [];
  }
}

export function saveDevices(devices: MonthlyDevice[]): void {
  const store = storage();
  if (!store) return;
  store.setItem(STORAGE_KEY, JSON.stringify(devices));
}

export function upsertDevice(devices: MonthlyDevice[], input: DeviceInput): MonthlyDevice[] {
  const device: MonthlyDevice = {
    id: input.id ?? newDeviceId(),
    serialNumber: input.serialNumber.trim().toUpperCase(),
    deviceName: input.deviceName.trim(),
    location: input.location.trim(),
    ch1Name: input.ch1Name.trim() || 'CH1',
    ch2Name: input.ch2Name.trim() || 'CH2',
    intervalMinutes: Number(input.intervalMinutes),
    enabled: input.enabled,
    updatedAt: new Date().toISOString(),
  };

  const exists = devices.some((item) => item.id === device.id);
  const next = exists ? devices.map((item) => (item.id === device.id ? device : item)) : [...devices, device];
  saveDevices(next);
  return next;
}

export function removeDevice(devices: MonthlyDevice[], id: string): MonthlyDevice[] {
  const next = devices.filter((item) => item.id !== id);
  saveDevices(next);
  return next;
}

export function devicesToJson(devices: MonthlyDevice[]): string {
  return `${JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), devices }, null, 2)}\n`;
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

  const devices = list.map(normaliseDevice).filter((item): item is MonthlyDevice => item !== null);
  if (devices.length === 0) return { ok: false, message: '有効な機器が1件も見つかりませんでした（シリアル番号は8文字）。' };
  return { ok: true, devices };
}

/** 月選択用の候補（直近5年） */
export function yearOptions(now: Date = new Date()): number[] {
  return Array.from({ length: 6 }, (_, index) => now.getFullYear() - index);
}

/** 「2026年11月」表記 */
export function monthLabel(year: number, month: number): string {
  return `${year}年${pad(month).replace(/^0/, '')}月`;
}

/**
 * v1.1.2 ホーム画面の選択状態（ブラウザのみ・サーバーには保存しない）
 *
 * - シリーズ・選択機器・グラフ期間を保存し、次回起動時に復元する
 * - 前回の機器が削除・無効化されている場合は選択を解除する（存在しない機器を選ばない）
 * - 保存するのは機器IDのみ。シリアル番号・機器名は端末内の機器リストから引く
 */

import type { MonthlyDevice } from '../types';
import type { SeriesId } from './models';
import { effectiveSeries } from './seriesResolve';

const STORAGE_KEY = 'ondotori.home.v1';

export type HomePeriodKey = '24h' | '7d' | '30d' | 'custom';

export interface HomeSelection {
  series: SeriesId;
  deviceId: string | null;
  periodKey: HomePeriodKey;
}

const DEFAULT_SELECTION: HomeSelection = { series: 'tr7', deviceId: null, periodKey: '24h' };

const PERIOD_KEYS: HomePeriodKey[] = ['24h', '7d', '30d', 'custom'];
const SERIES_KEYS: SeriesId[] = ['tr7', 'rtr500b', 'rtr500', 'other'];

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadHomeSelection(): HomeSelection {
  const store = storage();
  if (!store) return { ...DEFAULT_SELECTION };
  const text = store.getItem(STORAGE_KEY);
  if (!text) return { ...DEFAULT_SELECTION };
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SELECTION };
    const record = parsed as Record<string, unknown>;
    const series = SERIES_KEYS.includes(record.series as SeriesId) ? (record.series as SeriesId) : 'tr7';
    const periodKey = PERIOD_KEYS.includes(record.periodKey as HomePeriodKey)
      ? (record.periodKey as HomePeriodKey)
      : '24h';
    const deviceId = typeof record.deviceId === 'string' && record.deviceId ? record.deviceId : null;
    return { series, deviceId, periodKey };
  } catch {
    return { ...DEFAULT_SELECTION };
  }
}

export function saveHomeSelection(selection: HomeSelection): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(selection));
  } catch {
    // 保存できない環境（プライベートモード等）でも動作は継続する
  }
}

export interface RestoredSelection {
  series: SeriesId;
  device: MonthlyDevice | null;
  /** 前回の機器が削除・無効だったため選択を解除した */
  cleared: boolean;
}

/** 保存済みの選択を、現在の機器リストに対して検証して復元する */
export function restoreSelection(saved: HomeSelection, devices: MonthlyDevice[]): RestoredSelection {
  if (!saved.deviceId) return { series: saved.series, device: null, cleared: false };

  const device = devices.find((item) => item.id === saved.deviceId) ?? null;
  if (!device) return { series: saved.series, device: null, cleared: true };
  if (!device.enabled) return { series: saved.series, device: null, cleared: true };

  return { series: effectiveSeries(device, devices), device, cleared: false };
}

const DAY_SECONDS = 24 * 3600;

/** 期間プリセット → [from, to) の UNIX 秒 */
export function periodRange(key: HomePeriodKey, nowSeconds: number): { from: number; to: number } {
  const to = Math.floor(nowSeconds);
  const days = key === '7d' ? 7 : key === '30d' ? 30 : 1;
  return { from: to - days * DAY_SECONDS, to };
}

export function periodLabel(key: HomePeriodKey): string {
  if (key === '24h') return '24時間';
  if (key === '7d') return '7日';
  if (key === '30d') return '30日';
  return '任意期間';
}

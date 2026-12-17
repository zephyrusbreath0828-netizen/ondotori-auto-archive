import type { MonthlyDevice } from '../types';
import type { SeriesId } from './models';
import { effectiveSeries } from './seriesResolve';
import { DATA_FILTERS, DEFAULT_FILTERS, HEALTH_FILTERS, SELECTION_FILTERS, type DataFilter, type HealthFilter, type HomeFilterState, type SelectionFilter } from './deviceFilter';
/**
 * v1.1.2 ホーム画面の選択状態（ブラウザのみ・サーバーには保存しない）
 *
 * - シリーズ・選択機器・グラフ期間を保存し、次回起動時に復元する
 * - 前回の機器が削除・無効化されている場合は選択を解除する（存在しない機器を選ばない）
 * - 保存するのは機器IDのみ。シリアル番号・機器名は端末内の機器リストから引く
 */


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

// ---- filterStore.ts を統合（ファイル数削減・機能は同じ） ----
/**
 * v1.1.4 ホーム画面の絞り込み条件の保存（このブラウザのみ）
 *
 * 保存するのはシリーズ・データ取得可否・通信状態・選択状態・検索語・
 * 「非表示機器も表示」の切り替えだけ。
 * APIキー・ログインID・パスワード・セッションCookie・観測データは保存しない。
 * 機器の選択状態（チェック）はこのキーには保存しない（画面を閉じると解除される）。
 *
 * キー: ondotori.homeFilters.v1
 */


const FILTER_STORAGE_KEY = 'ondotori.homeFilters.v1';

const SERIES_VALUES: ReadonlyArray<SeriesId | 'all'> = ['all', 'tr7', 'rtr500b', 'rtr500', 'other'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function oneOf<T extends string>(value: unknown, allowed: ReadonlyArray<T>): T | null {
  return typeof value === 'string' && (allowed as ReadonlyArray<string>).includes(value) ? (value as T) : null;
}


/** 保存された絞り込み条件を読み出す（壊れている場合は既定値） */
export function loadFilters(): HomeFilterState {
  const store = storage();
  if (!store) return { ...DEFAULT_FILTERS };
  try {
    const parsed: unknown = JSON.parse(store.getItem(FILTER_STORAGE_KEY) ?? 'null');
    if (!isRecord(parsed)) return { ...DEFAULT_FILTERS };
    return {
      series: oneOf(parsed.series, SERIES_VALUES) ?? 'all',
      data: oneOf(parsed.data, DATA_FILTERS.map((option) => option.key)) ?? 'all',
      health: oneOf(parsed.health, HEALTH_FILTERS.map((option) => option.key)) ?? 'all',
      selection: oneOf(parsed.selection, SELECTION_FILTERS.map((option) => option.key)) ?? 'all',
      search: typeof parsed.search === 'string' ? parsed.search.slice(0, 120) : '',
      showHidden: parsed.showHidden === true,
    };
  } catch {
    return { ...DEFAULT_FILTERS };
  }
}

export function saveFilters(state: HomeFilterState): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(
      FILTER_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        series: state.series,
        data: state.data,
        health: state.health,
        selection: state.selection,
        search: state.search.slice(0, 120),
        showHidden: state.showHidden,
      }),
    );
  } catch {
    // 保存できない場合も画面上の条件は保持する
  }
}

export function clearFilters(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEY);
  } catch {
    // 何もしない
  }
}

export type { DataFilter, HealthFilter, SelectionFilter };

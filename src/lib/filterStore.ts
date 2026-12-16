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

import type { SeriesId } from './models';
import {
  DATA_FILTERS,
  DEFAULT_FILTERS,
  HEALTH_FILTERS,
  SELECTION_FILTERS,
  type DataFilter,
  type HealthFilter,
  type HomeFilterState,
  type SelectionFilter,
} from './deviceFilter';

const STORAGE_KEY = 'ondotori.homeFilters.v1';

const SERIES_VALUES: ReadonlyArray<SeriesId | 'all'> = ['all', 'tr7', 'rtr500b', 'rtr500', 'other'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function oneOf<T extends string>(value: unknown, allowed: ReadonlyArray<T>): T | null {
  return typeof value === 'string' && (allowed as ReadonlyArray<string>).includes(value) ? (value as T) : null;
}

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 保存された絞り込み条件を読み出す（壊れている場合は既定値） */
export function loadFilters(): HomeFilterState {
  const store = storage();
  if (!store) return { ...DEFAULT_FILTERS };
  try {
    const parsed: unknown = JSON.parse(store.getItem(STORAGE_KEY) ?? 'null');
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
      STORAGE_KEY,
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

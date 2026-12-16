/**
 * v1.1.4 ホーム画面の絞り込みロジック（ブラウザ側の純粋関数）
 *
 * 絞り込みは「登録情報」と「保存済みの診断結果」だけを材料にする。
 * フィルターを変更してもAPIは呼ばない。
 * 未診断の機器も一覧から消さない（フィルターが「すべて」のときは必ず表示する）。
 *
 *   通常表示設定  : 通常表示 / 通常非表示（機器管理で設定。登録情報は削除しない）
 *   シリーズ      : すべて / TR7 / RTR500B / RTR-500
 *   通信状態      : 正常更新 / 更新遅延 / 通信エラー / 停止疑い / 不明
 *   観測データ取得: 取得可能 / 過去データ取得可能 / データなし / 取得失敗 / API未対応 / 未確認
 *   選択状態      : すべて / 選択済み / 未選択
 *   検索          : 機器名称・型番・シリアル番号
 *
 * このファイルは DOM / localStorage に依存しない（Node でのロジック検証に使う）。
 */

import type { DiagnosisRecord, MonthlyDevice } from '../types';
import type { SeriesId } from './models';
import { SERIES } from './models';
import { filterDevices } from './diagnosis';

/** データ取得可否の絞り込みキー（未診断 = 診断結果なし） */
export type DataFilter = 'all' | 'ok' | 'past' | 'fail' | 'none' | 'undiagnosed' | 'unknown' | 'unsupported';

/** 通信状態の絞り込みキー */
export type HealthFilter = 'all' | 'normal' | 'delayed' | 'error' | 'stopped' | 'unknown';

/** 選択状態の絞り込みキー */
export type SelectionFilter = 'all' | 'selected' | 'unselected';

/** 絞り込み条件として扱う項目（チップ表示・個別解除に使う） */
export type FilterKey = 'series' | 'data' | 'health' | 'selection' | 'search' | 'showHidden';

export interface HomeFilterState {
  series: SeriesId | 'all';
  data: DataFilter;
  health: HealthFilter;
  selection: SelectionFilter;
  search: string;
  /** true = 通常非表示に設定した機器も一覧に表示する */
  showHidden: boolean;
}

export const DEFAULT_FILTERS: HomeFilterState = {
  series: 'all',
  data: 'all',
  health: 'all',
  selection: 'all',
  search: '',
  showHidden: false,
};

export const DATA_FILTERS: ReadonlyArray<{ key: DataFilter; label: string }> = [
  { key: 'all', label: 'すべて' },
  { key: 'ok', label: '取得可能' },
  { key: 'past', label: '過去データのみ' },
  { key: 'fail', label: '取得失敗' },
  { key: 'none', label: 'データなし' },
  { key: 'undiagnosed', label: '未診断' },
  { key: 'unknown', label: '未確認' },
  { key: 'unsupported', label: '未対応' },
];

export const HEALTH_FILTERS: ReadonlyArray<{ key: HealthFilter; label: string }> = [
  { key: 'all', label: 'すべて' },
  { key: 'normal', label: '正常' },
  { key: 'delayed', label: '更新遅延' },
  { key: 'error', label: '通信エラー' },
  { key: 'stopped', label: '停止疑い' },
  { key: 'unknown', label: '不明' },
];

export const SELECTION_FILTERS: ReadonlyArray<{ key: SelectionFilter; label: string }> = [
  { key: 'all', label: 'すべて' },
  { key: 'selected', label: '選択済み' },
  { key: 'unselected', label: '未選択' },
];

/** データ取得可否の判定（record が null = 未診断） */
export function matchesDataFilter(record: DiagnosisRecord | null, key: DataFilter): boolean {
  if (key === 'all') return true;
  if (!record) return key === 'undiagnosed';
  if (key === 'undiagnosed') return false;
  return record.data === key;
}

/** 通信状態の判定（未診断の機器はどの状態にも一致しない＝「すべて」でのみ表示） */
export function matchesHealthFilter(record: DiagnosisRecord | null, key: HealthFilter): boolean {
  if (key === 'all') return true;
  if (!record) return false;
  return record.health === key;
}

/** 選択状態の判定 */
export function matchesSelection(deviceId: string, selectedIds: string[], key: SelectionFilter): boolean {
  if (key === 'all') return true;
  const selected = selectedIds.includes(deviceId);
  return key === 'selected' ? selected : !selected;
}

/** 通常表示の設定（未設定の既存データは「通常表示」として扱う） */
export function isDefaultVisible(device: MonthlyDevice): boolean {
  return device.visibleByDefault !== false;
}

/** 通常非表示に設定されている機器 */
export function hiddenDevices(devices: MonthlyDevice[]): MonthlyDevice[] {
  return devices.filter((device) => !isDefaultVisible(device));
}

/**
 * データ取得可否・通信状態以外の条件（通常表示設定・シリーズ・検索・選択状態）を適用した集合。
 * データ取得可否・通信状態の台数はこの集合を母数に数える（自分の条件で自分を隠さないため）。
 */
export function scopeDevices(
  devices: MonthlyDevice[],
  state: HomeFilterState,
  selectedIds: string[] = [],
): MonthlyDevice[] {
  return filterDevices(devices, state.series, state.search).filter((device) => {
    if (!state.showHidden && !isDefaultVisible(device)) return false;
    return matchesSelection(device.id, selectedIds, state.selection);
  });
}

/** 5つの条件（通常表示設定を含む）をすべて組み合わせて絞り込む */
export function selectDevices(
  devices: MonthlyDevice[],
  records: Record<string, DiagnosisRecord>,
  state: HomeFilterState,
  selectedIds: string[] = [],
): MonthlyDevice[] {
  return scopeDevices(devices, state, selectedIds).filter((device) => {
    const record = records[device.serialNumber] ?? null;
    return matchesDataFilter(record, state.data) && matchesHealthFilter(record, state.health);
  });
}

/** データ取得可否ごとの台数（フィルターの選択肢に併記する） */
export function countByData(
  scope: MonthlyDevice[],
  records: Record<string, DiagnosisRecord>,
): Record<DataFilter, number> {
  const counts = {} as Record<DataFilter, number>;
  for (const option of DATA_FILTERS) {
    counts[option.key] = scope.filter((device) =>
      matchesDataFilter(records[device.serialNumber] ?? null, option.key),
    ).length;
  }
  return counts;
}

/** 通信状態ごとの台数 */
export function countByHealth(
  scope: MonthlyDevice[],
  records: Record<string, DiagnosisRecord>,
): Record<HealthFilter, number> {
  const counts = {} as Record<HealthFilter, number>;
  for (const option of HEALTH_FILTERS) {
    counts[option.key] = scope.filter((device) =>
      matchesHealthFilter(records[device.serialNumber] ?? null, option.key),
    ).length;
  }
  return counts;
}

/** 適用中の条件（チップ表示用）。条件が無ければ空配列 */
export function activeFilters(state: HomeFilterState): Array<{ key: FilterKey; label: string }> {
  const chips: Array<{ key: FilterKey; label: string }> = [];
  if (state.series !== 'all') {
    const label = SERIES.find((item) => item.id === state.series)?.label ?? state.series;
    chips.push({ key: 'series', label: `シリーズ: ${label}` });
  }
  if (state.data !== 'all') {
    const label = DATA_FILTERS.find((item) => item.key === state.data)?.label ?? state.data;
    chips.push({ key: 'data', label: `データ取得可否: ${label}` });
  }
  if (state.health !== 'all') {
    const label = HEALTH_FILTERS.find((item) => item.key === state.health)?.label ?? state.health;
    chips.push({ key: 'health', label: `通信状態: ${label}` });
  }
  if (state.selection !== 'all') {
    const label = SELECTION_FILTERS.find((item) => item.key === state.selection)?.label ?? state.selection;
    chips.push({ key: 'selection', label: `選択状態: ${label}` });
  }
  if (state.search.trim()) chips.push({ key: 'search', label: `検索: 「${state.search.trim()}」` });
  if (state.showHidden) chips.push({ key: 'showHidden', label: '非表示機器も表示' });
  return chips;
}

/* ===== 診断結果の鮮度 ===== */

/** この時間を過ぎた診断結果は「古い結果」として注意表示する（現在の通信状態としては扱わない） */
export const STALE_AFTER_SECONDS = 24 * 3600;

export function isStaleRecord(
  record: DiagnosisRecord,
  nowSeconds: number,
  maxAgeSeconds: number = STALE_AFTER_SECONDS,
): boolean {
  if (!Number.isFinite(record.lastDiagnosedAt) || record.lastDiagnosedAt <= 0) return false;
  return nowSeconds - record.lastDiagnosedAt > maxAgeSeconds;
}

/**
 * 月次CSV・観測データ取得の対象になり得る機器か。
 * 親機（計測値なし）と無効な機器は対象外（診断そのものは無効な機器を除いて実行できる）。
 * 通信状態・データ取得可否では対象を除外しない（過去データを取得できる場合があるため）。
 */
export function isWorkTarget(device: MonthlyDevice): boolean {
  return device.role !== 'base' && device.enabled;
}

export function workTargets(devices: MonthlyDevice[]): MonthlyDevice[] {
  return devices.filter(isWorkTarget);
}

/** 選択状態の整合（削除・無効化された機器を選択から外す） */
export function pruneSelection(selectedIds: string[], devices: MonthlyDevice[]): string[] {
  const byId = new Map(devices.map((device) => [device.id, device]));
  const next = selectedIds.filter((id) => byId.has(id));
  return next.length === selectedIds.length ? selectedIds : next;
}

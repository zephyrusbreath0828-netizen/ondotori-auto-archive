/**
 * v1.1.4 ホーム画面の絞り込みロジック（ブラウザ側の純粋関数）
 *
 * 絞り込みは「保存済みの診断結果」だけを材料にする。フィルターを変更してもAPIは呼ばない。
 * 未診断の機器も一覧から消さない（フィルターが「すべて」のときは必ず表示する）。
 *
 *   API接続状態   : 成功 / 失敗 / 未確認
 *   通信状態      : 正常更新 / 更新遅延 / 通信エラー / 停止疑い / 不明
 *   観測データ取得: 取得可能 / 過去データ取得可能 / データなし / 取得失敗 / API未対応 / 未確認
 *
 * このファイルは DOM / localStorage に依存しない（Node でのロジック検証に使う）。
 */

import type { DiagnosisRecord, MonthlyDevice } from '../types';
import type { SeriesId } from './models';
import { filterDevices } from './diagnosis';

/** データ取得可否の絞り込みキー（未診断 = 診断結果なし） */
export type DataFilter = 'all' | 'ok' | 'past' | 'fail' | 'none' | 'undiagnosed' | 'unknown' | 'unsupported';

/** 通信状態の絞り込みキー */
export type HealthFilter = 'all' | 'normal' | 'delayed' | 'error' | 'stopped' | 'unknown';

export interface HomeFilterState {
  series: SeriesId | 'all';
  data: DataFilter;
  health: HealthFilter;
  search: string;
}

export const DEFAULT_FILTERS: HomeFilterState = {
  series: 'all',
  data: 'all',
  health: 'all',
  search: '',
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

/** シリーズ・検索・データ取得可否・通信状態を組み合わせて絞り込む */
export function selectDevices(
  devices: MonthlyDevice[],
  records: Record<string, DiagnosisRecord>,
  state: HomeFilterState,
): MonthlyDevice[] {
  const bySeriesAndSearch = filterDevices(devices, state.series, state.search);
  return bySeriesAndSearch.filter((device) => {
    const record = records[device.serialNumber] ?? null;
    return matchesDataFilter(record, state.data) && matchesHealthFilter(record, state.health);
  });
}

/** データ取得可否ごとの台数（フィルターの選択肢に併記する） */
export function countByData(
  devices: MonthlyDevice[],
  records: Record<string, DiagnosisRecord>,
): Record<DataFilter, number> {
  const counts = {} as Record<DataFilter, number>;
  for (const option of DATA_FILTERS) {
    counts[option.key] = devices.filter((device) =>
      matchesDataFilter(records[device.serialNumber] ?? null, option.key),
    ).length;
  }
  return counts;
}

/** 通信状態ごとの台数 */
export function countByHealth(
  devices: MonthlyDevice[],
  records: Record<string, DiagnosisRecord>,
): Record<HealthFilter, number> {
  const counts = {} as Record<HealthFilter, number>;
  for (const option of HEALTH_FILTERS) {
    counts[option.key] = devices.filter((device) =>
      matchesHealthFilter(records[device.serialNumber] ?? null, option.key),
    ).length;
  }
  return counts;
}

/**
 * 月次CSV・観測データ取得の対象になり得る機器か。
 * 親機（計測値なし）と無効な機器は対象外（診断そのものは無効な機器を除いて実行できる）。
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

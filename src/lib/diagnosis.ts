/**
 * v1.1.3 手動診断の判定ロジック（ブラウザ側の純粋関数）
 *
 * 診断は「利用者がボタンを押したとき」だけ実行する（起動時の自動診断はしない）。
 * 判定には公式APIから取得できた情報だけを使い、推測で「正常」と断定しない。
 *
 *   API接続状態   : 成功 / 失敗 / 未確認
 *   機器通信状態  : 正常更新 / 更新遅延 / 通信エラー / 停止疑い / 不明
 *   観測データ取得: 取得可能 / 過去データ取得可能 / データなし / 取得失敗 / API未対応 / 未確認
 *
 * 直近の記録データが0件でも、過去（最大31日）にデータがあれば
 * 「過去データ取得可能」とし、直ちに取得不可とは判定しない。
 *
 * このファイルは DOM / localStorage に依存しない（Node でのロジック検証に使う）。
 */

import type {
  DeviceHealth,
  DeviceStatusItem,
  DiagnosisApiState,
  DiagnosisDataState,
  DiagnosisDetail,
  DiagnosisRecord,
  MonthlyDevice,
} from '../types';
import { isErrorValue } from './deviceStatus';
import { effectiveSeries } from './seriesResolve';
import { seriesLabel, type SeriesId } from './models';

export type SeriesFilter = SeriesId | 'all';

/* ===== 表示ラベル・色 ===== */

export const API_STATE_LABEL: Record<DiagnosisApiState, string> = {
  ok: '成功',
  fail: '失敗',
  unknown: '未確認',
};

export const API_STATE_TONE: Record<DiagnosisApiState, string> = {
  ok: 'border-ok/30 bg-ok/[0.07] text-ok',
  fail: 'border-err/30 bg-err/[0.06] text-err',
  unknown: 'border-line bg-paper text-ink-mute',
};

export const DATA_STATE_LABEL: Record<DiagnosisDataState, string> = {
  ok: '取得可能',
  past: '過去データ取得可能',
  none: 'データなし',
  fail: '取得失敗',
  unsupported: 'API未対応',
  unknown: '未確認',
};

export const DATA_STATE_TONE: Record<DiagnosisDataState, string> = {
  ok: 'border-ok/30 bg-ok/[0.07] text-ok',
  past: 'border-warn/30 bg-warn/[0.07] text-warn',
  none: 'border-line bg-paper text-ink-mute',
  fail: 'border-err/30 bg-err/[0.06] text-err',
  unsupported: 'border-warn/30 bg-warn/[0.07] text-warn',
  unknown: 'border-line bg-paper text-ink-mute',
};

/* ===== 通信状態の判定 ===== */

export type IntervalBasis = 'setting' | 'estimated' | 'none';

export interface HealthVerdict {
  health: DeviceHealth;
  reason: string;
  basis: IntervalBasis;
}

/** 記録間隔を決める（設定値 → 直近データからの推定値 → 不明） */
export function resolveInterval(
  device: MonthlyDevice,
  item: DeviceStatusItem | null,
): { seconds: number | null; basis: IntervalBasis } {
  const setting = device.intervalMinutes;
  if (setting !== null && setting !== undefined && Number.isFinite(setting) && setting >= 1) {
    return { seconds: Math.max(60, Math.round(setting * 60)), basis: 'setting' };
  }
  const estimated = item?.estimatedIntervalSeconds ?? null;
  if (estimated !== null && Number.isFinite(estimated) && estimated >= 60) {
    return { seconds: estimated, basis: 'estimated' };
  }
  return { seconds: null, basis: 'none' };
}

function formatDelay(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)}分`;
  if (seconds < 86400) return `${Math.round((seconds / 3600) * 10) / 10}時間`;
  return `${Math.round((seconds / 86400) * 10) / 10}日`;
}

function intervalText(seconds: number, basis: IntervalBasis): string {
  const minutes = Math.round(seconds / 60);
  return `${basis === 'estimated' ? '推定' : ''}${minutes}分`;
}

/** 24時間を超える遅れは、記録間隔に関わらず停止疑い */
const ALWAYS_STOPPED_SECONDS = 24 * 3600;

/**
 * 1台分の通信状態を判定する。
 * - 親機（base）は計測値を持たないため判定しない
 * - 記録間隔が設定も推定もできない場合は、24時間以上の遅れだけを「停止疑い」とし、
 *   それ以外は「不明」とする（推測で正常と判定しない）
 */
export function diagnoseHealth(
  device: MonthlyDevice,
  item: DeviceStatusItem | null,
  nowSeconds: number,
): HealthVerdict {
  if (device.role === 'base') {
    return {
      health: 'unknown',
      reason: '親機（ベースユニット）は計測値を持ちません。子機を診断してください。',
      basis: 'none',
    };
  }
  if (!item) {
    return { health: 'unknown', reason: '状態を取得できませんでした。', basis: 'none' };
  }
  if (item.error) {
    return { health: 'error', reason: item.error, basis: 'none' };
  }
  if (!item.found) {
    return {
      health: 'unknown',
      reason: 'WebStorage の登録機器一覧に、このシリアル番号の機器が見つかりませんでした。',
      basis: 'none',
    };
  }
  if (item.lastValues.some((value) => isErrorValue(value))) {
    return {
      health: 'error',
      reason: '計測エラー値（E0〜E3）を受信しています。センサーの接続を確認してください。',
      basis: 'none',
    };
  }

  const interval = resolveInterval(device, item);
  const reference = item.currentAt ?? item.recordAt;
  if (reference === null) {
    return { health: 'unknown', reason: '最終更新時刻を取得できませんでした。', basis: interval.basis };
  }

  const delay = Math.max(0, nowSeconds - reference);
  if (delay >= ALWAYS_STOPPED_SECONDS) {
    return {
      health: 'stopped',
      reason: `最終更新から${formatDelay(delay)}。24時間以上更新されていません。`,
      basis: interval.basis,
    };
  }
  if (interval.seconds === null) {
    return {
      health: 'unknown',
      reason: `最終更新から${formatDelay(delay)}。記録間隔が不明なため、正常・遅延の判定はしていません。`,
      basis: 'none',
    };
  }

  const normalLimit = Math.max(interval.seconds * 2, 20 * 60);
  const delayedLimit = Math.max(interval.seconds * 12, 6 * 3600);
  if (delay <= normalLimit) {
    return {
      health: 'normal',
      reason: `最終更新から${formatDelay(delay)}（記録間隔${intervalText(interval.seconds, interval.basis)}）`,
      basis: interval.basis,
    };
  }
  if (delay <= delayedLimit) {
    return {
      health: 'delayed',
      reason: `最終更新から${formatDelay(delay)}。記録間隔${intervalText(interval.seconds, interval.basis)}に対して遅れています。`,
      basis: interval.basis,
    };
  }
  return {
    health: 'stopped',
    reason: `最終更新から${formatDelay(delay)}。長期間更新されていません。`,
    basis: interval.basis,
  };
}

/* ===== 観測データ取得可否の判定 ===== */

export interface DataProbe {
  label: string;
  rows: number;
  failed: boolean;
}

/** 直近データが0件のときに確認する過去期間（少量のデータだけを取得する） */
export const PROBE_WINDOWS: Array<{ key: string; label: string; seconds: number }> = [
  { key: '7d', label: '直近7日', seconds: 7 * 86400 },
  { key: '31d', label: '直近31日', seconds: 31 * 86400 },
];

export interface DataVerdict {
  data: DiagnosisDataState;
  message: string;
}

export function evaluateData(
  device: MonthlyDevice,
  item: DeviceStatusItem | null,
  probes: DataProbe[],
): DataVerdict {
  if (device.role === 'base') {
    return {
      data: 'unsupported',
      message: '親機（ベースユニット）は計測値を持ちません。子機を診断してください。',
    };
  }
  if (!item) {
    return { data: 'unknown', message: '観測データの取得可否を確認できませんでした。' };
  }
  if (!item.found) {
    return {
      data: 'none',
      message: 'WebStorage の登録機器一覧に見つかりません。シリアル番号と登録状況を確認してください。',
    };
  }
  if (item.error) {
    return { data: 'fail', message: item.error };
  }
  if (!item.recordSupported) {
    return {
      data: 'unsupported',
      message:
        'この機種は履歴データ（/devices/data）の対象外です。現在値のみ取得できます（月次CSVは作成できません）。',
    };
  }

  const count = item.recordCount ?? 0;
  if (count > 0) {
    return {
      data: 'ok',
      message: `直近の記録データを ${count.toLocaleString('ja-JP')} 件取得できました。`,
    };
  }

  if (probes.length === 0) {
    return { data: 'none', message: '直近の記録データは0件でした。' };
  }

  const hit = probes.find((probe) => !probe.failed && probe.rows > 0);
  if (hit) {
    return {
      data: 'past',
      message: `直近の記録データは0件ですが、${hit.label}に観測データがあります（${hit.rows.toLocaleString(
        'ja-JP',
      )} 件）。過去データは取得できます。`,
    };
  }

  if (probes.every((probe) => probe.failed)) {
    return {
      data: 'unknown',
      message: '過去データの確認に失敗しました。時間をおいて再診断してください（取得不可とは判定していません）。',
    };
  }

  const checked = probes.map((probe) => probe.label).join('・');
  return {
    data: 'none',
    message: `直近の記録データは0件で、${checked}にも観測データが見つかりませんでした（それ以前は未確認）。`,
  };
}

/* ===== 診断結果の組み立て ===== */

export function makeRecord(
  device: MonthlyDevice,
  item: DeviceStatusItem | null,
  nowSeconds: number,
  probes: DataProbe[],
): DiagnosisRecord {
  const health = diagnoseHealth(device, item, nowSeconds);
  const data = evaluateData(device, item, probes);
  const interval = resolveInterval(device, item);

  const detail: DiagnosisDetail | null = item
    ? {
        found: item.found,
        currentAt: item.currentAt,
        recordAt: item.recordAt,
        recordCount: item.recordCount,
        battery: item.battery,
        intervalSeconds: interval.seconds,
        intervalBasis: interval.basis,
        lastValues: item.lastValues,
        recordSupported: item.recordSupported,
      }
    : null;

  return {
    serial: device.serialNumber,
    lastDiagnosedAt: nowSeconds,
    api: 'ok',
    health: health.health,
    data: data.data,
    errorKind: item?.error ? 'upstream' : null,
    errorMessage: item?.error ?? null,
    healthReason: health.reason,
    dataMessage: data.message,
    detail,
  };
}

/** API接続に失敗した機器の結果（他の機器の結果は消去しない） */
export function failureRecord(
  device: MonthlyDevice,
  errorKind: string,
  errorMessage: string,
  nowSeconds: number,
): DiagnosisRecord {
  return {
    serial: device.serialNumber,
    lastDiagnosedAt: nowSeconds,
    api: 'fail',
    health: 'unknown',
    data: 'fail',
    errorKind,
    errorMessage,
    healthReason: 'API接続に失敗したため、通信状態は判定していません。',
    dataMessage: errorMessage,
    detail: null,
  };
}

/** 中止したときに「未診断」を明示するための結果（保存はしない） */
export function pendingLabel(record: DiagnosisRecord | null): string {
  return record ? '前回診断結果' : '未診断';
}

/* ===== 一覧・対象の絞り込み ===== */

const PARENT_MODEL_FALLBACK = '親機';

/** 「親機名（型番／シリアル）」表記（未設定は「—」） */
export function parentCompact(device: MonthlyDevice, all: MonthlyDevice[]): string {
  if (device.parents.length === 0) return '—';
  const bySerial = new Map(all.map((item) => [item.serialNumber, item]));
  return device.parents
    .map((parent) => {
      const registered = bySerial.get(parent.serial);
      const name = registered?.deviceName ?? '';
      const model = parent.model || registered?.model || PARENT_MODEL_FALLBACK;
      return name ? `${name}（${model}／${parent.serial}）` : `${model} ${parent.serial}`;
    })
    .join(' / ');
}

export function seriesOfDevice(device: MonthlyDevice, all: MonthlyDevice[]): string {
  return seriesLabel(effectiveSeries(device, all));
}

function haystack(device: MonthlyDevice, all: MonthlyDevice[]): string {
  const bySerial = new Map(all.map((item) => [item.serialNumber, item]));
  const parents = device.parents
    .map((parent) => `${parent.model} ${parent.serial} ${bySerial.get(parent.serial)?.deviceName ?? ''}`)
    .join(' ');
  return [
    device.deviceName,
    device.model,
    device.serialNumber,
    device.location,
    device.note,
    parents,
  ]
    .join(' ')
    .toLowerCase();
}

/** 一覧の絞り込み（シリーズ＋検索）。無効な機器も一覧には表示する */
export function filterDevices(
  devices: MonthlyDevice[],
  series: SeriesFilter,
  search: string,
): MonthlyDevice[] {
  const needle = search.trim().toLowerCase();
  return devices.filter((device) => {
    if (series !== 'all' && effectiveSeries(device, devices) !== series) return false;
    if (!needle) return true;
    return haystack(device, devices).includes(needle);
  });
}

/** 診断対象（有効な機器だけ） */
export function diagnosable(devices: MonthlyDevice[]): MonthlyDevice[] {
  return devices.filter((device) => device.enabled);
}

/** 同時に扱う機器の上限（1リクエストあたり） */
export const GROUP_SIZE = 2;

export function chunkDevices(devices: MonthlyDevice[], size = GROUP_SIZE): MonthlyDevice[][] {
  const groups: MonthlyDevice[][] = [];
  for (let index = 0; index < devices.length; index += size) {
    groups.push(devices.slice(index, index + size));
  }
  return groups;
}

/* ===== 集計 ===== */

export interface DiagnosisSummary {
  total: number;
  enabled: number;
  diagnosed: number;
  apiOk: number;
  apiFail: number;
  dataOk: number;
  unsupported: number;
}

export function summarise(
  devices: MonthlyDevice[],
  records: Record<string, DiagnosisRecord>,
): DiagnosisSummary {
  const summary: DiagnosisSummary = {
    total: devices.length,
    enabled: devices.filter((device) => device.enabled).length,
    diagnosed: 0,
    apiOk: 0,
    apiFail: 0,
    dataOk: 0,
    unsupported: 0,
  };
  for (const device of devices) {
    const record = records[device.serialNumber];
    if (!record) continue;
    summary.diagnosed += 1;
    if (record.api === 'ok') summary.apiOk += 1;
    if (record.api === 'fail') summary.apiFail += 1;
    if (record.data === 'ok' || record.data === 'past') summary.dataOk += 1;
    if (record.data === 'unsupported') summary.unsupported += 1;
  }
  return summary;
}

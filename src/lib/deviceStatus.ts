/**
 * v1.1.1 通信状態の判定（ブラウザ側の純粋ロジック）
 *
 * 状態は5種類に区別する:
 *   正常更新 / 更新遅延 / 通信エラー / 停止疑い / 状態不明
 *
 * - 「現在値の最終更新（currentAt）」と「記録データの最終日時（recordAt）」は別情報
 * - 記録間隔が未設定のときは、時間差だけで正常・異常を断定しない
 * - 判定に使う基準時刻は API から取得した値のみ（初期登録時の固定値は使わない）
 * - 親機（base）は計測チャンネルを持たないため判定しない
 */

import type { DeviceHealth, DeviceStatusItem, MonthlyDevice } from '../types';

export const HEALTH_LABEL: Record<DeviceHealth, string> = {
  normal: '正常更新',
  delayed: '更新遅延',
  error: '通信エラー',
  stopped: '停止疑い',
  unknown: '状態不明',
};

export const HEALTH_TONE: Record<DeviceHealth, string> = {
  normal: 'border-ok/30 bg-ok/[0.07] text-ok',
  delayed: 'border-warn/30 bg-warn/[0.07] text-warn',
  error: 'border-err/25 bg-err/[0.06] text-err',
  stopped: 'border-err/40 bg-err/[0.10] text-err',
  unknown: 'border-line bg-paper text-ink-mute',
};

export interface HealthVerdict {
  health: DeviceHealth;
  reason: string;
}

/** 正常とみなす遅延の上限（間隔の2倍、ただし最低20分） */
export function normalDelaySeconds(intervalSeconds: number): number {
  return Math.max(intervalSeconds * 2, 20 * 60);
}

/** 更新遅延の上限（間隔の12倍、ただし最低6時間） */
export function delayedDelaySeconds(intervalSeconds: number): number {
  return Math.max(intervalSeconds * 12, 6 * 3600);
}

/** 24時間を超える遅れは、間隔設定に関わらず停止疑い */
const ALWAYS_STOPPED_SECONDS = 24 * 3600;

function formatDelay(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)}分`;
  if (seconds < 86400) return `${Math.round((seconds / 3600) * 10) / 10}時間`;
  return `${Math.round((seconds / 86400) * 10) / 10}日`;
}

/** E0〜E3 の計測エラー値か */
export function isErrorValue(value: string | null | undefined): boolean {
  return typeof value === 'string' && /^E[0-9]$/i.test(value.trim());
}

/**
 * 1台分の判定。
 * @param status APIから取得した状態（未取得は null）
 * @param nowSeconds 判定時刻（UNIX秒）
 */
export function judgeHealth(
  device: MonthlyDevice,
  status: DeviceStatusItem | null | undefined,
  nowSeconds: number,
): HealthVerdict {
  if (device.role === 'base') {
    return {
      health: 'unknown',
      reason: '親機（ベースユニット）は計測値を持ちません。子機の状態を確認してください。',
    };
  }
  if (!status) {
    return { health: 'unknown', reason: 'まだ状態を確認していません。「状態を更新」を押してください。' };
  }
  if (status.error) {
    return { health: 'error', reason: status.error };
  }
  if (!status.found) {
    return {
      health: 'unknown',
      reason: 'WebStorage の登録機器一覧に、このシリアル番号の機器が見つかりませんでした。',
    };
  }
  if (status.lastValues.some((value) => isErrorValue(value))) {
    return {
      health: 'error',
      reason: '計測エラー値（E0〜E3）を受信しています。センサーの接続を確認してください。',
    };
  }

  const intervalMinutes = device.intervalMinutes;
  if (intervalMinutes === null || intervalMinutes === undefined) {
    return {
      health: 'unknown',
      reason: '記録間隔が未設定のため判定していません。最終更新のみ表示します。',
    };
  }

  const intervalSeconds = Math.max(60, intervalMinutes * 60);
  const reference = status.currentAt ?? status.recordAt;
  if (reference === null) {
    return { health: 'unknown', reason: '最終更新時刻を取得できませんでした。' };
  }

  const delay = Math.max(0, nowSeconds - reference);
  if (delay >= ALWAYS_STOPPED_SECONDS) {
    return {
      health: 'stopped',
      reason: `最終更新から${formatDelay(delay)}。24時間以上更新されていません。`,
    };
  }
  if (delay <= normalDelaySeconds(intervalSeconds)) {
    return {
      health: 'normal',
      reason: `最終更新から${formatDelay(delay)}（記録間隔${intervalMinutes}分）`,
    };
  }
  if (delay <= delayedDelaySeconds(intervalSeconds)) {
    return {
      health: 'delayed',
      reason: `最終更新から${formatDelay(delay)}。記録間隔${intervalMinutes}分に対して遅れています。`,
    };
  }
  return {
    health: 'stopped',
    reason: `最終更新から${formatDelay(delay)}。長期間更新されていません。`,
  };
}

/** 直近データのunixtime列から記録間隔の中央値を推定する（推定値。設定値の代わりには使わない） */
export function estimateIntervalSeconds(times: number[]): number | null {
  const sorted = [...new Set(times)].sort((a, b) => a - b);
  const diffs: number[] = [];
  for (let index = 1; index < sorted.length; index += 1) {
    const diff = sorted[index] - sorted[index - 1];
    if (diff >= 1 && diff <= 86400) diffs.push(diff);
  }
  if (diffs.length === 0) return null;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

/** 「2026/12/16 10:40」形式（status が無い場合は「—」） */
export function statusTimeLabel(unix: number | null | undefined): string {
  if (unix === null || unix === undefined || !Number.isFinite(unix)) return '—';
  const date = new Date((unix + 9 * 3600) * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} ${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}`;
}

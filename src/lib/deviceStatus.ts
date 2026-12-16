/**
 * v1.1.1 稼働状態の判定（ブラウザ側の純粋ロジック）
 *
 * - 「現在値の最終更新」と「記録データの最終日時」は別の情報として扱う
 * - 記録間隔（送信間隔）が未設定のときは、時間差だけで正常・異常を断定しない
 * - 判定に使う基準時刻は API から取得した値のみ（初期登録時の固定値は使わない）
 */

import type { DeviceHealth, DeviceStatusItem, MonthlyDevice } from '../types';

export const HEALTH_LABEL: Record<DeviceHealth, string> = {
  normal: '正常',
  attention: '注意',
  stopped: '停止疑い',
  unknown: '不明',
};

export const HEALTH_TONE: Record<DeviceHealth, string> = {
  normal: 'border-ok/30 bg-ok/[0.07] text-ok',
  attention: 'border-warn/30 bg-warn/[0.07] text-warn',
  stopped: 'border-err/30 bg-err/[0.06] text-err',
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

/** 注意とみなす遅延の上限（間隔の12倍、ただし最低6時間） */
export function attentionDelaySeconds(intervalSeconds: number): number {
  return Math.max(intervalSeconds * 12, 6 * 3600);
}

function formatDelay(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)}分`;
  if (seconds < 86400) return `${Math.round((seconds / 3600) * 10) / 10}時間`;
  return `${Math.round((seconds / 86400) * 10) / 10}日`;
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
  if (!status) {
    return { health: 'unknown', reason: 'まだ状態を確認していません。「状態を更新」を押してください。' };
  }
  if (status.error) {
    return { health: 'unknown', reason: status.error };
  }
  if (!status.found) {
    return { health: 'unknown', reason: 'WebStorage にこのシリアル番号の機器が見つかりませんでした。' };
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
  const normalMax = normalDelaySeconds(intervalSeconds);
  const attentionMax = attentionDelaySeconds(intervalSeconds);

  if (delay <= normalMax) {
    return {
      health: 'normal',
      reason: `最終更新から${formatDelay(delay)}（記録間隔${intervalMinutes}分）`,
    };
  }
  if (delay <= attentionMax) {
    return {
      health: 'attention',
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

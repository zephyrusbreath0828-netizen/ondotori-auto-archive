import type { VercelRequest, VercelResponse } from '@vercel/node';
import { readCredentials, wsRequest, WebStorageError } from '../lib/webstorage.js';
import { normaliseSerial } from '../lib/validate.js';
import { fail, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';

/**
 * v1.1.1 WebStorage の登録機器と稼働状態
 *
 * GET  /api/monthly/registered
 *   /v1/devices/current をシリアル指定なしで呼び、登録機器の一覧を取得する
 *   （公式API仕様のリクエスト例「1．全ての機器情報を取得する場合」に相当）
 *
 * POST /api/monthly/status  { serials: string[] }
 *   /v1/devices/current で現在値の最終測定時刻を取得し、
 *   機器ごとに /v1/devices/latest-data で記録データの最終日時を取得する
 *
 * レートリミット: /devices/current は 10回/120秒、/devices/latest-data は 60回/60秒。
 * そのため current は1リクエスト1回、latest-data は機器ごとに1.2秒間隔で順次呼ぶ。
 */

const MAX_STATUS_SERIALS = 10;
const LATEST_DELAY_MS = 1200;

interface ChannelPayload {
  num?: string;
  name?: string;
  unit?: string;
  value?: string;
}

interface DevicePayload {
  serial?: string;
  model?: string;
  name?: string;
  unixtime?: string;
  battery?: string;
  rssi?: string;
  channel?: ChannelPayload[];
  group?: { num?: string; name?: string };
}

interface CurrentResponse {
  devices?: DevicePayload[];
}

interface LatestResponse {
  serial?: string;
  model?: string;
  name?: string;
  channel?: ChannelPayload[];
  data?: Array<{ unixtime?: string; ch1?: string; ch2?: string }>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const toUnix = (value: unknown): number | null => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
};

function credentialsOrFail(res: VercelResponse): ReturnType<typeof readCredentials>['values'] | null {
  const credentials = readCredentials();
  if (!credentials.values) {
    fail(res, 500, {
      kind: 'config',
      message: 'T&D APIの認証情報が不足しています（APIキーだけでは認証できません）。',
      hint: credentials.problems.map((problem) => `${problem.name}: ${problem.reason}`).join(' / '),
    });
    return null;
  }
  return credentials.values;
}

function failUpstream(res: VercelResponse, error: unknown, fallback: string): void {
  if (error instanceof WebStorageError) {
    const status = error.kind === 'auth' ? 502 : error.httpStatus ?? 502;
    fail(res, status, {
      kind: error.kind === 'validation' ? 'validation' : error.kind,
      message: error.message,
      httpStatus: error.httpStatus,
      apiCode: error.apiCode,
      hint: error.hint,
    });
    return;
  }
  fail(res, 502, { kind: 'network', message: fallback });
}

/** GET /api/monthly/registered */
export async function listRegisteredDevices(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;

  const credentials = credentialsOrFail(res);
  if (!credentials) return;

  try {
    const response = await wsRequest<CurrentResponse>('/devices/current', {
      'api-key': credentials.apiKey,
      'login-id': credentials.loginId,
      'login-pass': credentials.loginPass,
    });

    const devices = (response.data.devices ?? [])
      .map((device) => {
        const serial = text(device.serial).toUpperCase();
        if (!/^[0-9A-Z]{8}$/.test(serial)) return null;
        return {
          serial,
          model: text(device.model),
          name: text(device.name),
          groupName: text(device.group?.name),
          unixtime: toUnix(device.unixtime),
          battery: text(device.battery) || null,
          rssi: text(device.rssi) || null,
          channels: (device.channel ?? []).map((channel, index) => ({
            num: text(channel.num) || String(index),
            name: text(channel.name),
            unit: text(channel.unit),
          })),
        };
      })
      .filter((device): device is NonNullable<typeof device> => device !== null);

    const fetchedAt = Math.floor(Date.now() / 1000);
    ok(res, { devices, fetchedAt, total: devices.length });
  } catch (error) {
    failUpstream(res, error, 'WebStorage の機器一覧を取得できませんでした。');
  }
}

/** POST /api/monthly/status */
export async function fetchDeviceStatus(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawList = Array.isArray(body.serials) ? body.serials : [];
  const serials: string[] = [];
  for (const item of rawList) {
    const parsed = normaliseSerial(item);
    if (!parsed.ok) {
      fail(res, 400, { kind: 'validation', message: parsed.message });
      return;
    }
    if (!serials.includes(parsed.serial)) serials.push(parsed.serial);
  }
  if (serials.length === 0) {
    fail(res, 400, { kind: 'validation', message: '状態を確認する機器を1台以上指定してください。' });
    return;
  }
  if (serials.length > MAX_STATUS_SERIALS) {
    fail(res, 400, {
      kind: 'validation',
      message: `一度に状態を確認できるのは${MAX_STATUS_SERIALS}台までです。台数を分けて実行してください。`,
    });
    return;
  }

  const credentials = credentialsOrFail(res);
  if (!credentials) return;

  const base = {
    'api-key': credentials.apiKey,
    'login-id': credentials.loginId,
    'login-pass': credentials.loginPass,
  };

  interface Item {
    serial: string;
    found: boolean;
    apiModel: string | null;
    apiName: string | null;
    groupName: string | null;
    currentAt: number | null;
    recordAt: number | null;
    recordCount: number | null;
    estimatedIntervalSeconds: number | null;
    battery: string | null;
    lastCh1: string | null;
    lastCh2: string | null;
    error: string | null;
  }

  const items: Item[] = [];

  try {
    const current = await wsRequest<CurrentResponse>('/devices/current', {
      ...base,
      'remote-serial': serials,
    });

    const bySerial = new Map<string, DevicePayload>();
    for (const device of current.data.devices ?? []) {
      const serial = text(device.serial).toUpperCase();
      if (serial) bySerial.set(serial, device);
    }

    for (let index = 0; index < serials.length; index += 1) {
      const serial = serials[index];
      const device = bySerial.get(serial);
      if (!device) {
        items.push({
          serial,
          found: false,
          apiModel: null,
          apiName: null,
          groupName: null,
          currentAt: null,
          recordAt: null,
          recordCount: null,
          estimatedIntervalSeconds: null,
          battery: null,
          lastCh1: null,
          lastCh2: null,
          error: null,
        });
        continue;
      }

      const item: Item = {
        serial,
        found: true,
        apiModel: text(device.model) || null,
        apiName: text(device.name) || null,
        groupName: text(device.group?.name) || null,
        currentAt: toUnix(device.unixtime),
        recordAt: null,
        recordCount: null,
        estimatedIntervalSeconds: null,
        battery: text(device.battery) || null,
        lastCh1: null,
        lastCh2: null,
        error: null,
      };

      try {
        if (index > 0) await sleep(LATEST_DELAY_MS);
        const latest = await wsRequest<LatestResponse>('/devices/latest-data', {
          ...base,
          'remote-serial': serial,
        });
        const rows: Array<{ t: number; ch1?: string; ch2?: string }> = [];
        for (const row of latest.data.data ?? []) {
          const unixtime = toUnix(row.unixtime);
          if (unixtime === null) continue;
          rows.push({ t: unixtime, ch1: row.ch1, ch2: row.ch2 });
        }
        rows.sort((a, b) => a.t - b.t);
        item.recordCount = rows.length;
        if (rows.length > 0) {
          const last = rows[rows.length - 1];
          item.recordAt = last.t;
          item.lastCh1 = last.ch1 ?? null;
          item.lastCh2 = last.ch2 ?? null;
          item.estimatedIntervalSeconds = estimateInterval(rows.map((row) => row.t));
        }
      } catch (error) {
        item.error = error instanceof WebStorageError ? error.message : '記録データの最終日時を取得できませんでした。';
      }

      items.push(item);
    }

    ok(res, { checkedAt: Math.floor(Date.now() / 1000), items });
  } catch (error) {
    failUpstream(res, error, '機器の稼働状態を取得できませんでした。');
  }
}

/** 直近データの時刻差から記録間隔の中央値を推定する（設定値の代わりには使わない） */
function estimateInterval(times: number[]): number | null {
  const unique = [...new Set(times)].sort((a, b) => a - b);
  const diffs: number[] = [];
  for (let index = 1; index < unique.length; index += 1) {
    const diff = unique[index] - unique[index - 1];
    if (diff >= 1 && diff <= 86400) diffs.push(diff);
  }
  if (diffs.length === 0) return null;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

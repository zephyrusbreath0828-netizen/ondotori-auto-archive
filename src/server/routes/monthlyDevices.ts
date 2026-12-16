import type { VercelRequest, VercelResponse } from '@vercel/node';
import { readCredentials, wsRequest, WebStorageError } from '../lib/webstorage.js';
import { normaliseSerial } from '../lib/validate.js';
import { fail, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { findModel, isDataSupported, roleOf } from '../../lib/models.js';

/**
 * v1.1.1 WebStorage の登録機器と稼働状態
 *
 * GET  /api/monthly/registered
 *   /v1/devices/current をシリアル指定なしで呼び、登録機器の一覧を取得する
 *   （公式仕様のリクエスト例「1．全ての機器情報を取得する場合」）
 *   応答の baseunit（親機情報）を使い、子機と親機の関連付けを組み立てる。
 *   同じ子機が複数の親機配下に返る場合は、シリアル番号で1台に統合し、
 *   親機の関連付けだけを複数保持する（データの二重保存をしない）。
 *
 * POST /api/monthly/status  { serials: string[] }
 *   /v1/devices/current で現在値の最終測定時刻を取得し、
 *   履歴データ取得に対応する機種のみ /v1/devices/latest-data で
 *   記録データの最終日時を取得する。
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

interface BaseUnitPayload {
  serial?: string;
  model?: string;
  name?: string;
}

interface DevicePayload {
  serial?: string;
  model?: string;
  name?: string;
  unixtime?: string;
  battery?: string;
  rssi?: string;
  channel?: ChannelPayload[];
  baseunit?: BaseUnitPayload;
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
  data?: Array<Record<string, string | undefined>>;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const toUnix = (value: unknown): number | null => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
};

const SERIAL = /^[0-9A-Z]{8}$/;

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

    interface Row {
      serial: string;
      model: string;
      name: string;
      groupName: string;
      unixtime: number | null;
      battery: string | null;
      rssi: string | null;
      channels: Array<{ num: string; name: string; unit: string }>;
      parents: Array<{ serial: string; model: string }>;
    }

    const bySerial = new Map<string, Row>();

    for (const device of response.data.devices ?? []) {
      const serial = text(device.serial).toUpperCase();
      if (!SERIAL.test(serial)) continue;

      const channels = (device.channel ?? []).map((channel, index) => ({
        num: text(channel.num) || String(index),
        name: text(channel.name),
        unit: text(channel.unit),
      }));

      const baseSerial = text(device.baseunit?.serial).toUpperCase();
      const baseModel = text(device.baseunit?.model);
      // 単体動作機器は baseunit に自分自身が入るため、自分自身は親機として扱わない
      const parents =
        SERIAL.test(baseSerial) && baseSerial !== serial ? [{ serial: baseSerial, model: baseModel }] : [];

      const existing = bySerial.get(serial);
      if (existing) {
        // 同じ子機が複数の親機配下に返る場合: 実体は1台として統合し、親機だけ増やす
        for (const parent of parents) {
          if (!existing.parents.some((item) => item.serial === parent.serial)) existing.parents.push(parent);
        }
        if (existing.unixtime === null && toUnix(device.unixtime) !== null) {
          existing.unixtime = toUnix(device.unixtime);
        }
        continue;
      }

      bySerial.set(serial, {
        serial,
        model: text(device.model),
        name: text(device.name),
        groupName: text(device.group?.name),
        unixtime: toUnix(device.unixtime),
        battery: text(device.battery) || null,
        rssi: text(device.rssi) || null,
        channels,
        parents,
      });
    }

    const devices = [...bySerial.values()];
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
    lastValues: Array<string | null>;
    recordSupported: boolean;
    error: string | null;
  }

  const items: Item[] = [];
  let latestCalls = 0;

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

    for (const serial of serials) {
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
          lastValues: [],
          recordSupported: false,
          error: null,
        });
        continue;
      }

      const apiModel = text(device.model) || null;
      const spec = findModel(apiModel);
      const role = roleOf(apiModel);
      const recordSupported = role !== 'base' && isDataSupported(apiModel);

      const item: Item = {
        serial,
        found: true,
        apiModel,
        apiName: text(device.name) || null,
        groupName: text(device.group?.name) || null,
        currentAt: toUnix(device.unixtime),
        recordAt: null,
        recordCount: null,
        estimatedIntervalSeconds: null,
        battery: text(device.battery) || null,
        lastValues: (device.channel ?? []).map((channel) => {
          const value = text(channel.value);
          return value === '' ? null : value;
        }),
        recordSupported,
        error: null,
      };

      // 履歴データの対象外機種（RTR500B / RTR-500 など）は latest-data を呼ばない。
      // 呼んでも取得できないうえ、レートリミットを消費するため。
      if (recordSupported) {
        try {
          if (latestCalls > 0) await sleep(LATEST_DELAY_MS);
          latestCalls += 1;
          const latest = await wsRequest<LatestResponse>('/devices/latest-data', {
            ...base,
            'remote-serial': serial,
          });
          const rows: Array<{ t: number; values: Array<string | null> }> = [];
          for (const row of latest.data.data ?? []) {
            const unixtime = toUnix(row.unixtime);
            if (unixtime === null) continue;
            const values: Array<string | null> = [];
            for (let index = 1; index <= 8; index += 1) {
              const value = text(row[`ch${index}`]);
              values.push(value === '' ? null : value);
            }
            while (values.length > 0 && values[values.length - 1] === null) values.pop();
            rows.push({ t: unixtime, values });
          }
          rows.sort((a, b) => a.t - b.t);
          item.recordCount = rows.length;
          if (rows.length > 0) {
            const last = rows[rows.length - 1];
            item.recordAt = last.t;
            item.lastValues = last.values;
            item.estimatedIntervalSeconds = estimateInterval(rows.map((row) => row.t));
          }
        } catch (error) {
          item.error = error instanceof WebStorageError ? error.message : '記録データの最終日時を取得できませんでした。';
        }
      } else if (spec && role !== 'base') {
        item.error = null;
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

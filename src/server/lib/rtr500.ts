/**
 * v1.7.0: 親機・子機の関連付けの保存（Upstash Redis）と RTR500B専用API の取得
 *
 * 保存先: Upstash Redis のキー ondotori:rtr500:units:v1（AES-256-GCMで暗号化。鍵は既存の BOX_TOKEN_ENCRYPTION_KEY）。
 * 親機管理で登録した親機（bases）と、子機→親機の関連付け（links。付け替え履歴つき）を保持する。
 * 認証情報（APIキー・ログインID・パスワード）はここに保存しない。呼び出し時に環境変数から読む。
 */
import { randomBytes } from 'node:crypto';
import { decryptJson, encryptJson } from './box/config.js';
import type { TokenStore } from './box/store.js';
import { wsRequest } from './webstorage.js';
import { seriesOf } from '../../lib/models.js';
import {
  judgeRtr500Route,
  type Rtr500BaseView,
  type Rtr500LinkHistoryView,
  type Rtr500LinkView,
  type Rtr500Method,
  type Rtr500UnitsResponse,
  type RouteJudgement,
} from '../../lib/rtr500.js';

export const RTR500_STATE_KEY = 'ondotori:rtr500:units:v1';
const AAD_RTR500 = 'ondotori-rtr500-units-v1';
export const RTR500_LOCK = 'ondotori:rtr500:lock:units';
export const RTR500_API_PATH = '/devices/data-rtr500';

export interface Rtr500Context {
  store: TokenStore;
  key: Buffer;
}

export interface Rtr500State {
  version: 1;
  bases: Rtr500BaseView[];
  links: Record<string, Rtr500LinkView>;
  updatedAt: number;
}

export function emptyRtr500State(): Rtr500State {
  return { version: 1, bases: [], links: {}, updatedAt: 0 };
}

export function newBaseId(): string {
  return `base_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
}

function normaliseHistory(raw: unknown): Rtr500LinkHistoryView[] {
  if (!Array.isArray(raw)) return [];
  const out: Rtr500LinkHistoryView[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    out.push({
      baseSerial: typeof rec.baseSerial === 'string' ? rec.baseSerial : '',
      baseModel: typeof rec.baseModel === 'string' ? rec.baseModel : '',
      method: (rec.method === 'https' || rec.method === 'ftp' ? rec.method : 'unknown') as Rtr500Method,
      linkedAt: Number(rec.linkedAt) || 0,
      unlinkedAt: rec.unlinkedAt === null || rec.unlinkedAt === undefined ? null : Number(rec.unlinkedAt) || 0,
    });
  }
  return out.slice(-30);
}

export async function readRtr500State(ctx: Rtr500Context): Promise<Rtr500State> {
  const raw = await ctx.store.get(RTR500_STATE_KEY);
  if (!raw) return emptyRtr500State();
  try {
    const parsed = decryptJson<Partial<Rtr500State>>(raw, ctx.key, AAD_RTR500);
    if (!parsed || parsed.version !== 1) return emptyRtr500State();
    const bases: Rtr500BaseView[] = Array.isArray(parsed.bases)
      ? parsed.bases.map((b) => ({
          id: String(b.id ?? ''),
          name: String(b.name ?? ''),
          model: String(b.model ?? ''),
          serial: String(b.serial ?? '').toUpperCase(),
          method: (b.method === 'https' || b.method === 'ftp' ? b.method : 'unknown') as Rtr500Method,
          note: String(b.note ?? ''),
          createdAt: Number(b.createdAt) || 0,
          updatedAt: Number(b.updatedAt) || 0,
        }))
      : [];
    const links: Record<string, Rtr500LinkView> = {};
    if (parsed.links && typeof parsed.links === 'object') {
      for (const [serial, rawLink] of Object.entries(parsed.links as Record<string, unknown>)) {
        if (!rawLink || typeof rawLink !== 'object') continue;
        const l = rawLink as Record<string, unknown>;
        links[serial.toUpperCase()] = {
          serial: serial.toUpperCase(),
          baseSerial: String(l.baseSerial ?? '').toUpperCase(),
          method: (l.method === 'https' || l.method === 'ftp' ? l.method : 'unknown') as Rtr500Method,
          childModel: String(l.childModel ?? ''),
          linkedAt: Number(l.linkedAt) || 0,
          updatedAt: Number(l.updatedAt) || 0,
          history: normaliseHistory(l.history),
        };
      }
    }
    return { version: 1, bases, links, updatedAt: Number(parsed.updatedAt) || 0 };
  } catch {
    return emptyRtr500State();
  }
}

export async function writeRtr500State(ctx: Rtr500Context, state: Rtr500State): Promise<void> {
  state.updatedAt = Date.now();
  await ctx.store.set(RTR500_STATE_KEY, encryptJson(state, ctx.key, AAD_RTR500));
}

export function publicUnits(state: Rtr500State): Rtr500UnitsResponse {
  return {
    bases: [...state.bases].sort((a, b) => a.serial.localeCompare(b.serial)),
    links: Object.values(state.links).sort((a, b) => a.serial.localeCompare(b.serial)),
    updatedAt: state.updatedAt,
  };
}

/* ================================ 取得経路の判定 ================================ */

export interface DeviceFetchRoute {
  kind: 'tr7' | 'rtr500' | 'unsupported';
  baseSerial: string | null;
  baseModel: string | null;
  method: Rtr500Method | null;
  childModel: string | null;
  apiLabel: string;
  apiReason: string;
}

/**
 * 1台分の取得経路を決める。
 *  - 親機の関連付け（links）も子機型式も無い機器は、従来どおり TR7 の取得経路（/v1/devices/data）を使う
 *  - 関連付けがある／子機型式が RTR500B・RTR-500 の場合は専用APIの対応可否を判定する
 */
export function resolveDeviceRoute(state: Rtr500State, serial: string, childModelHint: string | null): DeviceFetchRoute {
  const key = serial.trim().toUpperCase();
  const link = state.links[key] ?? null;
  const baseSerial = link?.baseSerial ? link.baseSerial : null;
  const base = baseSerial ? state.bases.find((b) => b.serial === baseSerial) ?? null : null;
  const childModel = childModelHint || link?.childModel || null;

  // 関連付けが無く、子機型式も RTR500B／RTR-500 シリーズでなければ、従来どおり TR7 の取得経路を使う
  // （機種カタログに無い TR71A なども従来どおり /v1/devices/data で取得を試す）
  const childSeries = seriesOf(childModel);
  const rtrChild = childSeries === 'rtr500b' || childSeries === 'rtr500';
  if (!link && !rtrChild) {
    return {
      kind: 'tr7',
      baseSerial: null,
      baseModel: null,
      method: null,
      childModel: null,
      apiLabel: 'TR7シリーズ（既存API）',
      apiReason: '',
    };
  }

  const judgement: RouteJudgement = judgeRtr500Route({
    childModel,
    baseSerial,
    baseModel: base?.model ?? null,
    method: base?.method ?? null,
    baseRegistered: baseSerial ? Boolean(base) : undefined,
  });

  if (judgement.status === 'tr7') {
    return {
      kind: 'tr7',
      baseSerial: null,
      baseModel: null,
      method: null,
      childModel,
      apiLabel: judgement.label,
      apiReason: '',
    };
  }
  if (judgement.canFetch) {
    return {
      kind: 'rtr500',
      baseSerial,
      baseModel: base?.model ?? null,
      method: base?.method ?? null,
      childModel,
      apiLabel: judgement.label,
      apiReason: judgement.reason,
    };
  }
  return {
    kind: 'unsupported',
    baseSerial,
    baseModel: base?.model ?? null,
    method: base?.method ?? null,
    childModel,
    apiLabel: judgement.label,
    apiReason: judgement.reason,
  };
}

/* ================================ RTR500B専用API ================================ */

export interface Creds {
  apiKey: string;
  loginId: string;
  loginPass: string;
}

interface Rtr500ApiResponse {
  'remote-serial'?: string;
  'remote-model'?: string;
  'remote-name'?: string;
  'base-serial'?: string;
  'base-model'?: string;
  'base-name'?: string;
  channel?: Array<{ name?: string; num?: string; unit?: string }>;
  data?: Array<Record<string, string | undefined>>;
}

export interface RangeData {
  name: string;
  model: string;
  channels: Array<{ name: string; unit: string }>;
  points: Array<{ t: number; values: string[] }>;
}

export interface Rtr500Range {
  data: RangeData;
  /** APIが返した生の行数（解析前） */
  rawCount: number;
  pages: number;
  childModel: string | null;
  childName: string | null;
  baseModel: string | null;
  baseName: string | null;
}

const MAX_NUMBER = 65535;
const MAX_PAGES = 8;
const MAX_CHANNELS = 4;
/** レートリミット 20回/60秒 を守るため 3.2 秒間隔（既存の /devices/data と同じ扱い） */
const RATE_GAP_MS = 3200;

let lastCallAt = 0;
async function pace(): Promise<void> {
  const wait = lastCallAt + RATE_GAP_MS - Date.now();
  if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
  lastCallAt = Date.now();
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : String(value).trim());

/**
 * POST /v1/devices/data-rtr500 で期間内の観測データを取得する。
 * レスポンスの data は新しい順で返るため、unixtime ごとにまとめて古い順に並べ替える。
 * 65,535件を超える場合は返却された最古の時刻より前を追加取得する。
 */
export async function fetchRtr500Range(
  creds: Creds,
  params: { serial: string; baseSerial: string; fromSec: number; toSec: number },
): Promise<Rtr500Range> {
  const collected = new Map<number, string[]>();
  let channels: Array<{ name: string; unit: string }> | null = null;
  let childName = '';
  let childModel = '';
  let baseModel = '';
  let baseName = '';
  let rawCount = 0;
  let pages = 0;
  let cursorTo = params.toSec;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    await pace();
    const response = await wsRequest<Rtr500ApiResponse>(RTR500_API_PATH, {
      'api-key': creds.apiKey,
      'login-id': creds.loginId,
      'login-pass': creds.loginPass,
      'remote-serial': params.serial,
      'base-serial': params.baseSerial,
      'unixtime-from': params.fromSec,
      'unixtime-to': cursorTo,
      number: MAX_NUMBER,
      type: 'json',
    });
    pages += 1;
    const payload = response.data;
    if (text(payload['remote-name'])) childName = text(payload['remote-name']);
    if (text(payload['remote-model'])) childModel = text(payload['remote-model']);
    if (text(payload['base-model'])) baseModel = text(payload['base-model']);
    if (text(payload['base-name'])) baseName = text(payload['base-name']);
    if (Array.isArray(payload.channel) && payload.channel.length > 0) {
      channels = payload.channel.map((ch, index) => ({
        name: text(ch.name) || `ch${text(ch.num) || index + 1}`,
        unit: text(ch.unit),
      }));
    }
    const rows = payload.data ?? [];
    rawCount += rows.length;

    let oldest: number | null = null;
    for (const row of rows) {
      const t = Number(row.unixtime);
      if (!Number.isFinite(t) || t <= 0) continue;
      if (oldest === null || t < oldest) oldest = t;
      const values: string[] = [];
      for (let i = 1; i <= MAX_CHANNELS; i += 1) {
        const raw = row[`ch${i}`];
        values.push(raw === undefined || raw === null ? '' : String(raw).trim());
      }
      collected.set(t, values);
    }

    if (rows.length < MAX_NUMBER || oldest === null || oldest <= params.fromSec) break;
    cursorTo = oldest - 1;
  }

  let maxCh = 0;
  for (const values of collected.values()) {
    for (let i = values.length - 1; i >= 0; i -= 1) {
      if (values[i] !== '') {
        if (i + 1 > maxCh) maxCh = i + 1;
        break;
      }
    }
  }
  const channelCount = Math.max(channels?.length ?? 0, maxCh);
  const finalChannels: Array<{ name: string; unit: string }> = [];
  for (let i = 0; i < channelCount; i += 1) {
    finalChannels.push(channels?.[i] ?? { name: `ch${i + 1}`, unit: '' });
  }
  const points = [...collected.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, values]) => ({ t, values: values.slice(0, channelCount) }));

  return {
    data: { name: childName, model: childModel, channels: finalChannels, points },
    rawCount,
    pages,
    childModel: childModel || null,
    childName: childName || null,
    baseModel: baseModel || null,
    baseName: baseName || null,
  };
}

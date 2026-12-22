/**
 * v1.7.0: 親機・子機の管理（親機管理タブ・一括登録タブ）、RTR500B専用APIの取得診断
 *
 *   GET    /api/rtr500/units     … 登録済みの親機と関連付けの一覧（Upstashから）
 *   POST   /api/rtr500/units     … 親機の登録・編集
 *   DELETE /api/rtr500/units     … 親機の登録解除（観測データ・Boxのファイルは変更しない）
 *   POST   /api/rtr500/links     … 子機→親機の関連付け（付け替え履歴を保持）
 *   POST   /api/rtr500/import    … CSV一括登録で確認済みの行を保存
 *   POST   /api/rtr500/diagnose  … 取得診断（Boxへは保存しない。APIを呼ぶだけで確認する）
 *
 * 認証情報は環境変数からのみ読み込み、応答・ログへは出さない。
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, normaliseSerial, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { readCredentials, WebStorageError } from '../lib/webstorage.js';
import { withLock } from '../lib/box/store.js';
import { resolveStore } from './backup.js';
import { fetchDay, jstDateOf, jstDayStartSec } from './backup.js';
import {
  RTR500_LOCK,
  fetchRtr500Range,
  newBaseId,
  publicUnits,
  readRtr500State,
  writeRtr500State,
  type Rtr500Context,
  type Rtr500State,
} from '../lib/rtr500.js';
import {
  ZERO_REASON_LABEL,
  baseModelLabel,
  childModelId,
  findBaseModel,
  judgeRtr500Route,
  normaliseMethod,
  type Rtr500ApiStatus,
  type Rtr500BaseView,
  type Rtr500DiagnosisResponse,
  type Rtr500ImportResultRow,
  type Rtr500Method,
  type Rtr500ZeroReason,
} from '../../lib/rtr500.js';
import { findModel } from '../../lib/models.js';

const SERIAL = /^[0-9A-Z]{8}$/;
const MAX_IMPORT_ROWS = 200;
const MAX_DIAGNOSIS_DAYS = 31;
const DAY_SEC = 86400;
const RTR500_ENDPOINT = '/v1/devices/data-rtr500';
const TR7_ENDPOINT = '/v1/devices/data';

/* ================================ 小道具 ================================ */

function contextOrFail(res: VercelResponse): Rtr500Context | null {
  const resolution = resolveStore();
  if (!resolution.store || !resolution.key) {
    fail(res, 503, {
      kind: 'config',
      message: '保存先（Upstash Redis）が未設定のため、親機・子機の情報を保存できません。',
      hint: 'Vercelの環境変数 UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN を確認してください。',
    });
    return null;
  }
  return { store: resolution.store, key: resolution.key };
}

function parseDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const time = Date.parse(`${trimmed}T00:00:00Z`);
  if (!Number.isFinite(time)) return null;
  return trimmed;
}

function addDays(date: string, days: number): string {
  const time = Date.parse(`${date}T00:00:00Z`) + days * DAY_SEC * 1000;
  return new Date(time).toISOString().slice(0, 10);
}

function textOf(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/* ================================ 親機・関連付けの一覧 ================================ */

/** GET /api/rtr500/units */
export async function rtr500Units(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = contextOrFail(res);
  if (!ctx) return;

  if ((req.method ?? 'GET').toUpperCase() === 'GET') {
    try {
      const state = await readRtr500State(ctx);
      ok(res, publicUnits(state));
    } catch (error) {
      fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '親機情報を読み込めませんでした。' });
    }
    return;
  }

  if ((req.method ?? '').toUpperCase() === 'DELETE') {
    const source = { ...(req.query ?? {}) } as Record<string, unknown>;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = typeof body.id === 'string' && body.id ? body.id : typeof source.id === 'string' ? source.id : '';
    if (!id) {
      fail(res, 400, { kind: 'validation', message: '削除する親機を指定してください。' });
      return;
    }
    try {
      const next = await withLock(ctx.store, RTR500_LOCK, async () => {
        const state = await readRtr500State(ctx);
        const target = state.bases.find((b) => b.id === id);
        if (!target) return { state, removed: false as const, name: '' };
        state.bases = state.bases.filter((b) => b.id !== id);
        const now = Date.now();
        for (const link of Object.values(state.links)) {
          if (link.baseSerial !== target.serial) continue;
          const open = link.history[link.history.length - 1];
          if (open && open.baseSerial === target.serial && open.unlinkedAt === null) open.unlinkedAt = now;
          link.baseSerial = '';
          link.method = 'unknown';
          link.updatedAt = now;
        }
        await writeRtr500State(ctx, state);
        return { state, removed: true as const, name: target.name };
      });
      if (!next.removed) {
        fail(res, 404, { kind: 'validation', message: '指定された親機が見つかりませんでした。' });
        return;
      }
      ok(res, { removed: true, name: next.name, units: publicUnits(next.state) });
    } catch (error) {
      fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '親機を削除できませんでした。' });
    }
    return;
  }

  /* ---- POST: 親機の登録・編集 ---- */
  const body = (req.body ?? {}) as Record<string, unknown>;
  const id = textOf(body.id, 64);
  const name = textOf(body.name, 40);
  const rawModel = textOf(body.model, 40);
  const method: Rtr500Method = normaliseMethod(body.method);
  const note = textOf(body.note, 200);

  if (!name) {
    fail(res, 400, { kind: 'validation', message: '親機名を入力してください。' });
    return;
  }
  const modelSpec = findBaseModel(rawModel);
  if (!modelSpec) {
    fail(res, 400, {
      kind: 'validation',
      message: '親機型式は対象機種から選んでください（RTR500BW／RTR500BM／RTR500BC／RTR-500シリーズの親機）。',
    });
    return;
  }
  const parsed = normaliseSerial(body.serial);
  if (!parsed.ok) {
    fail(res, 400, { kind: 'validation', message: parsed.message });
    return;
  }
  const serial = parsed.serial;

  try {
    const result = await withLock(ctx.store, RTR500_LOCK, async () => {
      const state = await readRtr500State(ctx);
      const duplicate = state.bases.find((b) => b.serial === serial && b.id !== id);
      if (duplicate) {
        return { conflict: `親機シリアル番号 ${serial} は既に「${duplicate.name}」として登録されています。` };
      }
      const existing = id ? state.bases.find((b) => b.id === id) : undefined;
      if (id && !existing) return { conflict: '' , missing: true };
      const now = Date.now();
      const base: Rtr500BaseView = {
        id: existing?.id ?? newBaseId(),
        name,
        model: modelSpec.id,
        serial,
        method,
        note,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      state.bases = existing ? state.bases.map((b) => (b.id === base.id ? base : b)) : [...state.bases, base];
      // 型式・通信方式が変わったら、この親機に紐付いている子機の関連付け情報も合わせる（履歴は残す）
      for (const link of Object.values(state.links)) {
        if (link.baseSerial !== base.serial) continue;
        link.method = base.method;
        link.updatedAt = now;
        const open = link.history[link.history.length - 1];
        if (open && open.baseSerial === base.serial && open.unlinkedAt === null) {
          open.baseModel = base.model;
          open.method = base.method;
        }
      }
      await writeRtr500State(ctx, state);
      // 保存後に読み直して、確実に永続化されたことを確認する
      const verify = await readRtr500State(ctx);
      const saved = verify.bases.find((b) => b.id === base.id);
      if (!saved || saved.serial !== base.serial || saved.model !== base.model) {
        return { conflict: '', unverified: true };
      }
      return { conflict: '', state: verify, base: saved };
    });

    if (result.conflict) {
      fail(res, 409, { kind: 'validation', message: result.conflict });
      return;
    }
    if ('unverified' in result && result.unverified) {
      fail(res, 500, { kind: 'upstream', message: '親機情報を保存できませんでした（保存後の確認に失敗しました）。' });
      return;
    }
    if ('missing' in result && result.missing) {
      fail(res, 404, { kind: 'validation', message: '編集する親機が見つかりませんでした。' });
      return;
    }
    ok(res, { base: result.base, units: publicUnits(result.state as Rtr500State) });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '親機情報を保存できませんでした。' });
  }
}

/* ================================ 子機→親機の関連付け ================================ */

function closeOpenHistory(state: Rtr500State, serial: string, now: number): void {
  const link = state.links[serial];
  if (!link) return;
  const open = link.history[link.history.length - 1];
  if (open && open.unlinkedAt === null) open.unlinkedAt = now;
}

/** POST /api/rtr500/links  { serial, baseSerial, method?, childModel? } */
export async function rtr500SetLink(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = contextOrFail(res);
  if (!ctx) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsed = normaliseSerial(body.serial);
  if (!parsed.ok) {
    fail(res, 400, { kind: 'validation', message: '子機のシリアル番号を確認してください。' });
    return;
  }
  const serial = parsed.serial;
  const childModelRaw = textOf(body.childModel, 40);
  const childModel = childModelRaw ? childModelId(childModelRaw) : '';
  const rawBase = typeof body.baseSerial === 'string' ? body.baseSerial.trim().toUpperCase() : '';

  try {
    const result = await withLock(ctx.store, RTR500_LOCK, async () => {
      const state = await readRtr500State(ctx);
      const now = Date.now();
      const existing = state.links[serial];

      if (!rawBase) {
        // 関連付けの解除（履歴は残す）
        if (existing) {
          closeOpenHistory(state, serial, now);
          existing.baseSerial = '';
          existing.method = 'unknown';
          if (childModel) existing.childModel = childModel;
          existing.updatedAt = now;
          await writeRtr500State(ctx, state);
        }
        return { state, error: '' };
      }

      if (!SERIAL.test(rawBase)) return { state, error: '親機のシリアル番号は8文字の英数字で指定してください。' };
      if (rawBase === serial) return { state, error: '親機と子機に同じシリアル番号は指定できません。' };
      const base = state.bases.find((b) => b.serial === rawBase);
      if (!base) return { state, error: `親機（${rawBase}）が親機管理に登録されていません。先に親機を登録してください。` };

      const method: Rtr500Method = body.method === undefined ? base.method : (normaliseMethod(body.method) as Rtr500Method);

      if (existing && existing.baseSerial === base.serial) {
        existing.method = method;
        if (childModel) existing.childModel = childModel;
        existing.updatedAt = now;
        const open = existing.history[existing.history.length - 1];
        if (open && open.baseSerial === base.serial && open.unlinkedAt === null) {
          open.method = method;
          open.baseModel = base.model;
        }
      } else {
        if (existing) closeOpenHistory(state, serial, now);
        const link = existing ?? {
          serial,
          baseSerial: '',
          method: 'unknown' as Rtr500Method,
          childModel: '',
          linkedAt: now,
          updatedAt: now,
          history: [],
        };
        link.baseSerial = base.serial;
        link.method = method;
        link.childModel = childModel || link.childModel;
        link.updatedAt = now;
        if (link.history.length === 0) link.linkedAt = now;
        link.history.push({ baseSerial: base.serial, baseModel: base.model, method, linkedAt: now, unlinkedAt: null });
        state.links[serial] = link;
      }
      await writeRtr500State(ctx, state);
      const verify = await readRtr500State(ctx);
      if (verify.links[serial]?.baseSerial !== base.serial) return { state, error: '親機設定を保存できませんでした（保存後の確認に失敗しました）。' };
      return { state: verify, error: '' };
    });

    if (result.error) {
      fail(res, 400, { kind: 'validation', message: result.error });
      return;
    }
    ok(res, { link: result.state.links[serial] ?? null, units: publicUnits(result.state) });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '親機設定を保存できませんでした。' });
  }
}

/* ================================ CSV 一括登録 ================================ */

interface ImportInputRow {
  line: number;
  baseModel: string;
  baseSerial: string;
  childModel: string;
  childSerial: string;
  groupName: string;
  deviceName: string;
  method: Rtr500Method;
}

function readImportRows(raw: unknown): { rows: ImportInputRow[]; error: string } {
  if (!Array.isArray(raw)) return { rows: [], error: '登録する行がありません。' };
  if (raw.length > MAX_IMPORT_ROWS) return { rows: [], error: `一度に取り込めるのは${MAX_IMPORT_ROWS}行までです。` };
  const rows: ImportInputRow[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = (raw[index] ?? {}) as Record<string, unknown>;
    rows.push({
      line: Number(item.line) || index + 1,
      baseModel: textOf(item.baseModel, 40),
      baseSerial: typeof item.baseSerial === 'string' ? item.baseSerial.trim().toUpperCase() : '',
      childModel: textOf(item.childModel, 40).toUpperCase(),
      childSerial: typeof item.childSerial === 'string' ? item.childSerial.trim().toUpperCase() : '',
      groupName: textOf(item.groupName, 40),
      deviceName: textOf(item.deviceName, 40),
      method: normaliseMethod(item.method),
    });
  }
  return { rows, error: '' };
}

/** POST /api/rtr500/import  { rows: [...] } */
export async function rtr500Import(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = contextOrFail(res);
  if (!ctx) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsed = readImportRows(body.rows);
  if (parsed.error) {
    fail(res, 400, { kind: 'validation', message: parsed.error });
    return;
  }
  if (parsed.rows.length === 0) {
    fail(res, 400, { kind: 'validation', message: '登録する行を1件以上指定してください。' });
    return;
  }

  try {
    const result = await withLock(ctx.store, RTR500_LOCK, async () => {
      const state = await readRtr500State(ctx);
      const now = Date.now();
      const results: Rtr500ImportResultRow[] = [];

      for (const row of parsed.rows) {
        const baseSpec = findBaseModel(row.baseModel);
        const childSpec = findModel(row.childModel);
        if (!SERIAL.test(row.baseSerial) || !SERIAL.test(row.childSerial)) {
          results.push({ line: row.line, childSerial: row.childSerial, baseSerial: row.baseSerial, action: 'error', message: 'シリアル番号は8文字の英数字で入力してください。' });
          continue;
        }
        if (row.baseSerial === row.childSerial) {
          results.push({ line: row.line, childSerial: row.childSerial, baseSerial: row.baseSerial, action: 'error', message: '親機と子機に同じシリアル番号は指定できません。' });
          continue;
        }
        if (!baseSpec) {
          results.push({ line: row.line, childSerial: row.childSerial, baseSerial: row.baseSerial, action: 'error', message: `親機型式「${row.baseModel || '未入力'}」は対象機種ではありません。` });
          continue;
        }
        if (!childSpec) {
          results.push({ line: row.line, childSerial: row.childSerial, baseSerial: row.baseSerial, action: 'error', message: `子機型式「${row.childModel || '未入力'}」は機種カタログにありません。` });
          continue;
        }

        /* ---- 親機: 同じシリアルが無ければ新規登録、あれば既存を維持（空欄だけ補う） ---- */
        let base = state.bases.find((b) => b.serial === row.baseSerial);
        let baseCreated = false;
        if (!base) {
          base = {
            id: newBaseId(),
            name: `${baseSpec.id}_${row.baseSerial}`,
            model: baseSpec.id,
            serial: row.baseSerial,
            method: row.method,
            note: 'CSV一括登録',
            createdAt: now,
            updatedAt: now,
          };
          state.bases.push(base);
          baseCreated = true;
        } else {
          // 既存の親機は型式・通信方式を勝手に変更しない（未確認のまま unknown のときだけ補う）
          if (base.method === 'unknown' && row.method !== 'unknown') {
            base.method = row.method;
            base.updatedAt = now;
          }
        }

        /* ---- 子機→親機の関連付け ---- */
        const existingLink = state.links[row.childSerial];
        if (!existingLink) {
          state.links[row.childSerial] = {
            serial: row.childSerial,
            baseSerial: base.serial,
            method: base.method,
            childModel: childSpec.id,
            linkedAt: now,
            updatedAt: now,
            history: [{ baseSerial: base.serial, baseModel: base.model, method: base.method, linkedAt: now, unlinkedAt: null }],
          };
          results.push({
            line: row.line,
            childSerial: row.childSerial,
            baseSerial: row.baseSerial,
            action: baseCreated ? 'created' : 'merged',
            message: baseCreated
              ? `親機 ${base.serial}（${base.model}）を新規登録し、子機を関連付けました。`
              : `登録済みの親機 ${base.serial}（${base.model}）に子機を関連付けました。`,
          });
          continue;
        }

        if (existingLink.baseSerial === base.serial) {
          // 同じ親機: 子機型式が未登録なら補うだけ（既存の値を上書きしない）
          if (!existingLink.childModel) existingLink.childModel = childSpec.id;
          if (existingLink.method === 'unknown' && base.method !== 'unknown') existingLink.method = base.method;
          existingLink.updatedAt = now;
          results.push({ line: row.line, childSerial: row.childSerial, baseSerial: row.baseSerial, action: 'merged', message: '既存の関連付けと同じ親機です（変更なし）。' });
          continue;
        }

        if (!existingLink.baseSerial) {
          // 関連付けが未設定だった: 設定する
          existingLink.baseSerial = base.serial;
          existingLink.method = base.method;
          if (!existingLink.childModel) existingLink.childModel = childSpec.id;
          existingLink.updatedAt = now;
          if (existingLink.history.length === 0) existingLink.linkedAt = now;
          existingLink.history.push({ baseSerial: base.serial, baseModel: base.model, method: base.method, linkedAt: now, unlinkedAt: null });
          results.push({ line: row.line, childSerial: row.childSerial, baseSerial: row.baseSerial, action: 'merged', message: `未設定だった親機設定を ${base.serial}（${base.model}）に設定しました。` });
          continue;
        }

        // 既に別の親機に紐付いている: 一括登録では変更しない（誤って付け替えない）
        results.push({
          line: row.line,
          childSerial: row.childSerial,
          baseSerial: row.baseSerial,
          action: 'kept',
          message: `既存の親機設定（${existingLink.baseSerial}）を維持しました。付け替える場合は「機器一覧」で子機を編集してください。`,
        });
      }

      await writeRtr500State(ctx, state);
      const verify = await readRtr500State(ctx);
      return { results, state: verify };
    });

    ok(res, { rows: result.results, units: publicUnits(result.state) });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '一括登録の内容を保存できませんでした。' });
  }
}

/* ================================ 取得診断 ================================ */

interface DiagnosisError {
  zeroReason: Rtr500ZeroReason;
  message: string;
  httpStatus: number | null;
  apiCode: number | string | null;
}

function classifyError(error: unknown): DiagnosisError {
  if (error instanceof WebStorageError) {
    const message = error.hint ? `${error.message} ${error.hint}` : error.message;
    let zeroReason: Rtr500ZeroReason = 'unknown';
    if (error.kind === 'auth') zeroReason = 'auth_error';
    else if (error.kind === 'network' || error.kind === 'rate' || error.kind === 'upstream' || error.kind === 'permission') zeroReason = 'network_error';
    return { zeroReason, message, httpStatus: error.httpStatus ?? null, apiCode: error.apiCode ?? null };
  }
  return {
    zeroReason: 'unknown',
    message: error instanceof Error ? error.message : '不明なエラーが発生しました。',
    httpStatus: null,
    apiCode: null,
  };
}

/** POST /api/rtr500/diagnose  { serial, from?, to?, baseSerial? } — Boxへは保存しない */
export async function rtr500Diagnose(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = contextOrFail(res);
  if (!ctx) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const parsedSerial = normaliseSerial(body.serial);
  if (!parsedSerial.ok) {
    fail(res, 400, { kind: 'validation', message: '取得診断する子機のシリアル番号を確認してください。' });
    return;
  }
  const serial = parsedSerial.serial;

  const today = jstDateOf(Math.floor(Date.now() / 1000));
  const from = parseDate(body.from) ?? addDays(today, -2);
  const to = parseDate(body.to) ?? today;
  if (from > to) {
    fail(res, 400, { kind: 'validation', message: '開始日は終了日以前の日付を指定してください。' });
    return;
  }
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (DAY_SEC * 1000)) + 1;
  if (days > MAX_DIAGNOSIS_DAYS) {
    fail(res, 400, { kind: 'validation', message: `取得診断で一度に確認できるのは${MAX_DIAGNOSIS_DAYS}日までです。期間を分けて実行してください。` });
    return;
  }

  const creds = readCredentials();
  if (!creds.values) {
    fail(res, 500, {
      kind: 'config',
      message: 'T&D APIの認証情報が不足しているため取得診断を実行できません（APIキーだけでは認証できません）。',
      hint: creds.problems.map((problem) => `${problem.name}: ${problem.reason}`).join(' / '),
    });
    return;
  }

  try {
    const state = await readRtr500State(ctx);
    const link = state.links[serial] ?? null;
    const overrideBaseSerial = typeof body.baseSerial === 'string' ? body.baseSerial.trim().toUpperCase() : '';
    const baseSerial = overrideBaseSerial || link?.baseSerial || '';
    const base = baseSerial ? state.bases.find((b) => b.serial === baseSerial) ?? null : null;
    const childModel = link?.childModel || '';
    const judgement = judgeRtr500Route({
      childModel,
      baseSerial: baseSerial || null,
      baseModel: base?.model ?? null,
      method: base?.method ?? null,
      baseRegistered: baseSerial ? Boolean(base) : undefined,
    });

    const fromSec = jstDayStartSec(from);
    const toSec = jstDayStartSec(to) + DAY_SEC; // 排他

    const diagnosis: Rtr500DiagnosisResponse = {
      serial,
      checkedAt: Math.floor(Date.now() / 1000),
      from,
      to,
      base: {
        registered: Boolean(base),
        serial: baseSerial || null,
        model: base?.model ?? null,
        name: base?.name ?? null,
        method: base?.method ?? 'unknown',
      },
      child: { registered: Boolean(link), model: childModel || null, name: null },
      api: {
        status: judgement.status,
        label: judgement.label,
        reason: judgement.reason,
        canFetch: judgement.canFetch,
        endpoint: judgement.status === 'tr7' ? TR7_ENDPOINT : judgement.canFetch ? RTR500_ENDPOINT : null,
      },
      connection: { attempted: false, ok: false, httpStatus: null, apiCode: null, message: null },
      rawCount: 0,
      parsedCount: 0,
      latestAt: null,
      earliestAt: null,
      channels: [],
      error: null,
      zeroReason: null,
      zeroReasonLabel: null,
      ok: false,
      message: '',
    };

    if (!judgement.canFetch) {
      const zeroReason: Rtr500ZeroReason = judgement.status === 'base_missing' || judgement.status === 'base_unregistered' ? 'base_missing' : 'api_unsupported';
      diagnosis.zeroReason = zeroReason;
      diagnosis.zeroReasonLabel = ZERO_REASON_LABEL[zeroReason];
      diagnosis.error = judgement.reason;
      diagnosis.message = `${judgement.label}: ${judgement.reason}`;
      ok(res, diagnosis);
      return;
    }

    diagnosis.connection.attempted = true;

    try {
      if (judgement.status === 'tr7') {
        /* ---- TR7シリーズ: 既存の /v1/devices/data を日ごとに取得 ---- */
        const collected = new Map<number, string[]>();
        let channels: Array<{ name: string; unit: string }> = [];
        let name = '';
        let model = '';
        for (let offset = 0; offset < days; offset += 1) {
          const date = addDays(from, offset);
          const dayStart = jstDayStartSec(date);
          const dayEnd = dayStart + DAY_SEC;
          const api = await fetchDay(creds.values, serial, dayStart, Math.min(dayEnd, toSec) - 1);
          if (api.name) name = api.name;
          if (api.model) model = api.model;
          if (api.channels.length > 0) channels = api.channels;
          for (const point of api.points) collected.set(point.t, point.values);
          diagnosis.rawCount += api.points.length;
        }
        const points = [...collected.entries()].sort((a, b) => a[0] - b[0]);
        diagnosis.parsedCount = points.length;
        diagnosis.channels = channels.map((channel) => (channel.unit ? `${channel.name}（${channel.unit}）` : channel.name));
        if (points.length > 0) {
          diagnosis.earliestAt = points[0][0];
          diagnosis.latestAt = points[points.length - 1][0];
        }
        if (name) diagnosis.child.name = name;
        if (model) diagnosis.child.model = model;
        diagnosis.connection = { attempted: true, ok: true, httpStatus: 200, apiCode: null, message: null };
      } else {
        /* ---- RTR500B専用API ---- */
        const range = await fetchRtr500Range(creds.values, { serial, baseSerial, fromSec, toSec });
        diagnosis.rawCount = range.rawCount;
        diagnosis.parsedCount = range.data.points.length;
        diagnosis.channels = range.data.channels.map((channel) => (channel.unit ? `${channel.name}（${channel.unit}）` : channel.name));
        if (range.data.points.length > 0) {
          diagnosis.earliestAt = range.data.points[0].t;
          diagnosis.latestAt = range.data.points[range.data.points.length - 1].t;
        }
        if (range.childName) diagnosis.child.name = range.childName;
        if (range.childModel) diagnosis.child.model = range.childModel;
        if (!diagnosis.base.model && range.baseModel) diagnosis.base.model = range.baseModel;
        diagnosis.connection = { attempted: true, ok: true, httpStatus: 200, apiCode: null, message: null };
      }
    } catch (error) {
      const info = classifyError(error);
      diagnosis.connection = { attempted: true, ok: false, httpStatus: info.httpStatus, apiCode: info.apiCode, message: info.message };
      diagnosis.error = info.message;
      diagnosis.zeroReason = info.zeroReason;
      diagnosis.zeroReasonLabel = ZERO_REASON_LABEL[info.zeroReason];
      diagnosis.message = `APIから観測データを取得できませんでした（${ZERO_REASON_LABEL[info.zeroReason]}）: ${info.message}`;
      ok(res, diagnosis);
      return;
    }

    /* ---- 取得結果の判定（APIの問い合わせ成功＝取得成功ではない） ---- */
    if (diagnosis.parsedCount === 0) {
      const zeroReason: Rtr500ZeroReason = diagnosis.rawCount > 0 ? 'parse_failed' : 'no_data_in_period';
      diagnosis.zeroReason = zeroReason;
      diagnosis.zeroReasonLabel = ZERO_REASON_LABEL[zeroReason];
      if (zeroReason === 'parse_failed') {
        diagnosis.error = `APIは${diagnosis.rawCount}件を返しましたが、観測日時を解釈できたデータが0件でした（データ解析失敗）。`;
        diagnosis.message = diagnosis.error;
      } else if (judgement.status === 'supported_unverified') {
        diagnosis.error = 'API応答は0件でした。通信方式が未確認のため、FTP送信の可能性もあります（RTR500B専用APIはHTTPS送信のみ対応）。WebStorageの画面で通信方式を確認してください。';
        diagnosis.message = `対象期間（${from}〜${to}）にAPI応答は0件でした（通信方式がHTTPSかFTPか未確認です）。`;
      } else {
        diagnosis.error = '対象期間に観測データがありませんでした（API応答0件）。';
        diagnosis.message = `対象期間（${from}〜${to}）に観測データがありません（対象期間にデータなし）。`;
      }
      return ok(res, diagnosis);
    }

    diagnosis.ok = true;
    diagnosis.message = `${diagnosis.parsedCount}件の観測データを取得できました（${from}〜${to}）。この機器はホームの月次バックアップで保存できます。`;
    ok(res, diagnosis);
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '取得診断を実行できませんでした。' });
  }
}

/** 画面の「API対応状況」欄で使う型の再掲（サーバー内の判定結果を型で揃える） */
export type { Rtr500ApiStatus };
export { baseModelLabel };

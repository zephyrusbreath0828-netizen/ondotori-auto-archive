import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { isSupabaseConfigured, sbInsert, sbPatch, sbSelect, SupabaseError } from '../lib/supabase.js';
import { normaliseSerial } from '../lib/validate.js';

interface DeviceRow {
  id: string;
  serial_number: string;
  device_name: string;
  location: string;
  ch1_name: string;
  ch2_name: string;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

function toView(row: DeviceRow) {
  return {
    id: row.id,
    serialNumber: row.serial_number,
    deviceName: row.device_name,
    location: row.location,
    ch1Name: row.ch1_name,
    ch2Name: row.ch2_name,
    enabled: row.enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > max) return null;
  return trimmed;
}

function guard(req: VercelRequest, res: VercelResponse): boolean {
  if (!requireSession(req, res)) return false;
  if (!isSupabaseConfigured()) {
    fail(res, 500, {
      kind: 'config',
      message: 'Supabase の環境変数が未設定です。',
      hint: 'Vercel の環境変数 SUPABASE_URL と SUPABASE_SERVICE_ROLE_KEY を設定してください。',
    });
    return false;
  }
  return true;
}

/** GET /api/devices（複数機器の一覧） */
export async function listDevices(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!guard(req, res)) return;
  try {
    const rows = await sbSelect<DeviceRow>('devices', 'order=created_at.asc');
    ok(res, { devices: rows.map(toView) });
  } catch (error) {
    fail(res, 500, {
      kind: 'upstream',
      message: 'Supabase の操作に失敗しました。',
      hint: error instanceof Error ? error.message : undefined,
    });
  }
}

/** POST /api/devices（登録） / PATCH /api/devices（編集・有効切替） */
export async function createOrUpdateDevice(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  if (!guard(req, res)) return;

  try {
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (req.method === 'POST') {
      const serialResult = normaliseSerial(body.serialNumber);
      if (!serialResult.ok) {
        fail(res, 400, { kind: 'validation', message: serialResult.message });
        return;
      }
      const deviceName = readText(body.deviceName, 64);
      if (!deviceName) {
        fail(res, 400, { kind: 'validation', message: '機器名称を64文字以内で入力してください。' });
        return;
      }
      const location = readText(body.location, 64) ?? '';
      const ch1Name = readText(body.ch1Name, 32) ?? '';
      const ch2Name = readText(body.ch2Name, 32) ?? '';

      const inserted = await sbInsert<DeviceRow>('devices', [
        {
          serial_number: serialResult.serial,
          device_name: deviceName,
          location,
          ch1_name: ch1Name,
          ch2_name: ch2Name,
          enabled: body.enabled === undefined ? true : Boolean(body.enabled),
        },
      ]);
      ok(res, { device: toView(inserted[0]) });
      return;
    }

    const id = typeof body.id === 'string' ? body.id : '';
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) {
      fail(res, 400, { kind: 'validation', message: '機器IDが正しくありません。' });
      return;
    }
    const values: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.deviceName !== undefined) {
      const deviceName = readText(body.deviceName, 64);
      if (!deviceName) {
        fail(res, 400, { kind: 'validation', message: '機器名称を64文字以内で入力してください。' });
        return;
      }
      values.device_name = deviceName;
    }
    if (body.location !== undefined) values.location = readText(body.location, 64) ?? '';
    if (body.ch1Name !== undefined) values.ch1_name = readText(body.ch1Name, 32) ?? '';
    if (body.ch2Name !== undefined) values.ch2_name = readText(body.ch2Name, 32) ?? '';
    if (body.enabled !== undefined) values.enabled = Boolean(body.enabled);
    if (body.serialNumber !== undefined) {
      const serialResult = normaliseSerial(body.serialNumber);
      if (!serialResult.ok) {
        fail(res, 400, { kind: 'validation', message: serialResult.message });
        return;
      }
      values.serial_number = serialResult.serial;
    }

    await sbPatch('devices', `id=eq.${id}`, values);
    const rows = await sbSelect<DeviceRow>('devices', `id=eq.${id}&limit=1`);
    if (rows.length === 0) {
      fail(res, 404, { kind: 'validation', message: '指定された機器が見つかりません。' });
      return;
    }
    ok(res, { device: toView(rows[0]) });
  } catch (error) {
    if (error instanceof SupabaseError && error.code === '23505') {
      fail(res, 409, {
        kind: 'validation',
        message: '同じシリアル番号の機器が既に登録されています。',
      });
      return;
    }
    fail(res, 500, {
      kind: 'upstream',
      message: 'Supabase の操作に失敗しました。',
      hint: error instanceof Error ? error.message : undefined,
    });
  }
}

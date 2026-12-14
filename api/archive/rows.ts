import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './../_lib/http.js';
import { requireSession } from './../_lib/auth.js';
import { sbCount, sbSelect, isSupabaseConfigured } from './../_lib/supabase.js';
import { isValidYearMonth, monthRange } from './../_lib/month.js';

interface ObservationRow {
  observed_at: string;
  ch1_temperature: number | null;
  ch2_temperature: number | null;
  devices:
    | { serial_number: string; device_name: string; ch1_name: string; ch2_name: string }
    | Array<{ serial_number: string; device_name: string; ch1_name: string; ch2_name: string }>
    | null;
}

/** 月次アーカイブの明細（CSV生成用にページング取得） */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['GET'])) return;
  if (!requireSession(req, res)) return;
  if (!isSupabaseConfigured()) {
    fail(res, 500, { kind: 'config', message: 'Supabase の環境変数が未設定です。' });
    return;
  }

  const year = Number(req.query.year);
  const month = Number(req.query.month);
  if (!isValidYearMonth(year, month)) {
    fail(res, 400, { kind: 'validation', message: '対象年と対象月を指定してください。' });
    return;
  }

  const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId : 'all';
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const limit = Math.min(Math.max(Number(req.query.limit) || 2000, 1), 5000);

  const { start, end } = monthRange(year, month);
  const filters = [
    `observed_at=gte.${encodeURIComponent(new Date(start * 1000).toISOString())}`,
    `observed_at=lt.${encodeURIComponent(new Date(end * 1000).toISOString())}`,
  ];
  if (deviceId !== 'all') filters.push(`device_id=eq.${encodeURIComponent(deviceId)}`);
  const filter = filters.join('&');

  try {
    const total = await sbCount('observations', filter);
    const rows = await sbSelect<ObservationRow>(
      'observations',
      `${filter}&select=observed_at,ch1_temperature,ch2_temperature,devices(serial_number,device_name,ch1_name,ch2_name)&order=observed_at.asc&offset=${offset}&limit=${limit}`,
    );

    ok(res, {
      total,
      offset,
      limit,
      hasMore: offset + rows.length < total,
      rows: rows.map((row) => {
        const device = Array.isArray(row.devices) ? row.devices[0] : row.devices;
        return {
          observedAt: row.observed_at,
          serialNumber: device?.serial_number ?? '',
          deviceName: device?.device_name ?? '',
          ch1: row.ch1_temperature,
          ch2: row.ch2_temperature,
        };
      }),
    });
  } catch (error) {
    fail(res, 500, {
      kind: 'upstream',
      message: error instanceof Error ? error.message : '観測データの読み込みに失敗しました。',
    });
  }
}

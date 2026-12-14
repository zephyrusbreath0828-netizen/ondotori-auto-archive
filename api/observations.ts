import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, fail, ok } from './_lib/http.js';
import { requireSession } from './_lib/auth.js';
import { parseObservationInput } from './_lib/validate.js';
import { readCredentials, wsRequest, WebStorageError } from './_lib/webstorage.js';

interface DataResponse {
  serial?: string;
  model?: string;
  name?: string;
  time_diff?: string;
  std_bias?: string;
  dst_flg?: string;
  dst_bias?: string;
  channel?: Array<{ num?: string; name?: string; unit?: string }>;
  data?: Array<{ unixtime?: string; 'data-id'?: string; ch1?: string; ch2?: string }>;
}

/** 指定期間の観測データ取得（/v1/devices/data） */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!allowMethods(res, req.method, ['POST'])) return;
  if (!requireSession(req, res)) return;

  const parsed = parseObservationInput(req.body);
  if (!parsed.ok) {
    fail(res, 400, { kind: 'validation', message: parsed.message });
    return;
  }
  const { serial, from, to, limit } = parsed.value;

  const credentials = readCredentials();
  if (!credentials.values) {
    fail(res, 500, {
      kind: 'config',
      message: 'T&D APIの認証情報が不足しています（APIキーだけでは認証できません）。',
      hint: credentials.problems
        .map((problem) => `${problem.name}: ${problem.reason}`)
        .join(' / '),
    });
    return;
  }

  try {
    const result = await wsRequest<DataResponse>('/devices/data', {
      'api-key': credentials.values.apiKey,
      'login-id': credentials.values.loginId,
      'login-pass': credentials.values.loginPass,
      'remote-serial': serial,
      'unixtime-from': from,
      'unixtime-to': to,
      number: limit,
      type: 'json',
    });

    const payload = result.data;
    const rows = (payload.data ?? [])
      .map((row) => ({
        unixtime: Number(row.unixtime),
        dataId: row['data-id'],
        ch1: row.ch1,
        ch2: row.ch2,
      }))
      .filter((row) => Number.isFinite(row.unixtime))
      // APIは新しい順で返すため、画面表示用に昇順へ並べ替える
      .sort((a, b) => a.unixtime - b.unixtime);

    const channels = (payload.channel ?? []).map((channel, index) => ({
      num: String(channel.num ?? index),
      name: channel.name ?? '',
      unit: channel.unit ?? '',
    }));

    ok(res, {
      serial: payload.serial ?? serial,
      model: payload.model ?? '',
      name: payload.name ?? '',
      timeDiff: Number(payload.time_diff ?? 540),
      dstFlg: payload.dst_flg ?? '0',
      channels,
      rows,
      request: { from, to, limit },
      truncated: rows.length >= limit,
      httpStatus: result.httpStatus,
    });
  } catch (error) {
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
    fail(res, 502, { kind: 'network', message: '観測データの取得に失敗しました。' });
  }
}

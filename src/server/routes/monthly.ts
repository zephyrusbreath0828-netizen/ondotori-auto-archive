import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { parseMonthlyChunkInput } from '../lib/validate.js';
import { readCredentials, wsRequest, WebStorageError } from '../lib/webstorage.js';

/**
 * POST /api/monthly/chunk
 *
 * 7日以内の期間を1リクエストで受け取り、T&D API の件数上限（65535）に
 * 達した場合は返却された最古の時刻より前を追加取得して連結する。
 * 「上限による途中終了」は complete=false で明示し、欠測と区別できるようにする。
 */

const MAX_NUMBER = 65535;
const MAX_PAGES = 6;
const PAGE_DELAY_MS = 3200;

interface DataResponse {
  serial?: string;
  model?: string;
  name?: string;
  data?: Array<{ unixtime?: string; 'data-id'?: string; ch1?: string; ch2?: string }>;
}

interface Point {
  t: number;
  ch1: string | null;
  ch2: string | null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const toText = (value: string | undefined): string | null => {
  if (value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
};

export async function fetchMonthlyChunk(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;

  const parsed = parseMonthlyChunkInput(req.body);
  if (!parsed.ok) {
    fail(res, 400, { kind: 'validation', message: parsed.message });
    return;
  }
  const { serial, from, to } = parsed.value;

  const credentials = readCredentials();
  if (!credentials.values) {
    fail(res, 500, {
      kind: 'config',
      message: 'T&D APIの認証情報が不足しています（APIキーだけでは認証できません）。',
      hint: credentials.problems.map((problem) => `${problem.name}: ${problem.reason}`).join(' / '),
    });
    return;
  }

  const collected = new Map<number, Point>();
  let cursorTo = to;
  let pages = 0;
  let complete = true;
  let lastCount = 0;

  try {
    while (pages < MAX_PAGES) {
      const result = await wsRequest<DataResponse>('/devices/data', {
        'api-key': credentials.values.apiKey,
        'login-id': credentials.values.loginId,
        'login-pass': credentials.values.loginPass,
        'remote-serial': serial,
        'unixtime-from': from,
        'unixtime-to': cursorTo,
        number: MAX_NUMBER,
        type: 'json',
      });

      pages += 1;
      const rows = result.data.data ?? [];
      lastCount = rows.length;

      let oldest: number | null = null;
      for (const row of rows) {
        const t = Number(row.unixtime);
        if (!Number.isFinite(t)) continue;
        if (oldest === null || t < oldest) oldest = t;
        collected.set(t, { t, ch1: toText(row.ch1), ch2: toText(row.ch2) });
      }

      if (rows.length < MAX_NUMBER) break;
      if (oldest === null || oldest <= from) break;

      // 返却は新しい順。最古の1秒前より前を次の1ページとして取得する。
      cursorTo = oldest;
      if (pages >= MAX_PAGES) {
        complete = false;
        break;
      }
      await sleep(PAGE_DELAY_MS);
    }

    if (lastCount >= MAX_NUMBER) complete = false;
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
    return;
  }

  const rows = [...collected.values()].sort((a, b) => a.t - b.t);
  ok(res, {
    serial,
    from,
    to,
    rows,
    count: rows.length,
    pages,
    complete,
    firstAt: rows.length > 0 ? rows[0].t : null,
    lastAt: rows.length > 0 ? rows[rows.length - 1].t : null,
  });
}

/**
 * Supabase (PostgREST) クライアント — サーバー専用
 *
 * 追加パッケージは使わず fetch で REST API を直接呼ぶ。
 * SUPABASE_SERVICE_ROLE_KEY は絶対にブラウザへ返さない（このファイルは api/ 配下のみ）。
 */

/** 環境変数は呼び出し時に読む（テストや環境の切り替えで値を固定しない） */
function origin(): string {
  return (process.env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
}

function serviceKey(): string {
  return (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
}

export function isSupabaseConfigured(): boolean {
  return Boolean(origin() && serviceKey());
}

export function supabaseMissingVars(): string[] {
  const missing: string[] = [];
  if (!origin()) missing.push('SUPABASE_URL');
  if (!serviceKey()) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  return missing;
}

export class SupabaseError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: string;

  constructor(message: string, options: { status: number; code?: string; details?: string }) {
    super(message);
    this.name = 'SupabaseError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  query?: string;
  body?: unknown;
  prefer?: string;
}

async function call(path: string, options: RequestOptions = {}): Promise<Response> {
  if (!isSupabaseConfigured()) {
    throw new SupabaseError('Supabase の環境変数が未設定です。', { status: 500 });
  }
  const query = options.query ? `?${options.query}` : '';
  const key = serviceKey();
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.prefer) headers.Prefer = options.prefer;

  let response: Response;
  try {
    response = await fetch(`${origin()}/rest/v1/${path}${query}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
    });
  } catch {
    throw new SupabaseError('Supabase に接続できませんでした。', { status: 502 });
  }

  if (!response.ok) {
    let message = `Supabase がエラーを返しました（HTTP ${response.status}）。`;
    let code: string | undefined;
    let details: string | undefined;
    try {
      const payload = (await response.json()) as {
        message?: string;
        code?: string;
        details?: string;
        hint?: string;
      };
      if (payload.message) message = payload.message;
      code = payload.code;
      details = payload.details ?? payload.hint;
    } catch {
      /* ボディがJSONでない場合は既定メッセージのまま */
    }
    throw new SupabaseError(message, { status: response.status, code, details });
  }

  return response;
}

export async function sbSelect<T>(table: string, query: string): Promise<T[]> {
  const response = await call(table, { query });
  return (await response.json()) as T[];
}

export async function sbInsert<T>(table: string, rows: unknown[], prefer = 'return=representation'): Promise<T[]> {
  if (rows.length === 0) return [];
  const response = await call(table, { method: 'POST', body: rows, prefer });
  if (prefer === 'return=minimal') return [];
  return (await response.json()) as T[];
}

export async function sbUpsert(table: string, rows: unknown[], onConflict: string): Promise<void> {
  if (rows.length === 0) return;
  await call(table, {
    method: 'POST',
    query: `on_conflict=${encodeURIComponent(onConflict)}`,
    body: rows,
    prefer: 'resolution=merge-duplicates,return=minimal',
  });
}

export async function sbPatch(table: string, filter: string, values: Record<string, unknown>): Promise<void> {
  await call(table, { method: 'PATCH', query: filter, body: values, prefer: 'return=minimal' });
}

export async function sbDelete(table: string, filter: string): Promise<void> {
  await call(table, { method: 'DELETE', query: filter, prefer: 'return=minimal' });
}

/** Prefer: count=exact で件数だけ取得する */
export async function sbCount(table: string, query: string): Promise<number> {
  const response = await call(table, {
    query: `${query}&select=id&limit=1`,
    prefer: 'count=exact',
  });
  const range = response.headers.get('content-range');
  const total = range?.split('/')[1];
  const parsed = Number(total);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** PostgREST のフィルタ値をエスケープ */
export function q(value: string | number): string {
  return encodeURIComponent(String(value));
}

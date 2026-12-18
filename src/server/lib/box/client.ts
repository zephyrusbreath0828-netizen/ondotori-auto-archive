import { createHash } from 'node:crypto';
import type { BoxEnv } from './config.js';
import { BoxConnectionError, getAccessToken, updateConnection } from './oauth.js';
import type { TokenStore } from './store.js';

/**
 * Box REST API の薄いクライアント（SDK は追加せず fetch のみ）。
 * - アクセストークンは毎回 getAccessToken() で取得（期限切れ間近なら自動更新）。
 * - 401 の場合は一度だけトークンを更新して再試行する。
 * - エラーは日本語の案内文に変換し、トークンや認証ヘッダーはメッセージに含めない。
 */

export class BoxApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'BoxApiError';
    this.status = status;
    this.code = code;
  }
}

export function boxApiMessage(status: number, code: string): string {
  if (status === 0) return 'Boxに接続できませんでした。通信環境を確認して再試行してください。';
  if (status === 401) return 'Boxの認証期限が切れています。「Boxに接続」から再認証してください。';
  if (status === 403) {
    return 'Boxの権限が不足しています。Boxアプリのスコープ（ファイル・フォルダの読み取り／書き込み）と、対象フォルダの権限を確認してください。';
  }
  if (status === 404) {
    return 'Box上の対象（フォルダまたはファイル）が見つかりませんでした。削除または移動されていないか確認してください。';
  }
  if (status === 409 || code === 'item_name_in_use') return '同じ名前のファイルが既に存在します。';
  if (status === 412) return '更新競合が発生しました（別の処理でファイルが更新されました）。再読み込みしてから再試行してください。';
  if (status === 429) return 'Boxへのリクエストが多すぎます。少し待ってから再試行してください。';
  if (status >= 500) return 'Box側で一時的なエラーが発生しています。時間をおいて再試行してください。';
  return `Box APIでエラーが発生しました（HTTP ${status}）。`;
}

interface BoxFetchOptions {
  query?: Record<string, string>;
  body?: BodyInit;
  headers?: Record<string, string>;
  upload?: boolean;
  timeoutMs?: number;
}

const REAUTH_NOTE = 'Boxの認証期限が切れました。「Boxに接続」からもう一度接続してください。';

async function boxFetch(
  env: BoxEnv,
  store: TokenStore,
  method: string,
  path: string,
  options: BoxFetchOptions = {},
): Promise<Response> {
  const base = options.upload ? env.uploadBaseUrl : env.apiBaseUrl;
  const url = new URL(base + path);
  if (options.query) {
    for (const [key, value] of Object.entries(options.query)) url.searchParams.set(key, value);
  }

  const send = async (accessToken: string): Promise<Response> => {
    try {
      return await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(options.headers ?? {}) },
        body: options.body,
        redirect: 'follow',
        cache: 'no-store',
        signal: AbortSignal.timeout(options.timeoutMs ?? 20000),
      });
    } catch {
      throw new BoxApiError(0, 'network', boxApiMessage(0, 'network'));
    }
  };

  let accessToken = await getAccessToken(env, store);
  let response = await send(accessToken);

  if (response.status === 401) {
    accessToken = await getAccessToken(env, store, { rejectedToken: accessToken });
    response = await send(accessToken);
  }

  if (!response.ok) {
    let code = `http_${response.status}`;
    try {
      const body = (await response.json()) as { code?: unknown; error?: unknown };
      if (typeof body.code === 'string') code = body.code;
      else if (typeof body.error === 'string') code = body.error;
    } catch {
      /* JSON でない応答 */
    }
    if (response.status === 401) {
      await updateConnection(env, store, (record) => {
        record.status = 'expired';
        record.lastError = { code: 'refresh_invalid_grant', message: REAUTH_NOTE, at: Date.now() };
      }).catch(() => undefined);
    }
    if (response.status === 403) {
      await updateConnection(env, store, (record) => {
        record.status = 'insufficient_scope';
        record.lastError = { code: 'insufficient_scope', message: boxApiMessage(403, code), at: Date.now() };
      }).catch(() => undefined);
    }
    throw new BoxApiError(response.status, code, boxApiMessage(response.status, code));
  }

  return response;
}

export interface BoxUser {
  id: string;
  name: string;
  login: string;
}

export async function getBoxUser(env: BoxEnv, store: TokenStore): Promise<BoxUser> {
  const response = await boxFetch(env, store, 'GET', '/2.0/users/me', { query: { fields: 'id,name,login' } });
  const json = (await response.json()) as { id?: unknown; name?: unknown; login?: unknown };
  return { id: String(json.id ?? ''), name: String(json.name ?? ''), login: String(json.login ?? '') };
}

export interface BoxFolderInfo {
  id: string;
  name: string;
  parentId: string | null;
  /** null = Box から権限情報が取得できなかった */
  canUpload: boolean | null;
}

export async function getBoxFolder(env: BoxEnv, store: TokenStore, folderId: string): Promise<BoxFolderInfo> {
  const response = await boxFetch(env, store, 'GET', `/2.0/folders/${encodeURIComponent(folderId)}`, {
    query: { fields: 'id,name,parent,permissions' },
  });
  const json = (await response.json()) as {
    id?: unknown;
    name?: unknown;
    parent?: { id?: unknown } | null;
    permissions?: { can_upload?: unknown } | null;
  };
  return {
    id: String(json.id ?? folderId),
    name: String(json.name ?? ''),
    parentId: json.parent && json.parent.id !== undefined ? String(json.parent.id) : null,
    canUpload: typeof json.permissions?.can_upload === 'boolean' ? json.permissions.can_upload : null,
  };
}

export interface BoxFolderEntry {
  id: string;
  name: string;
}

/** 指定フォルダ直下のフォルダ一覧（ファイルは返さない）。1000件ずつページングする */
export async function listBoxFolders(env: BoxEnv, store: TokenStore, folderId: string): Promise<BoxFolderEntry[]> {
  const folders: BoxFolderEntry[] = [];
  let offset = 0;
  for (let page = 0; page < 20; page += 1) {
    const response = await boxFetch(env, store, 'GET', `/2.0/folders/${encodeURIComponent(folderId)}/items`, {
      query: { fields: 'id,type,name', limit: '1000', offset: String(offset) },
    });
    const json = (await response.json()) as {
      entries?: Array<{ id?: unknown; type?: unknown; name?: unknown }>;
      total_count?: unknown;
    };
    const entries = Array.isArray(json.entries) ? json.entries : [];
    for (const entry of entries) {
      if (entry.type === 'folder') folders.push({ id: String(entry.id ?? ''), name: String(entry.name ?? '') });
    }
    offset += entries.length;
    const total = typeof json.total_count === 'number' ? json.total_count : offset;
    if (entries.length === 0 || offset >= total) break;
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  return folders;
}

export interface BoxUploadResult {
  id: string;
  name: string;
  sha1: string;
  size: number;
}

/** 新規ファイルとしてアップロードする（既存ファイルの更新は一切しない）。同名があれば Box は 409 を返す */
export async function uploadBoxFile(
  env: BoxEnv,
  store: TokenStore,
  input: { folderId: string; fileName: string; content: string | Buffer; contentType: string },
): Promise<BoxUploadResult> {
  const form = new FormData();
  form.append('attributes', JSON.stringify({ name: input.fileName, parent: { id: input.folderId } }));
  const blobBody = typeof input.content === 'string' ? input.content : new Uint8Array(input.content);
  form.append('file', new Blob([blobBody], { type: input.contentType }), input.fileName);
  const response = await boxFetch(env, store, 'POST', '/api/2.0/files/content', { upload: true, body: form, timeoutMs: 60000 });
  const json = (await response.json()) as {
    entries?: Array<{ id?: unknown; name?: unknown; sha1?: unknown; size?: unknown }>;
  };
  const entry = Array.isArray(json.entries) ? json.entries[0] : undefined;
  if (!entry || entry.id === undefined) {
    throw new BoxApiError(502, 'upload_no_entry', 'Boxからアップロード結果（ファイルID）が返りませんでした。');
  }
  return {
    id: String(entry.id),
    name: String(entry.name ?? input.fileName),
    sha1: String(entry.sha1 ?? ''),
    size: typeof entry.size === 'number' ? entry.size : 0,
  };
}

export async function downloadBoxFile(
  env: BoxEnv,
  store: TokenStore,
  fileId: string,
): Promise<{ bytes: Buffer; sha1: string }> {
  const response = await boxFetch(env, store, 'GET', `/2.0/files/${encodeURIComponent(fileId)}/content`, {
    timeoutMs: 30000,
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha1 = createHash('sha1').update(bytes).digest('hex');
  return { bytes, sha1 };
}

export async function deleteBoxFile(env: BoxEnv, store: TokenStore, fileId: string): Promise<void> {
  await boxFetch(env, store, 'DELETE', `/2.0/files/${encodeURIComponent(fileId)}`, { query: { fields: 'id,name' } });
}

/* ---- v1.3.0: 日次バックアップ用（ファイル一覧・新バージョンの保存） ---- */

export interface BoxFileEntry {
  id: string;
  name: string;
  sha1: string;
  size: number;
}

/** 指定フォルダ直下のファイル一覧（1000件ずつ、最大20ページ）。フォルダは含めない */
export async function listBoxFiles(env: BoxEnv, store: TokenStore, folderId: string): Promise<BoxFileEntry[]> {
  const files: BoxFileEntry[] = [];
  let offset = 0;
  for (let page = 0; page < 20; page += 1) {
    const response = await boxFetch(env, store, 'GET', `/2.0/folders/${encodeURIComponent(folderId)}/items`, {
      query: { fields: 'id,type,name,sha1,size', limit: '1000', offset: String(offset) },
    });
    const json = (await response.json()) as {
      entries?: Array<{ id?: unknown; type?: unknown; name?: unknown; sha1?: unknown; size?: unknown }>;
      total_count?: unknown;
    };
    const entries = Array.isArray(json.entries) ? json.entries : [];
    for (const entry of entries) {
      if (entry.type === 'file') {
        files.push({
          id: String(entry.id ?? ''),
          name: String(entry.name ?? ''),
          sha1: String(entry.sha1 ?? ''),
          size: typeof entry.size === 'number' ? entry.size : 0,
        });
      }
    }
    offset += entries.length;
    const total = typeof json.total_count === 'number' ? json.total_count : offset;
    if (entries.length === 0 || offset >= total) break;
  }
  return files;
}

/**
 * 既存ファイルの新しいバージョンとしてアップロードする（Box は過去のバージョンを保持する）。
 * 同名の新規作成と違い 409 にならない。attributes は file より先に付ける（Box の仕様）。
 */
export async function uploadBoxFileVersion(
  env: BoxEnv,
  store: TokenStore,
  input: { fileId: string; fileName: string; content: Buffer | string; contentType: string; ifMatch?: string },
): Promise<BoxUploadResult> {
  const form = new FormData();
  form.append('attributes', JSON.stringify({ name: input.fileName }));
  const blobBody = typeof input.content === 'string' ? input.content : new Uint8Array(input.content);
  form.append('file', new Blob([blobBody], { type: input.contentType }), input.fileName);
  const response = await boxFetch(env, store, 'POST', `/api/2.0/files/${encodeURIComponent(input.fileId)}/content`, {
    upload: true,
    body: form,
    // If-Match（ファイルの SHA-1）が一致しない場合は Box が 412 を返す＝更新競合の検出
    headers: input.ifMatch ? { 'If-Match': input.ifMatch } : undefined,
    timeoutMs: 60000,
  });
  const json = (await response.json()) as {
    entries?: Array<{ id?: unknown; name?: unknown; sha1?: unknown; size?: unknown }>;
  };
  const entry = Array.isArray(json.entries) ? json.entries[0] : undefined;
  if (!entry || entry.id === undefined) {
    throw new BoxApiError(502, 'upload_no_entry', 'Boxからアップロード結果（ファイルID）が返りませんでした。');
  }
  return {
    id: String(entry.id),
    name: String(entry.name ?? input.fileName),
    sha1: String(entry.sha1 ?? ''),
    size: typeof entry.size === 'number' ? entry.size : 0,
  };
}

/** v1.4.0: 指定フォルダ直下にフォルダを作成する（同名があれば Box は 409 を返す） */
export async function createBoxFolder(env: BoxEnv, store: TokenStore, parentId: string, name: string): Promise<BoxFolderEntry> {
  const response = await boxFetch(env, store, 'POST', '/2.0/folders', {
    query: { fields: 'id,name' },
    body: JSON.stringify({ name, parent: { id: parentId } }),
    headers: { 'Content-Type': 'application/json' },
  });
  const json = (await response.json()) as { id?: unknown; name?: unknown };
  return { id: String(json.id ?? ''), name: String(json.name ?? name) };
}

export { BoxConnectionError };

// ---- testCsv.ts を統合（ファイル数削減・機能は同じ） ----
/**
 * Box 接続テスト用の CSV。実在の観測データは一切含まない（架空の測定値）。
 * 文字コードは Excel で開けるよう UTF-8 BOM 付き、改行は CRLF。
 */
export const BOX_TEST_FILE_BASE = 'ondotori_box_connection_test.csv';

const ROWS: Array<[string, string, string, string, string]> = [
  ['2020-01-01 00:00', 'テスト機器A', '温度', '20.0', '℃'],
  ['2020-01-01 01:00', 'テスト機器A', '温度', '20.4', '℃'],
  ['2020-01-01 02:00', 'テスト機器A', '温度', '19.8', '℃'],
  ['2020-01-01 00:00', 'テスト機器B', '水温', '12.5', '℃'],
  ['2020-01-01 01:00', 'テスト機器B', '水温', '12.3', '℃'],
  ['2020-01-01 02:00', 'テスト機器B', '水温', '12.4', '℃'],
];

export interface TestCsv {
  /** 基本のファイル名（同名ファイルが既にある場合は時刻付きの名前に変える） */
  fileName: string;
  text: string;
  sha1: string;
  bytes: number;
}

export function buildTestCsv(now: Date): TestCsv {
  const lines = [
    '# Ondotori Auto Archive / Box 接続テスト用のダミーファイルです。',
    '# 架空の測定値のみで、実際の観測データは含まれていません。',
    `# 生成日時: ${now.toISOString()}`,
    '日時,機器名,チャンネル,測定値,単位',
    ...ROWS.map((row) => row.join(',')),
  ];
  const text = `\uFEFF${lines.join('\r\n')}\r\n`;
  const buffer = Buffer.from(text, 'utf8');
  return {
    fileName: BOX_TEST_FILE_BASE,
    text,
    sha1: createHash('sha1').update(buffer).digest('hex'),
    bytes: buffer.byteLength,
  };
}

/** 同名ファイルがあるときの代替名（上書きはせず、必ず新しいファイルとして作る） */
export function timestampedTestFileName(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}` +
    `-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `ondotori_box_connection_test_${stamp}Z.csv`;
}

export function sha1Hex(buffer: Buffer | Uint8Array): string {
  return createHash('sha1').update(buffer).digest('hex');
}

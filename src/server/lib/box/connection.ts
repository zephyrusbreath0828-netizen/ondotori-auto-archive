import type { BoxEnv } from './config.js';
import { AAD_CONNECTION, decryptJson, encryptJson, parseEncryptionKey } from './crypto.js';
import { BoxOAuthError, requestToken, tokensFromResponse, type BoxTokens, type TokenResponse } from './oauth.js';
import { withLock, type TokenStore } from './store.js';

/**
 * Box 接続レコード（トークン・アカウント・保存先フォルダ・最終結果）の読み書き。
 *
 * - レコード全体を AES-256-GCM で暗号化してから保存する（平文のトークンは保存しない）。
 * - 更新は必ず withLock の中で「読み直す → 変更する → 書き込む」。
 * - リフレッシュトークンは Box 側で1回限り（使用すると新しい値に変わる）。
 *   取得に失敗したときは既存レコードを書き換えず、認証期限切れの状態だけを記録する。
 */

export const BOX_CONNECTION_KEY = 'ondotori:box:connection:v1';
export const BOX_LOCK_NAME = 'ondotori:box:lock:connection';

export type BoxConnectionStatus = 'connected' | 'expired' | 'error' | 'insufficient_scope';

export interface BoxTestStep {
  id: string;
  label: string;
  status: 'ok' | 'fail' | 'skip';
  message: string;
}

export interface BoxAccount {
  id: string;
  name: string;
  login: string;
}

export interface BoxBackupResult {
  at: number;
  ok: boolean;
  kind: 'test';
  fileName: string;
  fileId: string | null;
  bytes: number;
  message: string;
}

export interface BoxTestResult {
  at: number;
  ok: boolean;
  fileName: string;
  fileId: string | null;
  sha1: string | null;
  bytes: number | null;
  message: string;
  steps: BoxTestStep[];
}

export interface BoxConnectionRecord {
  version: 1;
  account: BoxAccount | null;
  tokens: BoxTokens | null;
  status: BoxConnectionStatus;
  /** 最初に接続した日時（ミリ秒） */
  connectedAt: number | null;
  /** 最後に認証（初回接続またはトークン更新）した日時 */
  lastAuthAt: number | null;
  /** 最後に Box へ接続確認できた日時 */
  lastCheckedAt: number | null;
  lastRefreshedAt: number | null;
  folder: { id: string; name: string } | null;
  lastBackup: BoxBackupResult | null;
  lastTest: BoxTestResult | null;
  lastError: { code: string; message: string; at: number } | null;
  updatedAt: number;
}

export type BoxConnectionErrorCode = 'not_connected' | 'expired' | 'store' | 'config';

export class BoxConnectionError extends Error {
  readonly code: BoxConnectionErrorCode;
  constructor(code: BoxConnectionErrorCode, message: string) {
    super(message);
    this.name = 'BoxConnectionError';
    this.code = code;
  }
}

const REAUTH_MESSAGE =
  'Boxの認証期限が切れました（または接続が解除されました）。「Boxに接続」からもう一度接続してください。';

function emptyRecord(): BoxConnectionRecord {
  return {
    version: 1,
    account: null,
    tokens: null,
    status: 'connected',
    connectedAt: null,
    lastAuthAt: null,
    lastCheckedAt: null,
    lastRefreshedAt: null,
    folder: null,
    lastBackup: null,
    lastTest: null,
    lastError: null,
    updatedAt: Date.now(),
  };
}

function keyOf(env: BoxEnv): Buffer {
  const key = parseEncryptionKey(env.encryptionKeyRaw);
  if (!key) throw new BoxConnectionError('config', 'BOX_TOKEN_ENCRYPTION_KEY が正しく設定されていません。');
  return key;
}

export async function readConnection(
  env: BoxEnv,
  store: TokenStore,
): Promise<{ record: BoxConnectionRecord | null; corrupt: boolean }> {
  const raw = await store.get(BOX_CONNECTION_KEY);
  if (!raw) return { record: null, corrupt: false };
  try {
    const parsed = JSON.parse(decryptJson<string>(raw, keyOf(env), AAD_CONNECTION)) as BoxConnectionRecord;
    if (!parsed || parsed.version !== 1) return { record: null, corrupt: true };
    return { record: parsed, corrupt: false };
  } catch {
    // 暗号化キーの変更・データ破損。トークンは使えないので再接続を案内する（既存データは消さない）。
    return { record: null, corrupt: true };
  }
}

export async function writeConnection(env: BoxEnv, store: TokenStore, record: BoxConnectionRecord): Promise<void> {
  record.updatedAt = Date.now();
  await store.set(BOX_CONNECTION_KEY, encryptJson(JSON.stringify(record), keyOf(env), AAD_CONNECTION));
}

export async function deleteConnection(store: TokenStore): Promise<void> {
  await store.del(BOX_CONNECTION_KEY);
}

/** ロックを取って読み直し → 変更 → 書き込み。レコードが無ければ null。 */
export async function updateConnection(
  env: BoxEnv,
  store: TokenStore,
  mutate: (record: BoxConnectionRecord) => void,
): Promise<BoxConnectionRecord | null> {
  return withLock(store, BOX_LOCK_NAME, async () => {
    const { record } = await readConnection(env, store);
    if (!record) return null;
    mutate(record);
    await writeConnection(env, store, record);
    return record;
  });
}

async function refreshInsideLock(
  env: BoxEnv,
  store: TokenStore,
  record: BoxConnectionRecord,
): Promise<BoxConnectionRecord> {
  if (!record.tokens?.refreshToken) {
    throw new BoxConnectionError('expired', REAUTH_MESSAGE);
  }
  const now = Date.now();
  let payload: TokenResponse;
  try {
    payload = await requestToken(env, { grant_type: 'refresh_token', refresh_token: record.tokens.refreshToken });
  } catch (error) {
    const invalidGrant =
      error instanceof BoxOAuthError &&
      (error.error === 'invalid_grant' ||
        error.error === 'invalid_token' ||
        error.status === 400 ||
        error.status === 401);
    if (invalidGrant) {
      // 失敗を記録するだけで、保存済みのトークン類は書き換えない（消さない）。
      record.status = 'expired';
      record.lastError = { code: 'refresh_invalid_grant', message: REAUTH_MESSAGE, at: now };
      await writeConnection(env, store, record);
      throw new BoxConnectionError('expired', REAUTH_MESSAGE);
    }
    // 通信エラー・Box の一時障害: レコードは変更しない（次回再試行できる）。
    throw error;
  }

  record.tokens = tokensFromResponse(payload, now, record.tokens.refreshToken);
  record.status = 'connected';
  record.lastAuthAt = now;
  record.lastRefreshedAt = now;
  record.lastError = null;
  await writeConnection(env, store, record);
  return record;
}

export interface AccessTokenOptions {
  /** 直前に 401 で拒否されたアクセストークン。これが依然として保存値なら強制更新する */
  rejectedToken?: string;
}

/**
 * 有効なアクセストークンを返す。期限が近い（60秒以内）または rejectedToken と一致する場合は
 * ロック内でリフレッシュする。並行リクエストはロック待ちの後に最新のレコードを読み直すため、
 * 同じリフレッシュトークンを2回使うことはない。
 */
export async function getAccessToken(
  env: BoxEnv,
  store: TokenStore,
  options: AccessTokenOptions = {},
): Promise<string> {
  return withLock(store, BOX_LOCK_NAME, async () => {
    const { record, corrupt } = await readConnection(env, store);
    if (corrupt) {
      throw new BoxConnectionError(
        'expired',
        '保存された接続情報を読み取れませんでした（暗号化キーの変更など）。「Boxに接続」から再接続してください。',
      );
    }
    if (!record || !record.tokens) {
      throw new BoxConnectionError('not_connected', 'Boxに接続されていません。「Boxに接続」から接続してください。');
    }

    const now = Date.now();
    if (record.tokens.refreshTokenExpiresAt <= now) {
      if (record.status !== 'expired') {
        record.status = 'expired';
        record.lastError = { code: 'refresh_expired', message: REAUTH_MESSAGE, at: now };
        await writeConnection(env, store, record);
      }
      throw new BoxConnectionError('expired', REAUTH_MESSAGE);
    }

    const expiresSoon = record.tokens.accessTokenExpiresAt - 60_000 <= now;
    const rejected = options.rejectedToken !== undefined && options.rejectedToken === record.tokens.accessToken;
    if (!expiresSoon && !rejected) return record.tokens.accessToken;

    const updated = await refreshInsideLock(env, store, record);
    if (!updated.tokens) throw new BoxConnectionError('expired', REAUTH_MESSAGE);
    return updated.tokens.accessToken;
  });
}

export function createEmptyRecord(): BoxConnectionRecord {
  return emptyRecord();
}

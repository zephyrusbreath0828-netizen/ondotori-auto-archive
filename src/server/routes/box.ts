import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, ok, type ErrorKind } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import {
  appOrigin,
  boxConfigStatus,
  boxEnv,
  suggestedRedirectUri,
  type BoxEnv,
} from '../lib/box/config.js';
import {
  BoxConnectionError,
  readConnection,
  updateConnection,
  writeConnection,
  BOX_CONNECTION_KEY,
  BOX_LOCK_NAME,
  type BoxBackupResult,
  type BoxConnectionRecord,
  type BoxTestResult,
  type BoxTestStep,
} from '../lib/box/oauth.js';
import {
  BoxApiError,
  deleteBoxFile,
  downloadBoxFile,
  getBoxFolder,
  getBoxUser,
  listBoxFolders,
  uploadBoxFile,
  type BoxUploadResult,
  type BoxUser,
} from '../lib/box/client.js';
import {
  BoxOAuthError,
  buildAuthorizeUrl,
  buildStateCookie,
  clearStateCookie,
  consumeOAuthState,
  createOAuthState,
  requestToken,
  revokeToken,
  tokensFromResponse,
  verifyStateCookie,
} from '../lib/box/oauth.js';
import { resolveTokenStore, StoreError, withLock, type TokenStore } from '../lib/box/store.js';
import { buildTestCsv, timestampedTestFileName, type TestCsv } from '../lib/box/client.js';

/**
 * v1.2.0: Box OAuth 2.0 連携（接続・状態・フォルダ選択・テストCSV保存）。
 * すべてサーバー側で実行し、アクセストークン・リフレッシュトークン・Client Secret は
 * ブラウザへ返さない。日次バックアップ等の自動実行は今回のバージョンでは有効にしない。
 */

const REAUTH_MESSAGE =
  'Boxの認証期限が切れました（または接続が解除されました）。「Boxに接続」からもう一度接続してください。';

export type PublicConnectionState = 'connected' | 'disconnected' | 'expired' | 'error' | 'insufficient';

export interface PublicConnection {
  state: PublicConnectionState;
  account: BoxConnectionRecord['account'];
  connectedAt: number | null;
  lastAuthAt: number | null;
  lastCheckedAt: number | null;
  folder: BoxConnectionRecord['folder'];
  lastBackup: BoxBackupResult | null;
  lastTest: BoxTestResult | null;
  lastError: BoxConnectionRecord['lastError'];
}

const EMPTY_CONNECTION: PublicConnection = {
  state: 'disconnected',
  account: null,
  connectedAt: null,
  lastAuthAt: null,
  lastCheckedAt: null,
  folder: null,
  lastBackup: null,
  lastTest: null,
  lastError: null,
};

function toPublicConnection(record: BoxConnectionRecord | null, corrupt: boolean): PublicConnection {
  if (corrupt) {
    return {
      ...EMPTY_CONNECTION,
      state: 'error',
      lastError: { code: 'store_corrupt', message: '保存された接続情報を読み取れませんでした（暗号化キーの変更など）。「Boxに接続」から再接続してください。', at: Date.now() },
    };
  }
  if (!record || !record.tokens) return { ...EMPTY_CONNECTION };
  let state: PublicConnectionState = 'connected';
  if (record.status === 'expired' || record.tokens.refreshTokenExpiresAt <= Date.now()) state = 'expired';
  else if (record.status === 'insufficient_scope') state = 'insufficient';
  else if (record.status === 'error') state = 'error';
  const lastError = record.lastError ?? (state === 'expired' ? { code: 'refresh_expired', message: REAUTH_MESSAGE, at: Date.now() } : null);
  return {
    state,
    account: record.account,
    connectedAt: record.connectedAt,
    lastAuthAt: record.lastAuthAt,
    lastCheckedAt: record.lastCheckedAt,
    folder: record.folder,
    lastBackup: record.lastBackup,
    lastTest: record.lastTest,
    lastError,
  };
}

interface BoxContext {
  env: BoxEnv;
  store: TokenStore;
}

/** 設定が揃っていなければ 503 を返して null */
function resolveContext(res: VercelResponse): BoxContext | null {
  const env = boxEnv();
  const { store, localFile } = resolveTokenStore();
  const status = boxConfigStatus(env, store !== null, localFile);
  if (!status.configured || !store) {
    fail(res, 503, {
      kind: 'config',
      message: 'Box連携の設定が完了していないため実行できません。',
      hint: `未設定: ${status.missing.join(', ') || '（なし）'}${status.problems.length > 0 ? ` / ${status.problems.join(' ')}` : ''}`,
    });
    return null;
  }
  return { env, store };
}

function handleBoxError(res: VercelResponse, error: unknown): void {
  if (res.writableEnded) return;
  if (error instanceof BoxConnectionError) {
    if (error.code === 'not_connected') {
      fail(res, 409, { kind: 'validation', message: error.message, hint: '「Boxに接続」から接続してください。' });
      return;
    }
    if (error.code === 'expired') {
      fail(res, 409, { kind: 'auth', message: error.message });
      return;
    }
    fail(res, 503, { kind: 'config', message: error.message });
    return;
  }
  if (error instanceof BoxApiError) {
    const kind: ErrorKind =
      error.status === 403 ? 'permission' : error.status === 401 ? 'auth' : error.status === 429 ? 'rate' : error.status === 400 || error.status === 409 ? 'validation' : 'upstream';
    fail(res, error.status === 403 ? 403 : 502, { kind, message: error.message, apiCode: error.code });
    return;
  }
  if (error instanceof BoxOAuthError) {
    fail(res, 502, { kind: 'auth', message: error.message, apiCode: error.error });
    return;
  }
  if (error instanceof StoreError) {
    fail(res, 503, {
      kind: 'config',
      message: error.message,
      apiCode: error.code,
      hint: 'トークンの保存先（Upstash Redis）の設定と稼働状況を確認してください。',
    });
    return;
  }
  fail(res, 500, { kind: 'upstream', message: 'Box連携の処理でエラーが発生しました。' });
}

function messageOf(error: unknown): string {
  if (error instanceof BoxApiError || error instanceof BoxConnectionError || error instanceof BoxOAuthError || error instanceof StoreError) {
    return error.message;
  }
  return '予期しないエラーが発生しました。';
}

/* ============================ GET /api/box/status ============================ */

export async function boxStatus(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  try {
    const env = boxEnv();
    const { store, localFile } = resolveTokenStore();
    const config = boxConfigStatus(env, store !== null, localFile);
    let connection: PublicConnection = { ...EMPTY_CONNECTION };
    if (config.configured && store) {
      try {
        const { record, corrupt } = await readConnection(env, store);
        connection = toPublicConnection(record, corrupt);
      } catch {
        connection = {
          ...EMPTY_CONNECTION,
          state: 'error',
          lastError: { code: 'store_unavailable', message: 'トークンの保存先に接続できませんでした。時間をおいて再試行してください。', at: Date.now() },
        };
      }
    }
    ok(res, {
      configured: config.configured,
      missing: config.missing,
      problems: config.problems,
      storage: store ? store.kind : null,
      suggestedRedirectUri: suggestedRedirectUri(req),
      connection,
    });
  } catch (error) {
    handleBoxError(res, error);
  }
}

/* ============================ POST /api/box/connect ============================ */

export async function boxConnect(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = resolveContext(res);
  if (!ctx) return;
  try {
    const { env, store } = ctx;
    // 登録されるリダイレクトURIと、いま表示しているサイトのオリジンが一致することを確認する
    const origin = appOrigin(req);
    let redirectOrigin = '';
    try {
      redirectOrigin = new URL(env.redirectUri).origin;
    } catch {
      redirectOrigin = '';
    }
    if (!origin || redirectOrigin !== origin) {
      fail(res, 500, {
        kind: 'config',
        message: 'BOX_REDIRECT_URI のホストが、いま開いているサイトと一致しません。',
        hint: `BOX_REDIRECT_URI には ${suggestedRedirectUri(req) ?? 'https://<このサイトのホスト>/api/box/callback'} を設定してください。`,
      });
      return;
    }
    const { state, challenge } = await createOAuthState(env, store, env.redirectUri);
    const authorizeUrl = buildAuthorizeUrl(env, state, challenge, env.redirectUri);
    res.setHeader('Set-Cookie', buildStateCookie(state));
    ok(res, { authorizeUrl });
  } catch (error) {
    handleBoxError(res, error);
  }
}

/* ============================ GET /api/box/callback ============================ */

export async function boxCallback(req: VercelRequest, res: VercelResponse): Promise<void> {
  const env = boxEnv();
  const origin = appOrigin(req);
  const redirectTo = (params: Record<string, string>): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Set-Cookie', clearStateCookie());
    res.setHeader('Location', `${origin}/?${new URLSearchParams(params).toString()}`);
    res.status(302).end();
  };

  try {
    const { store } = resolveTokenStore();
    if (!store || !boxConfigStatus(env, true, false).configured) {
      redirectTo({ tab: 'box', box: 'error', code: 'config' });
      return;
    }
    const query = req.query as Record<string, unknown>;
    const state = typeof query.state === 'string' ? query.state : '';
    // 1) state の形式・Cookie との一致（このブラウザで開始した認証か）
    if (!state) {
      redirectTo({ tab: 'box', box: 'error', code: 'state_missing' });
      return;
    }
    if (verifyStateCookie(req.headers.cookie, state) === false) {
      redirectTo({ tab: 'box', box: 'error', code: 'state_mismatch' });
      return;
    }
    // 2) サーバー側の state レコード（一度きり・10分で失効）
    const saved = await consumeOAuthState(env, store, state);
    if (!saved) {
      redirectTo({ tab: 'box', box: 'error', code: 'state_expired' });
      return;
    }
    // 3) 保存時に固定した redirect_uri と現在の設定が一致すること（クエリの redirect_uri は信用しない）
    if (saved.redirectUri !== env.redirectUri) {
      redirectTo({ tab: 'box', box: 'error', code: 'state_mismatch' });
      return;
    }
    // 4) 利用者が Box の画面で拒否した場合など
    if (typeof query.error === 'string' && query.error) {
      redirectTo({ tab: 'box', box: 'error', code: query.error === 'access_denied' ? 'denied' : 'oauth_error' });
      return;
    }
    const code = typeof query.code === 'string' ? query.code : '';
    if (!code) {
      redirectTo({ tab: 'box', box: 'error', code: 'code_missing' });
      return;
    }
    // 5) 認証コードをトークンに交換（PKCE の code_verifier を送る）
    let tokenPayload;
    try {
      tokenPayload = await requestToken(env, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: saved.redirectUri,
        code_verifier: saved.codeVerifier,
      });
    } catch (error) {
      const expired = error instanceof BoxOAuthError && error.error === 'invalid_grant';
      redirectTo({ tab: 'box', box: 'error', code: expired ? 'code_expired' : 'token_exchange_failed' });
      return;
    }
    // 6) 接続アカウントの確認
    let account: { id: string; name: string; login: string };
    try {
      const response = await fetch(`${env.apiBaseUrl}/2.0/users/me?fields=id,name,login`, {
        headers: { Authorization: `Bearer ${tokenPayload.access_token}`, Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error('me_failed');
      const json = (await response.json()) as { id?: unknown; name?: unknown; login?: unknown };
      account = { id: String(json.id ?? ''), name: String(json.name ?? ''), login: String(json.login ?? '') };
    } catch {
      redirectTo({ tab: 'box', box: 'error', code: 'account_fetch_failed' });
      return;
    }
    // 7) 暗号化して保存（ロック内で読み直してから書く）
    const now = Date.now();
    try {
      await withLock(store, BOX_LOCK_NAME, async () => {
        const { record } = await readConnection(env, store);
        const sameAccount = Boolean(record?.account && record.account.id === account.id);
        const base: BoxConnectionRecord = sameAccount && record
          ? record
          : {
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
              updatedAt: now,
            };
        const next: BoxConnectionRecord = {
          ...base,
          account,
          tokens: tokensFromResponse(tokenPayload, now, tokenPayload.refresh_token ?? ''),
          status: 'connected',
          connectedAt: sameAccount && base.connectedAt ? base.connectedAt : now,
          lastAuthAt: now,
          lastError: null,
          updatedAt: now,
        };
        await writeConnection(env, store, next);
      });
    } catch {
      redirectTo({ tab: 'box', box: 'error', code: 'store_failed' });
      return;
    }
    redirectTo({ tab: 'box', box: 'connected' });
  } catch {
    redirectTo({ tab: 'box', box: 'error', code: 'unexpected' });
  }
}

/* ============================ POST /api/box/disconnect ============================ */

export async function boxDisconnect(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = resolveContext(res);
  if (!ctx) return;
  try {
    const { env, store } = ctx;
    let token: string | null = null;
    await withLock(store, BOX_LOCK_NAME, async () => {
      try {
        const { record } = await readConnection(env, store);
        token = record?.tokens?.refreshToken || record?.tokens?.accessToken || null;
      } catch {
        token = null;
      }
      await store.del(BOX_CONNECTION_KEY);
    });
    const revoked = token ? await revokeToken(env, token) : false;
    ok(res, { disconnected: true, revoked });
  } catch (error) {
    handleBoxError(res, error);
  }
}

/* ============================ POST /api/box/check ============================ */

export async function boxCheck(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = resolveContext(res);
  if (!ctx) return;
  try {
    const { env, store } = ctx;
    const user = await getBoxUser(env, store);
    const record = await updateConnection(env, store, (r) => {
      r.lastCheckedAt = Date.now();
      r.status = 'connected';
      r.lastError = null;
      if (!r.account) r.account = user;
    });
    if (!record) {
      fail(res, 409, { kind: 'auth', message: 'Boxに接続されていません。「Boxに接続」から接続してください。' });
      return;
    }
    ok(res, { connection: toPublicConnection(record, false), account: user });
  } catch (error) {
    handleBoxError(res, error);
  }
}

/* ============================ GET /api/box/folders ============================ */

export async function boxFolders(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = resolveContext(res);
  if (!ctx) return;
  try {
    const { env, store } = ctx;
    const raw = typeof req.query.folderId === 'string' ? req.query.folderId : '0';
    const folderId = /^\d{1,20}$/.test(raw) ? raw : '0';
    const info = await getBoxFolder(env, store, folderId);
    const folders = await listBoxFolders(env, store, folderId);
    ok(res, { folder: info, parentId: info.parentId, folders, fetchedAt: Date.now() });
  } catch (error) {
    handleBoxError(res, error);
  }
}

/* ============================ POST /api/box/folder（保存先の選択） ============================ */

export async function boxSelectFolder(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = resolveContext(res);
  if (!ctx) return;
  try {
    const { env, store } = ctx;
    const body = (req.body ?? {}) as Record<string, unknown>;
    // v1.6.1: 保存するのは「リクエストで指定されたフォルダID」だけ（画面で現在選択しているフォルダ）。
    // 以前に設定されていたフォルダIDは使わない。
    const folderId =
      typeof body.folderId === 'string'
        ? body.folderId.trim()
        : typeof body.folderId === 'number' && Number.isSafeInteger(body.folderId)
          ? String(body.folderId)
          : '';
    if (!/^\d{1,20}$/.test(folderId)) {
      fail(res, 400, { kind: 'validation', message: '保存先フォルダの指定が正しくありません。' });
      return;
    }
    const info = await getBoxFolder(env, store, folderId);
    if (info.canUpload === false) {
      fail(res, 403, {
        kind: 'permission',
        message: `フォルダ「${info.name}」への書き込み権限がありません。別のフォルダを選ぶか、Box側のフォルダ権限を確認してください。`,
      });
      return;
    }
    const before = (await readConnection(env, store)).record?.folder ?? null;
    const record = await updateConnection(env, store, (r) => {
      r.folder = { id: info.id, name: info.name };
    });
    if (!record) {
      fail(res, 409, { kind: 'auth', message: 'Boxに接続されていません。「Boxに接続」から接続してください。' });
      return;
    }
    // v1.6.1: 書き込み後に Upstash から読み直し、指定したフォルダIDが実際に保存されたことを確認する。
    // 確認できない場合は成功を返さない。
    const persistedRecord = (await readConnection(env, store)).record;
    const persisted = persistedRecord?.folder ?? null;
    if (!persistedRecord || !persisted || persisted.id !== info.id) {
      fail(res, 500, {
        kind: 'upstream',
        message: '保存先フォルダを保存できませんでした（保存後の設定を確認できませんでした）。以前の設定を維持しています。',
        hint: before ? `現在の保存先: ${before.name}（ID: ${before.id}）` : undefined,
      });
      return;
    }
    ok(res, { folder: persisted, canUpload: info.canUpload, previousFolder: before, persisted: true });
  } catch (error) {
    handleBoxError(res, error);
  }
}

/* ============================ POST /api/box/test-upload ============================ */

const TEST_STEPS: Array<{ id: string; label: string }> = [
  { id: 'auth', label: 'Boxの認証状態を確認' },
  { id: 'folder', label: '保存先フォルダのアクセス権限を確認' },
  { id: 'generate', label: 'テスト用CSVを生成' },
  { id: 'upload', label: 'Boxへアップロード' },
  { id: 'result', label: 'アップロード結果を確認' },
  { id: 'fileid', label: 'ファイルIDを取得' },
  { id: 'verify', label: '保存済みファイルを再取得して内容を検証' },
  { id: 'summary', label: 'テスト結果を画面に表示' },
];

export async function boxTestUpload(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = resolveContext(res);
  if (!ctx) return;
  const { env, store } = ctx;
  const startedAt = new Date();
  const stepMap = new Map<string, BoxTestStep>();
  const setStep = (id: string, status: BoxTestStep['status'], message: string): void => {
    const def = TEST_STEPS.find((s) => s.id === id);
    stepMap.set(id, { id, label: def?.label ?? id, status, message });
  };
  const orderedSteps = (): BoxTestStep[] =>
    TEST_STEPS.map((def) => stepMap.get(def.id) ?? { ...def, status: 'skip' as const, message: '前の手順で失敗したため実行していません。' });

  let csv: TestCsv | null = null;
  let uploaded: BoxUploadResult | null = null;
  let fileName: string | null = null;

  const finish = async (overallOk: boolean, message: string): Promise<void> => {
    const list = orderedSteps();
    const nowMs = Date.now();
    const test: BoxTestResult = {
      at: nowMs,
      ok: overallOk,
      fileName: fileName ?? '',
      fileId: uploaded?.id ?? null,
      sha1: uploaded?.sha1 || csv?.sha1 || null,
      bytes: uploaded?.size ?? csv?.bytes ?? null,
      message,
      steps: list,
    };
    try {
      await updateConnection(env, store, (record) => {
        record.lastTest = test;
        record.lastBackup = {
          at: nowMs,
          ok: overallOk,
          kind: 'test',
          fileName: test.fileName,
          fileId: test.fileId,
          bytes: test.bytes ?? 0,
          message,
        };
      });
    } catch {
      /* 結果の保存に失敗しても、テスト自体の結果は返す */
    }
    ok(res, {
      at: nowMs,
      ok: overallOk,
      message,
      fileName: test.fileName,
      fileId: test.fileId,
      sha1: test.sha1,
      bytes: test.bytes,
      steps: list,
    });
  };

  try {
    // 1) 認証状態
    let user: BoxUser;
    try {
      user = await getBoxUser(env, store);
      setStep('auth', 'ok', `接続アカウント: ${user.name}（${user.login}）`);
    } catch (error) {
      setStep('auth', 'fail', messageOf(error));
      await finish(false, 'Boxの認証状態を確認できませんでした。');
      return;
    }

    // 2) 保存先フォルダの権限
    const { record } = await readConnection(env, store);
    const folder = record?.folder ?? null;
    if (!folder) {
      setStep('folder', 'fail', 'バックアップ先フォルダが未選択です。「バックアップ先を選択」からフォルダを選んでください。');
      await finish(false, 'バックアップ先フォルダが未選択です。');
      return;
    }
    try {
      const info = await getBoxFolder(env, store, folder.id);
      if (info.canUpload === false) {
        setStep('folder', 'fail', `フォルダ「${info.name}」への書き込み権限がありません。Box側のフォルダ権限を確認してください。`);
        await finish(false, '保存先フォルダへの書き込み権限がありません。');
        return;
      }
      setStep('folder', 'ok', `保存先: ${info.name}（ID: ${info.id}）／書き込み可`);
    } catch (error) {
      setStep('folder', 'fail', messageOf(error));
      await finish(false, '保存先フォルダを確認できませんでした。');
      return;
    }

    // 3) テストCSV（架空の測定値のみ）
    csv = buildTestCsv(startedAt);
    fileName = csv.fileName;
    setStep('generate', 'ok', `${csv.fileName}（${csv.bytes} バイト・架空の測定値のみ／実際の観測データは含みません）`);

    // 4) アップロード（同名があれば 409 → 時刻付きの別名で新規作成。既存ファイルは変更しない）
    try {
      uploaded = await uploadBoxFile(env, store, { folderId: folder.id, fileName: csv.fileName, content: csv.text, contentType: 'text/csv' });
      setStep('upload', 'ok', `「${uploaded.name}」をアップロードしました。`);
    } catch (error) {
      if (error instanceof BoxApiError && error.status === 409) {
        const alt = timestampedTestFileName(startedAt);
        try {
          uploaded = await uploadBoxFile(env, store, { folderId: folder.id, fileName: alt, content: csv.text, contentType: 'text/csv' });
          fileName = alt;
          setStep('upload', 'ok', `同名ファイルがあったため「${alt}」としてアップロードしました（既存ファイルは変更していません）。`);
        } catch (retryError) {
          setStep('upload', 'fail', messageOf(retryError));
          await finish(false, 'テストCSVをアップロードできませんでした。');
          return;
        }
      } else {
        setStep('upload', 'fail', messageOf(error));
        await finish(false, 'テストCSVをアップロードできませんでした。');
        return;
      }
    }
    const upload = uploaded;
    if (!upload) {
      setStep('upload', 'fail', 'アップロード結果を取得できませんでした。');
      await finish(false, 'テストCSVをアップロードできませんでした。');
      return;
    }

    // 5) アップロード結果
    setStep('result', 'ok', `Boxが受け付けた内容: ファイル名「${upload.name}」／${upload.size} バイト`);
    // 6) ファイルID
    setStep('fileid', 'ok', `ファイルID: ${upload.id}`);

    // 7) 再取得して内容を検証
    try {
      const downloaded = await downloadBoxFile(env, store, upload.id);
      const servedSha1 = upload.sha1;
      const shaOk = downloaded.sha1 === csv.sha1 && (servedSha1 === '' || servedSha1 === downloaded.sha1);
      const contentOk = downloaded.bytes.toString('utf8') === csv.text;
      if (!shaOk || !contentOk) {
        setStep(
          'verify',
          'fail',
          `再取得したファイルの内容が一致しませんでした（SHA-1: ${downloaded.sha1.slice(0, 12)}…${contentOk ? '' : '／本文が不一致'}）。`,
        );
        await finish(false, 'アップロード結果の検証に失敗しました。');
        return;
      }
      setStep('verify', 'ok', `再取得したファイルの SHA-1 が一致しました（${downloaded.sha1.slice(0, 12)}…／${downloaded.bytes.byteLength} バイト）。`);
    } catch (error) {
      setStep('verify', 'fail', messageOf(error));
      await finish(false, '保存済みファイルを再取得できませんでした。');
      return;
    }

    // 8) 結果
    setStep('summary', 'ok', 'すべての手順に成功しました。テストファイルは「テストファイルを削除」から削除できます（削除前に確認します）。');
    await finish(true, 'テストCSVの保存と検証に成功しました。');
  } catch (error) {
    handleBoxError(res, error);
  }
}

/* ============================ POST /api/box/test-file/delete ============================ */

export async function boxTestFileDelete(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = resolveContext(res);
  if (!ctx) return;
  try {
    const { env, store } = ctx;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fileId = typeof body.fileId === 'string' ? body.fileId : '';
    if (body.confirm !== true) {
      fail(res, 400, {
        kind: 'validation',
        message: 'テストファイルを削除するには確認が必要です。',
        hint: '画面の確認ダイアログで「削除する」を選んでから実行してください。',
      });
      return;
    }
    if (!/^\d{1,20}$/.test(fileId)) {
      fail(res, 400, { kind: 'validation', message: '削除するファイルの指定が正しくありません。' });
      return;
    }
    const { record } = await readConnection(env, store);
    const testFileId = record?.lastTest?.fileId ?? null;
    if (!record || !testFileId || testFileId !== fileId) {
      fail(res, 400, {
        kind: 'validation',
        message: '削除できるのは、このアプリが保存した接続テスト用ファイルだけです。',
      });
      return;
    }
    try {
      await deleteBoxFile(env, store, fileId);
    } catch (error) {
      // すでに削除されている場合は成功として扱う
      if (!(error instanceof BoxApiError && error.status === 404)) throw error;
    }
    await updateConnection(env, store, (r) => {
      if (r.lastTest) {
        r.lastTest = { ...r.lastTest, fileId: null, message: `${r.lastTest.message}（テストファイルは削除済み）` };
      }
      if (r.lastBackup && r.lastBackup.fileId === fileId) {
        r.lastBackup = { ...r.lastBackup, fileId: null };
      }
    });
    ok(res, { deleted: true, fileId });
  } catch (error) {
    handleBoxError(res, error);
  }
}

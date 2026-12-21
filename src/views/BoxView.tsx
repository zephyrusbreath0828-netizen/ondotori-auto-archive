import { useCallback, useEffect, useState } from 'react';
import { api, ApiClientError } from '../lib/api';
import { formatEpochJst } from '../lib/format';
import { Notice } from '../components/Notice';
import type {
  BackupRunResponse,
  BackupStatusResponse,
  BackupVerifyResponse,
  BoxConnectionView,
  BoxFolderRef,
  BoxFoldersResponse,
  BoxStatusResponse,
  BoxTestStepView,
  BoxTestUploadResponse,
  BackupRunHistoryView,
  AnalysisExcelGenerateResponse,
  AnalysisExcelSaveResponse,
  AnalysisMonthlyResponse,
  AnalysisStatusResponse,
} from '../types';

/**
 * v1.2.0: Box 連携画面
 * - 接続状態の表示、Box OAuth 2.0 での接続／解除、接続確認
 * - バックアップ先フォルダの選択（Box上のフォルダを階層移動して選ぶ。既存ファイルは変更しない）
 * - テストCSV（架空の測定値）の保存と、再取得による内容検証
 * トークン類はサーバー側だけで扱い、この画面には一切渡らない。
 */

const STATE_BADGE: Record<BoxConnectionView['state'], { label: string; className: string }> = {
  connected: { label: '接続済み', className: 'border-ok/30 bg-ok/[0.07] text-ok' },
  disconnected: { label: '未接続', className: 'border-line bg-paper text-ink-mute' },
  expired: { label: '認証期限切れ', className: 'border-warn/40 bg-warn/[0.08] text-warn' },
  error: { label: '接続エラー', className: 'border-err/30 bg-err/[0.06] text-err' },
  insufficient: { label: '権限不足', className: 'border-warn/40 bg-warn/[0.08] text-warn' },
};

const CALLBACK_ERRORS: Record<string, string> = {
  config: 'Box連携の設定が完了していません。管理者に環境変数の設定を依頼してください。',
  state_missing: '認証の開始情報が見つかりませんでした。もう一度「Boxに接続」からやり直してください。',
  state_mismatch: '認証の検証に失敗しました（別のブラウザ、または古い画面からの認証です）。もう一度「Boxに接続」からやり直してください。',
  state_expired: '認証の有効時間（10分）が過ぎました。もう一度「Boxに接続」からやり直してください。',
  denied: 'Boxへのアクセス許可がキャンセルされました。接続するには、Boxの画面で「許可」を選んでください。',
  oauth_error: 'Boxの認証画面でエラーが返されました。もう一度「Boxに接続」からやり直してください。',
  code_missing: 'Boxから認証コードが返りませんでした。もう一度「Boxに接続」からやり直してください。',
  code_expired: '認証コードの有効時間が過ぎました。もう一度「Boxに接続」からやり直してください。',
  token_exchange_failed:
    'Boxの認証トークンを取得できませんでした。Box Developers の設定（Client ID・Client Secret・リダイレクトURI）を確認してください。',
  account_fetch_failed: 'Boxのアカウント情報を取得できませんでした。時間をおいて再試行してください。',
  store_failed: '接続情報を保存できませんでした。トークンの保存先（Upstash Redis）を確認してください。',
  unexpected: 'Boxの接続処理で予期しないエラーが発生しました。もう一度「Boxに接続」からやり直してください。',
};

const STEP_BADGE: Record<BoxTestStepView['status'], { label: string; className: string }> = {
  ok: { label: '成功', className: 'border-ok/30 bg-ok/[0.07] text-ok' },
  fail: { label: '失敗', className: 'border-err/30 bg-err/[0.06] text-err' },
  skip: { label: '未実行', className: 'border-line bg-paper text-ink-mute' },
};


type NoticeState = { tone: 'success' | 'error' | 'info'; text: string };
type Busy = null | 'connect' | 'check' | 'disconnect' | 'select' | 'test' | 'delete';

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 border-b border-line/70 pb-2">
      <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">{label}</dt>
      <dd className="mt-0.5 break-words text-[12.5px] font-semibold text-ink">{value}</dd>
    </div>
  );
}

export function BoxView({
  embedded = false,
  onStatus,
}: {
  embedded?: boolean;
  onStatus?: (status: BoxStatusResponse) => void;
} = {}) {
  const [status, setStatus] = useState<BoxStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [folderView, setFolderView] = useState<BoxFoldersResponse | null>(null);
  const [folderPath, setFolderPath] = useState<BoxFolderRef[]>([]);
  const [folderBusy, setFolderBusy] = useState(false);
  const [testResult, setTestResult] = useState<BoxTestUploadResponse | null>(null);
  /** v1.3.0: 選択時・閲覧時に確認できた書き込み権限（未確認は null） */
  const [folderCanUpload, setFolderCanUpload] = useState<boolean | null>(null);
  /** v1.3.0: 02 バックアップ先フォルダの「最終保存日時」表示用（日次バックアップ側） */
  const [backupBrief, setBackupBrief] = useState<{ lastBackupAt: number | null } | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const data = await api.boxStatus();
      setStatus(data);
      onStatus?.(data);
      setLoadError(null);
      try {
        const backup = await api.backupStatus();
        setBackupBrief({ lastBackupAt: backup.lastBackupAt });
      } catch {
        /* バックアップ側の状態は補助表示。取得できなくても Box 連携の表示は続ける */
      }
    } catch (error) {
      setLoadError(error instanceof ApiClientError ? error.message : 'Box連携の状態を取得できませんでした。');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Box の認証から戻ってきたときの結果（?box=connected / ?box=error&code=...）を読んで表示し、URLから取り除く
    try {
      const params = new URLSearchParams(window.location.search);
      const box = params.get('box');
      if (box === 'connected') {
        setNotice({ tone: 'success', text: 'Boxに接続しました。接続状態を確認しました。' });
      } else if (box === 'error') {
        const code = params.get('code') ?? '';
        setNotice({ tone: 'error', text: CALLBACK_ERRORS[code] ?? CALLBACK_ERRORS.unexpected });
      }
      if (box !== null) {
        params.delete('box');
        params.delete('code');
        const query = params.toString();
        window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
      }
    } catch {
      /* URL が読めない環境では何もしない */
    }
    void loadStatus();
  }, [loadStatus]);

  const handleError = (error: unknown): void => {
    if (error instanceof ApiClientError) {
      setActionError(error.hint ? `${error.message}（${error.hint}）` : error.message);
    } else {
      setActionError('通信に失敗しました。時間をおいて再試行してください。');
    }
  };

  const connection = status?.connection ?? null;
  const canAct = Boolean(status?.configured) && (connection?.state === 'connected' || connection?.state === 'insufficient') && busy === null;
  const test = testResult ?? connection?.lastTest ?? null;
  const badge = STATE_BADGE[connection?.state ?? 'disconnected'];

  const handleConnect = async (): Promise<void> => {
    setBusy('connect');
    setActionError(null);
    setNotice(null);
    try {
      const { authorizeUrl } = await api.boxConnect();
      window.location.assign(authorizeUrl);
    } catch (error) {
      handleError(error);
      setBusy(null);
    }
  };

  const handleCheck = async (): Promise<void> => {
    setBusy('check');
    setActionError(null);
    setNotice(null);
    try {
      const result = await api.boxCheck();
      setStatus((prev) => (prev ? { ...prev, connection: result.connection } : prev));
      setNotice({ tone: 'success', text: `Boxへの接続を確認しました（${formatEpochJst(result.connection.lastCheckedAt)}）。` });
    } catch (error) {
      handleError(error);
      await loadStatus();
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async (): Promise<void> => {
    setBusy('disconnect');
    setActionError(null);
    setNotice(null);
    try {
      const result = await api.boxDisconnect();
      setConfirmDisconnect(false);
      setBrowserOpen(false);
      setFolderView(null);
      setFolderPath([]);
      setTestResult(null);
      setConfirmDelete(false);
      await loadStatus();
      setNotice({
        tone: 'success',
        text: result.revoked
          ? 'Boxの接続を解除しました（Box側のアクセス許可も取り消しました）。'
          : 'Boxの接続を解除しました。Box側のアクセス許可の取り消しは完了しませんでした。Boxの設定画面で確認してください。',
      });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  };

  const startBrowse = async (): Promise<void> => {
    setBrowserOpen(true);
    setFolderBusy(true);
    setActionError(null);
    try {
      const res = await api.boxFolders('0');
      setFolderView(res);
      setFolderPath([{ id: res.folder.id, name: res.folder.name }]);
    } catch (error) {
      handleError(error);
      setBrowserOpen(false);
    } finally {
      setFolderBusy(false);
    }
  };

  const openFolder = async (folderId: string, mode: 'enter' | 'up' | 'reload'): Promise<void> => {
    setFolderBusy(true);
    setActionError(null);
    try {
      const res = await api.boxFolders(folderId);
      setFolderView(res);
      if (mode === 'enter') {
        setFolderPath((prev) => [...prev, { id: res.folder.id, name: res.folder.name }]);
      } else if (mode === 'up') {
        setFolderPath((prev) => {
          if (res.folder.id === '0' || prev.length <= 1) return [{ id: res.folder.id, name: res.folder.name }];
          const next = prev.slice(0, -1);
          next[next.length - 1] = { id: res.folder.id, name: res.folder.name };
          return next;
        });
      }
    } catch (error) {
      handleError(error);
    } finally {
      setFolderBusy(false);
    }
  };

  const handleSelectFolder = async (): Promise<void> => {
    // v1.6.1: 送信するのは「現在閲覧中（選択中）のフォルダID」のみ。以前設定されていたフォルダIDは使わない。
    const target = folderView?.folder ?? null;
    if (!target) return;
    setBusy('select');
    setActionError(null);
    setNotice(null);
    try {
      const res = await api.boxSelectFolder(target.id);
      if (!res.folder || res.folder.id !== target.id || res.persisted === false) {
        throw new ApiClientError(
          'upstream',
          `保存先の変更を確認できませんでした（送信したフォルダID: ${target.id}）。Boxの設定は変更していません。`,
        );
      }
      setFolderCanUpload(res.canUpload ?? null);
      // 保存した設定をサーバーから再取得し、変更後のフォルダIDと一致することを確認してから成功を表示する
      let latest: BoxStatusResponse | null = null;
      try {
        latest = await api.boxStatus();
      } catch {
        latest = null;
      }
      if (latest) {
        setStatus(latest);
        onStatus?.(latest);
      }
      const saved = latest?.connection.folder ?? null;
      if (!saved || saved.id !== target.id) {
        await loadStatus();
        setActionError(
          `保存した保存先を設定から再取得できませんでした（再取得した保存先: ${
            saved ? `${saved.name}（ID: ${saved.id}）` : '取得できません'
          }）。画面を再読み込みして、現在の保存先を確認してください。`,
        );
        return;
      }
      setBrowserOpen(false);
      setNotice({
        tone: 'success',
        text: `バックアップ先を「${saved.name}」（ID: ${saved.id}）に変更しました。設定を再取得し、変更後のフォルダIDと一致することを確認しました。`,
      });
    } catch (error) {
      handleError(error);
      await loadStatus();
    } finally {
      setBusy(null);
    }
  };

  const handleTestUpload = async (): Promise<void> => {
    setBusy('test');
    setActionError(null);
    setNotice(null);
    setConfirmDelete(false);
    try {
      const res = await api.boxTestUpload();
      setTestResult(res);
      await loadStatus();
      setNotice({ tone: res.ok ? 'success' : 'error', text: res.message });
    } catch (error) {
      handleError(error);
      await loadStatus();
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteTestFile = async (): Promise<void> => {
    const target = testResult ?? connection?.lastTest ?? null;
    if (!target?.fileId) return;
    setBusy('delete');
    setActionError(null);
    setNotice(null);
    try {
      await api.boxDeleteTestFile(target.fileId);
      setConfirmDelete(false);
      setTestResult(null);
      await loadStatus();
      setNotice({ tone: 'success', text: `テストファイル「${target.fileName}」をBoxから削除しました。` });
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div className="card px-5 py-6">
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-mute">Loading…</p>
      </div>
    );
  }

  if (loadError && !status) {
    return (
      <div className="space-y-4">
        <Notice tone="error" title="Box連携の状態を取得できませんでした">
          <p>{loadError}</p>
        </Notice>
        <button type="button" className="btn-secondary min-h-11 px-3 text-[12.5px]" onClick={() => void loadStatus()}>
          再読み込み
        </button>
      </div>
    );
  }

  const selectedFolder = connection?.folder ?? null;
  const currentFolder = folderView?.folder ?? null;
  const alreadySelected = Boolean(currentFolder && selectedFolder && currentFolder.id === selectedFolder.id);
  const testSavedAt = connection?.lastBackup?.at ?? null;
  const backupSavedAt = backupBrief?.lastBackupAt ?? null;

  return (
    <div className="space-y-4 pb-8 md:space-y-5">
      {!embedded && (
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-[20px] font-bold leading-tight tracking-tightest text-ink md:text-[22px]">BOX</h1>
          <p className="mt-1 max-w-[760px] text-[12px] leading-relaxed text-ink-mute">
            Box の接続状態、バックアップ先フォルダ、接続テスト（テストCSVの保存・検証）、バックアップ実行（手動・日次自動）、バックアップ履歴をこの画面にまとめています。日次バックアップは Supabase を使わず Box へ直接保存し、初期状態は無効です。
            トークンはサーバー側で暗号化して保存し、この画面には表示しません。
          </p>
        </div>
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">v1.6.1</span>
        </div>
      )}

      {notice && <Notice tone={notice.tone} title={notice.text} />}
      {actionError && (
        <Notice tone="error" title="操作を完了できませんでした">
          <p>{actionError}</p>
        </Notice>
      )}

      {status && !status.configured && (
        <Notice tone="warning" title="Box連携の設定が完了していません" meta={status.missing}>
          <p>
            次の環境変数が未設定、または形式に問題があります。Vercel の Environment Variables に登録して再デプロイすると有効になります（値はこの画面には表示されません）。
          </p>
          {status.problems.length > 0 && (
            <ul className="mt-2 space-y-1">
              {status.problems.map((problem) => (
                <li key={problem} className="flex gap-2">
                  <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-warn" />
                  <span className="text-[11.5px] leading-relaxed text-ink-soft">{problem}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2">
            Box Developers に登録するリダイレクトURI:{' '}
            <code className="break-all font-mono text-[11px]">{status.suggestedRedirectUri ?? 'https://<このサイトのホスト>/api/box/callback'}</code>
          </p>
          <p className="mt-1">設定が揃うまで「Boxに接続」は無効です。安全なトークン保存先が未設定の間は、自動バックアップも有効にしません。</p>
        </Notice>
      )}

      {/* 01 接続状態 */}
      <section className="card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">01</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">接続状態</h2>
          </div>
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${badge.className}`}>
            <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
            {badge.label}
          </span>
        </header>
        <div className="space-y-4 px-4 py-4 md:px-5">
          {connection?.lastError && (
            <Notice
              tone={connection.state === 'expired' || connection.state === 'insufficient' ? 'warning' : 'error'}
              title={connection.state === 'expired' ? '再認証が必要です' : connection.state === 'insufficient' ? 'Boxの権限が不足しています' : '接続でエラーが発生しています'}
            >
              <p>{connection.lastError.message}</p>
              {connection.state === 'expired' && (
                <p className="mt-1">対処: この下にある「Boxに接続」を押し、Boxの画面で「許可」を選んでください。</p>
              )}
              {connection.state === 'insufficient' && (
                <p className="mt-1">
                  対処: Box Developers のアプリ「Ondotori Box Auto Archive」のスコープ（ファイル・フォルダの読み取り／書き込み）と、保存先フォルダの権限を確認してください。
                </p>
              )}
            </Notice>
          )}

          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            <Row label="Box接続状態" value={badge.label} />
            <Row label="接続アカウント" value={connection?.account ? `${connection.account.name}（${connection.account.login}）` : '—'} />
            <Row label="最終認証日時" value={formatEpochJst(connection?.lastAuthAt)} />
            <Row label="最終接続確認日時" value={formatEpochJst(connection?.lastCheckedAt)} />
            <Row label="接続エラー" value={connection?.lastError ? connection.lastError.message : 'なし'} />
            <Row
              label="バックアップ先フォルダ"
              value={selectedFolder ? `${selectedFolder.name}（ID: ${selectedFolder.id}）` : '未選択'}
            />
            <Row label="最終バックアップ日時" value={formatEpochJst(connection?.lastBackup?.at)} />
            <Row
              label="最終バックアップ結果"
              value={connection?.lastBackup ? `${connection.lastBackup.ok ? '成功' : '失敗'} — ${connection.lastBackup.message}` : '—'}
            />
          </dl>
          <p className="text-[10.5px] leading-relaxed text-ink-mute">
            「最終バックアップ」は接続テストCSVの保存結果です。日次バックアップの状態・履歴は下の「04 バックアップ実行」「05 バックアップ履歴」に表示します。時刻は日本時間です。
          </p>

          <div className="grid gap-2 sm:flex sm:flex-wrap">
            <button
              type="button"
              className="btn-primary min-h-11 w-full px-3.5 text-[13px] sm:w-auto"
              disabled={!status?.configured || busy !== null}
              onClick={() => void handleConnect()}
            >
              {busy === 'connect' ? 'Boxへ移動しています…' : 'Boxに接続'}
            </button>
            <button
              type="button"
              className="btn-secondary min-h-11 w-full px-3 text-[12.5px] sm:w-auto"
              disabled={!canAct}
              onClick={() => void handleCheck()}
            >
              {busy === 'check' ? '確認中…' : '接続状態を確認'}
            </button>
            <button
              type="button"
              className="btn-secondary min-h-11 w-full px-3 text-[12.5px] sm:w-auto"
              disabled={!canAct || (browserOpen && folderBusy)}
              onClick={() => void startBrowse()}
            >
              バックアップ先を選択
            </button>
            <button
              type="button"
              className="btn-secondary min-h-11 w-full px-3 text-[12.5px] sm:w-auto"
              disabled={!canAct || !selectedFolder || browserOpen}
              onClick={() => void handleTestUpload()}
            >
              {busy === 'test' ? 'テスト保存中…' : 'テストCSVを保存'}
            </button>
            <button
              type="button"
              className="btn-ghost min-h-11 w-full px-3 text-[12.5px] text-err hover:bg-err/5 sm:w-auto"
              disabled={!canAct}
              onClick={() => {
                setConfirmDisconnect(true);
                setConfirmDelete(false);
              }}
            >
              接続を解除
            </button>
          </div>

          {!selectedFolder && canAct && (
            <p className="text-[11.5px] text-ink-mute">「テストCSVを保存」を使うには、先に「バックアップ先を選択」でフォルダを選んでください。</p>
          )}

          {confirmDisconnect && (
            <div className="rounded-md border border-err/30 bg-err/[0.04] p-3" role="alertdialog" aria-label="接続解除の確認">
              <p className="text-[12.5px] leading-relaxed text-ink">
                Boxの接続を解除します。このアプリに保存したトークンは削除され、Box側のアクセス許可も取り消します（取り消しに失敗した場合はその旨を表示します）。よろしいですか？
              </p>
              <div className="mt-3 grid gap-2 sm:flex sm:flex-wrap">
                <button
                  type="button"
                  className="btn-primary min-h-11 w-full px-3.5 text-[12.5px] sm:w-auto"
                  disabled={busy !== null}
                  onClick={() => void handleDisconnect()}
                >
                  {busy === 'disconnect' ? '解除中…' : '解除する'}
                </button>
                <button
                  type="button"
                  className="btn-secondary min-h-11 w-full px-3 text-[12.5px] sm:w-auto"
                  disabled={busy !== null}
                  onClick={() => setConfirmDisconnect(false)}
                >
                  やめる
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 02 バックアップ先フォルダ */}
      <section className="card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">02</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">バックアップ先フォルダ</h2>
          </div>
          <p className="text-[10.5px] text-ink-mute">
            現在: {selectedFolder ? `${selectedFolder.name}（ID: ${selectedFolder.id}）` : '未選択'}
          </p>
        </header>
        <div className="space-y-3 px-4 py-4 md:px-5">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            <Row label="現在の保存先フォルダ名" value={selectedFolder ? selectedFolder.name : '未選択'} />
            <Row label="BoxフォルダID" value={selectedFolder ? selectedFolder.id : '—'} />
            <Row
              label="書き込み権限"
              value={
                folderCanUpload === null
                  ? '未確認（フォルダを選ぶと確認します）'
                  : folderCanUpload
                    ? 'あり（保存できます）'
                    : 'なし（読み取りのみ）'
              }
            />
            <Row
              label="最終保存日時"
              value={
                testSavedAt || backupSavedAt
                  ? [
                      testSavedAt ? `テストCSV: ${formatEpochJst(testSavedAt)}` : null,
                      backupSavedAt ? `日次バックアップ: ${formatEpochJst(backupSavedAt)}` : null,
                    ]
                      .filter(Boolean)
                      .join(' ／ ')
                  : '—（まだ保存していません）'
              }
            />
          </dl>

          {!canAct && !browserOpen && (
            <p className="text-[12.5px] text-ink-soft">Boxに接続すると、Box上のフォルダを一覧から選べます。</p>
          )}

          {canAct && !browserOpen && (
            <p className="text-[12.5px] leading-relaxed text-ink-soft">
              「バックアップ先を選択」を押すと、接続アカウントが閲覧できるフォルダを一覧表示します。フォルダを階層移動して、保存先にしたいフォルダを明示的に選んでください。
              既存の業務用フォルダやファイルを変更することはありません。
            </p>
          )}

          {browserOpen && (
            <div className="space-y-3">
              <nav aria-label="フォルダの階層" className="flex flex-wrap items-center gap-1 text-[11px] text-ink-mute">
                {folderPath.length === 0 ? (
                  <span>読み込み中…</span>
                ) : (
                  folderPath.map((node, index) => (
                    <span key={`${node.id}-${index}`} className="inline-flex items-center gap-1">
                      {index > 0 && <span aria-hidden="true">/</span>}
                      <span className={index === folderPath.length - 1 ? 'font-semibold text-ink' : ''}>{node.name}</span>
                    </span>
                  ))
                )}
              </nav>

              <dl
                className="grid gap-x-6 gap-y-2 rounded-md border border-line bg-paper/40 px-3 py-2.5 text-[11.5px] sm:grid-cols-2"
                aria-label="保存先の選択状況"
              >
                <div className="min-w-0">
                  <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">現在設定されている保存先</dt>
                  <dd className="mt-0.5 break-words font-semibold text-ink">
                    {selectedFolder ? `${selectedFolder.name}（ID: ${selectedFolder.id}）` : '未設定'}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">現在選択しているフォルダ</dt>
                  <dd className="mt-0.5 break-words font-semibold text-accent">{currentFolder ? currentFolder.name : '—'}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">選択フォルダのID</dt>
                  <dd className="mt-0.5 break-words font-mono text-ink">{currentFolder?.id ?? '—'}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-mute">書き込み権限</dt>
                  <dd className="mt-0.5 break-words font-semibold text-ink">
                    {currentFolder?.canUpload === false
                      ? 'なし（読み取りのみ・保存先にできません）'
                      : currentFolder?.canUpload === true
                        ? 'あり（保存できます）'
                        : '未確認（Boxから権限情報が返りませんでした）'}
                  </dd>
                </div>
              </dl>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn-secondary min-h-11 px-3 text-[12px]"
                    disabled={folderBusy || !folderView || folderView.parentId === null}
                    onClick={() => {
                      const parentId = folderView?.parentId;
                      if (parentId !== null && parentId !== undefined) void openFolder(parentId, 'up');
                    }}
                  >
                    上の階層へ
                  </button>
                  <button
                    type="button"
                    className="btn-ghost min-h-11 px-3 text-[12px]"
                    disabled={folderBusy || !folderView}
                    onClick={() => {
                      const id = folderView?.folder.id;
                      if (id) void openFolder(id, 'reload');
                    }}
                  >
                    再読み込み
                  </button>
                </div>
                {currentFolder && (
                  <span
                    className={`inline-flex w-fit items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                      currentFolder.canUpload === false
                        ? 'border-warn/40 bg-warn/[0.08] text-warn'
                        : currentFolder.canUpload === true
                          ? 'border-ok/30 bg-ok/[0.07] text-ok'
                          : 'border-line bg-paper text-ink-mute'
                    }`}
                  >
                    書き込み: {currentFolder.canUpload === false ? '不可（読み取りのみ）' : currentFolder.canUpload === true ? '可' : '権限情報なし'}
                  </span>
                )}
              </div>

              {folderBusy && !folderView && <p className="text-[12px] text-ink-mute">フォルダを読み込んでいます…</p>}

              {folderView && (
                <>
                  <ul className="divide-y divide-line overflow-hidden rounded-md border border-line">
                    {folderView.folders.length === 0 && (
                      <li className="px-3 py-4 text-center text-[12px] text-ink-mute">このフォルダに子フォルダはありません。</li>
                    )}
                    {folderView.folders.map((child) => (
                      <li key={child.id}>
                        <button
                          type="button"
                          className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left transition hover:bg-paper/60 disabled:opacity-50"
                          disabled={folderBusy}
                          onClick={() => void openFolder(child.id, 'enter')}
                        >
                          <span className="min-w-0">
                            <span className="block break-words text-[13px] font-semibold text-ink">{child.name}</span>
                            <span className="block font-mono text-[10.5px] text-ink-mute">ID: {child.id}</span>
                          </span>
                          <span className="shrink-0 text-[11.5px] font-semibold text-accent">開く</span>
                        </button>
                      </li>
                    ))}
                  </ul>

                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <button
                      type="button"
                      className="btn-primary min-h-11 w-full px-3.5 text-[12.5px] sm:w-auto"
                      disabled={folderBusy || busy !== null || !currentFolder || currentFolder.canUpload === false || alreadySelected}
                      onClick={() => void handleSelectFolder()}
                    >
                      {busy === 'select'
                        ? '保存し、設定を再取得して確認しています…'
                        : alreadySelected
                          ? `このフォルダが現在の保存先です：${currentFolder?.name ?? ''}`
                          : `このフォルダを保存先に設定：${currentFolder?.name ?? ''}`}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost min-h-11 w-full px-3 text-[12.5px] sm:w-auto"
                      disabled={busy !== null}
                      onClick={() => setBrowserOpen(false)}
                    >
                      閉じる
                    </button>
                  </div>
                  {currentFolder?.canUpload === false && (
                    <p className="text-[11.5px] leading-relaxed text-warn">
                      このフォルダには書き込み権限がないため保存先に選べません。別のフォルダを選ぶか、Box側のフォルダ権限を確認してください。
                    </p>
                  )}
                  <p className="text-[10.5px] leading-relaxed text-ink-mute">
                    ここで選んだフォルダIDだけをこのアプリに保存します。選択の時点ではBox上のファイル・フォルダを変更しません。
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 03 テストCSVを保存 */}
      <section className="card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">03</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">テストCSVを保存（接続テスト）</h2>
          </div>
          {test && (
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                test.ok ? 'border-ok/30 bg-ok/[0.07] text-ok' : 'border-err/30 bg-err/[0.06] text-err'
              }`}
            >
              {test.ok ? 'テスト成功' : 'テスト失敗'}
            </span>
          )}
        </header>
        <div className="space-y-3 px-4 py-4 md:px-5">
          <p className="text-[12px] leading-relaxed text-ink-soft">
            実際の観測データは使わず、架空の測定値だけを含むテスト用CSV（<code className="font-mono text-[11px]">ondotori_box_connection_test.csv</code>）を保存先フォルダへアップロードし、再取得して内容が一致するか検証します。既存の同名ファイルは上書きしません。
          </p>

          {!test && <p className="text-[12.5px] text-ink-mute">まだテスト保存を実行していません。</p>}

          {test && (
            <>
              <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                <Row label="実行日時" value={formatEpochJst(test.at)} />
                <Row label="結果" value={test.message} />
                <Row label="ファイル名" value={test.fileName || '—'} />
                <Row label="ファイルID" value={test.fileId ?? '—（削除済み、または未取得）'} />
                <Row label="サイズ" value={test.bytes !== null ? `${test.bytes.toLocaleString('ja-JP')} バイト` : '—'} />
                <Row label="SHA-1" value={test.sha1 ?? '—'} />
              </dl>

              <ol className="space-y-2">
                {test.steps.map((step, index) => {
                  const stepBadge = STEP_BADGE[step.status];
                  return (
                    <li key={step.id} className="rounded-md border border-line bg-paper/40 px-3 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-ink">
                          <span className="mr-1.5 font-mono text-[10.5px] text-ink-mute">{index + 1}</span>
                          {step.label}
                        </span>
                        <span className={`inline-flex items-center rounded-full border px-2 py-[2px] text-[10.5px] font-semibold ${stepBadge.className}`}>
                          {stepBadge.label}
                        </span>
                      </div>
                      <p className="mt-1 break-words text-[11.5px] leading-relaxed text-ink-soft">{step.message}</p>
                    </li>
                  );
                })}
              </ol>

              {test.fileId && (
                <div className="space-y-2">
                  <button
                    type="button"
                    className="btn-secondary min-h-11 w-full px-3 text-[12.5px] text-err hover:bg-err/5 sm:w-auto"
                    disabled={!canAct || confirmDelete}
                    onClick={() => {
                      setConfirmDelete(true);
                      setConfirmDisconnect(false);
                    }}
                  >
                    テストファイルを削除
                  </button>
                  {confirmDelete && (
                    <div className="rounded-md border border-err/30 bg-err/[0.04] p-3" role="alertdialog" aria-label="テストファイル削除の確認">
                      <p className="break-words text-[12.5px] leading-relaxed text-ink">
                        Box上のテストファイル「{test.fileName}」（ID: {test.fileId}）を削除します。この操作は取り消せません。よろしいですか？
                      </p>
                      <div className="mt-3 grid gap-2 sm:flex sm:flex-wrap">
                        <button
                          type="button"
                          className="btn-primary min-h-11 w-full px-3.5 text-[12.5px] sm:w-auto"
                          disabled={busy !== null}
                          onClick={() => void handleDeleteTestFile()}
                        >
                          {busy === 'delete' ? '削除中…' : '削除する'}
                        </button>
                        <button
                          type="button"
                          className="btn-secondary min-h-11 w-full px-3 text-[12.5px] sm:w-auto"
                          disabled={busy !== null}
                          onClick={() => setConfirmDelete(false)}
                        >
                          やめる
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {!embedded && (
        <>
          {/* 04 自動バックアップ（v1.3.0） */}
          <AutoBackupSection boxConnected={connection?.state === 'connected'} folder={selectedFolder} />
          {/* 06 解析用Excel（v1.4.0） */}
          <AnalysisExcelSection boxConnected={connection?.state === 'connected'} folder={selectedFolder} />
        </>
      )}
    </div>
  );
}

/* ============================================================================
 * v1.3.0: 自動バックアップ（日次で T&D WebStorage → Box へ直接保存）
 * 初期状態は無効。有効化・保存先は Box連携（接続＋保存先フォルダ）が前提。
 * ========================================================================== */

const INTERVAL_OPTIONS = [24, 12, 6, 3, 1];
const OVERLAP_OPTIONS = [24, 48, 72, 168];
const RUN_STATUS_BADGE: Record<string, { label: string; className: string }> = {
  success: { label: '成功', className: 'border-ok/30 bg-ok/[0.07] text-ok' },
  partial: { label: '一部成功', className: 'border-warn/40 bg-warn/[0.08] text-warn' },
  failed: { label: '失敗', className: 'border-err/30 bg-err/[0.06] text-err' },
  skipped: { label: 'スキップ', className: 'border-line bg-paper text-ink-mute' },
};

interface TargetDraft {
  serial: string;
  name: string;
  groupName?: string;
  enabled: boolean;
  intervalHours: number | null;
}

function timeText(ms: number | null | undefined): string {
  return ms ? formatEpochJst(ms) : '—';
}

export function AutoBackupSection({ boxConnected, folder }: { boxConnected: boolean; folder: BoxFolderRef | null }) {
  const [data, setData] = useState<BackupStatusResponse | null>(null);
  const [registered, setRegistered] = useState<Array<{ serial: string; name: string; groupName?: string }>>([]);
  const [targets, setTargets] = useState<TargetDraft[]>([]);
  const [intervalHours, setIntervalHours] = useState(24);
  const [overlapHours, setOverlapHours] = useState(48);
  const [busy, setBusy] = useState<null | 'load' | 'save' | 'enable' | 'disable' | 'run' | 'retry' | 'verify'>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<BackupRunResponse | null>(null);
  const [verifyResult, setVerifyResult] = useState<BackupVerifyResponse | null>(null);

  const messageOf = (caught: unknown, fallback: string): string =>
    caught instanceof ApiClientError ? `${caught.message}${caught.hint ? `（${caught.hint}）` : ''}` : fallback;

  const applyStatus = useCallback((status: BackupStatusResponse, extra: Array<{ serial: string; name: string; groupName?: string }>) => {
    setData(status);
    setIntervalHours(status.settings.intervalHours);
    setOverlapHours(status.settings.overlapHours);
    const base: TargetDraft[] = status.settings.devices.map((d) => ({ ...d }));
    for (const item of extra) {
      if (!base.some((b) => b.serial === item.serial)) {
        base.push({ serial: item.serial, name: item.name || item.serial, groupName: item.groupName ?? '', enabled: false, intervalHours: null });
      }
    }
    setTargets(base);
  }, []);

  const load = useCallback(async () => {
    setBusy('load');
    setError(null);
    try {
      const status = await api.backupStatus();
      let list: Array<{ serial: string; name: string; groupName?: string }> = [];
      try {
        const regs = await api.registeredDevices();
        list = regs.devices.map((d) => ({
          serial: d.serial,
          name: d.name || d.serial,
          groupName: (d as { groupName?: string }).groupName ?? '',
        }));
        setRegistered(list);
      } catch {
        /* WebStorage 未設定・レート制限時は、保存済みの対象機器だけを表示する */
      }
      applyStatus(status, list);
    } catch (caught) {
      setError(messageOf(caught, '自動バックアップの状態を取得できませんでした。'));
    } finally {
      setBusy(null);
    }
  }, [applyStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  const payload = () => ({
    intervalHours,
    overlapHours,
    devices: targets.map((t) => ({
      serial: t.serial,
      name: t.name,
      groupName: t.groupName ?? '',
      enabled: t.enabled,
      intervalHours: t.intervalHours,
    })),
  });

  const saveSettings = async (mode: 'save' | 'enable' | 'disable') => {
    setBusy(mode);
    setError(null);
    setNotice(null);
    try {
      const body = mode === 'enable' ? { ...payload(), enabled: true } : mode === 'disable' ? { ...payload(), enabled: false } : payload();
      await api.backupSaveSettings(body);
      setNotice({
        tone: 'success',
        text: mode === 'enable' ? '自動バックアップを有効にしました。' : mode === 'disable' ? '自動バックアップを無効にしました。' : '設定を保存しました。',
      });
      const status = await api.backupStatus();
      applyStatus(status, registered);
    } catch (caught) {
      setError(messageOf(caught, '設定を保存できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const runNow = async (kind: 'run' | 'retry') => {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      const result = kind === 'run' ? await api.backupRun() : await api.backupRetry();
      setRunResult(result);
      setNotice({
        tone: result.status === 'success' ? 'success' : result.status === 'failed' ? 'error' : 'info',
        text: result.needsResume && result.chained ? `${result.message}（続きは自動で再開します）` : result.message,
      });
      const status = await api.backupStatus();
      applyStatus(status, registered);
    } catch (caught) {
      setError(messageOf(caught, 'バックアップを実行できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const verifyNow = async () => {
    setBusy('verify');
    setError(null);
    setNotice(null);
    try {
      const result = await api.backupVerify();
      setVerifyResult(result);
      setNotice({
        tone: result.checked === 0 ? 'info' : result.failed === 0 ? 'success' : 'error',
        text:
          result.checked === 0
            ? result.message ?? '確認できる保存済みファイルがまだありません。'
            : `${result.checked}件を確認しました（一致 ${result.passed}件 / 不一致 ${result.failed}件）。`,
      });
    } catch (caught) {
      setError(messageOf(caught, '保存状態を確認できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const toggleTarget = (serial: string, enabled: boolean): void =>
    setTargets((prev) => prev.map((t) => (t.serial === serial ? { ...t, enabled } : t)));
  const changeTargetInterval = (serial: string, value: string): void =>
    setTargets((prev) => prev.map((t) => (t.serial === serial ? { ...t, intervalHours: value === '' ? null : Number(value) } : t)));

  const enabled = data?.settings.enabled ?? false;
  const deviceStates = data?.devices ?? [];
  const cron = data?.cron;

  return (
    <>
    <section className="card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[10px] font-bold text-accent">04</span>
          <h2 className="text-[13px] font-bold tracking-tight text-ink">バックアップ実行（手動・日次自動）</h2>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
            enabled ? 'border-ok/30 bg-ok/[0.07] text-ok' : 'border-line bg-paper text-ink-mute'
          }`}
        >
          {enabled ? '有効' : '無効（初期状態）'}
        </span>
      </header>

      <div className="space-y-4 px-4 py-4 md:px-5">
        {error && (
          <Notice tone="error" title="自動バックアップの操作を完了できませんでした">
            <p>{error}</p>
          </Notice>
        )}
        {notice && <Notice tone={notice.tone} title={notice.text} />}

        {!data && busy === 'load' && <p className="text-[12px] text-ink-mute">読み込み中…</p>}

        {data && !data.configured && (
          <Notice tone="warning" title="自動バックアップの設定が完了していません" meta={data.missing}>
            <p>
              Box連携の環境変数（BOX_* / BOX_TOKEN_ENCRYPTION_KEY / Upstash Redis）が揃うと利用できます。値はこの画面には表示されません。
            </p>
            {data.problems.length > 0 && (
              <ul className="mt-2 space-y-1">
                {data.problems.map((problem) => (
                  <li key={problem} className="text-[11.5px] leading-relaxed text-ink-soft">
                    {problem}
                  </li>
                ))}
              </ul>
            )}
          </Notice>
        )}

        {data?.corrupt && (
          <Notice tone="warning" title="保存済みの設定・状態を読み取れませんでした">
            <p>暗号化キー（BOX_TOKEN_ENCRYPTION_KEY）の変更などが原因です。設定を保存し直すと復旧します（Box側のファイルは削除しません）。</p>
          </Notice>
        )}

        {data && (
          <>
            <dl className="grid gap-x-5 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
              <Row label="自動バックアップ" value={enabled ? '有効' : '無効'} />
              <Row
                label="保存先Boxフォルダ"
                value={folder ? `${folder.name}（ID: ${folder.id}）` : '未選択（上の「バックアップ先フォルダ」で選択してください）'}
              />
              <Row label="対象機器" value={`${targets.filter((t) => t.enabled).length} 台`} />
              <Row label="最終取得日時" value={timeText(data.lastFetchAt)} />
              <Row label="最終バックアップ日時" value={timeText(data.lastBackupAt)} />
              <Row
                label="次回実行予定"
                value={
                  !enabled
                    ? '無効のため実行しません'
                    : data.nextRunAt
                      ? timeText(data.nextRunAt)
                      : `次の Cron（${cron?.scheduleLabel ?? '毎日 06:00 JST 頃'}）`
                }
              />
              <Row label="保存済み件数" value={`${data.totals.savedRows.toLocaleString('ja-JP')} 件`} />
              <Row label="訂正件数（変更履歴）" value={`${data.totals.correctedRows.toLocaleString('ja-JP')} 件`} />
              <Row label="欠測件数（測定値が空の行）" value={`${data.totals.missingRows.toLocaleString('ja-JP')} 件`} />
            </dl>

            <div className="rounded-md border border-line bg-paper/40 px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[12.5px] font-bold text-ink">エラー内容</h3>
                {data.lastRunStatus && (
                  <span className={`rounded-full border px-2 py-[2px] text-[10.5px] font-semibold ${(RUN_STATUS_BADGE[data.lastRunStatus] ?? RUN_STATUS_BADGE.skipped).className}`}>
                    最終実行: {(RUN_STATUS_BADGE[data.lastRunStatus] ?? RUN_STATUS_BADGE.skipped).label}
                    {data.lastRunAt ? `（${formatEpochJst(data.lastRunAt)}）` : ''}
                  </span>
                )}
              </div>
              {data.lastRunMessage && <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{data.lastRunMessage}</p>}
              {data.lastError ? (
                <p className="mt-1 text-[11.5px] font-semibold text-err">
                  {data.lastError.message}（{formatEpochJst(data.lastError.at)}）
                </p>
              ) : (
                <p className="mt-1 text-[11.5px] text-ink-mute">記録されているエラーはありません。</p>
              )}
              {deviceStates.some((d) => d.failures.length > 0) && (
                <ul className="mt-2 space-y-1.5">
                  {deviceStates.flatMap((d) =>
                    d.failures.map((f) => (
                      <li key={`${d.serial}-${f.from}`} className="text-[11.5px] leading-relaxed text-ink-soft">
                        <span className="font-mono text-[11px]">{d.serial}</span>（{d.name}）／失敗期間 {formatEpochJst(f.from * 1000)} 〜 {formatEpochJst(f.to * 1000)}／{f.message}（試行 {f.attempts} 回）
                      </li>
                    )),
                  )}
                </ul>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-h-11 px-3.5 text-[12.5px]" disabled={busy !== null} onClick={() => void runNow('run')}>
                {busy === 'run' ? '実行中…' : '手動バックアップ実行'}
              </button>
              <button type="button" className="btn-secondary min-h-11 px-3.5 text-[12.5px]" disabled={busy !== null} onClick={() => void verifyNow()}>
                {busy === 'verify' ? '確認中…' : '保存状態確認'}
              </button>
              <button type="button" className="btn-secondary min-h-11 px-3.5 text-[12.5px]" disabled={busy !== null} onClick={() => void runNow('retry')}>
                {busy === 'retry' ? '再実行中…' : '失敗分の再実行'}
              </button>
              <button type="button" className="btn-ghost min-h-11 px-3.5 text-[12.5px]" disabled={busy !== null} onClick={() => void load()}>
                状態を再読込
              </button>
            </div>

            {/* 設定 */}
            <div className="rounded-md border border-line px-3 py-3">
              <h3 className="text-[12.5px] font-bold text-ink">取得設定と対象機器</h3>
              <div className="mt-2 flex flex-wrap gap-4">
                <label className="text-[11.5px] text-ink-soft">
                  取得間隔（全体）:{' '}
                  <select className="rounded border border-line bg-white px-2 py-1 text-[12px] text-ink" value={intervalHours} onChange={(event) => setIntervalHours(Number(event.target.value))}>
                    {INTERVAL_OPTIONS.map((h) => (
                      <option key={h} value={h}>
                        {h === 24 ? '1日1回（24時間・初期値）' : `${h}時間ごと`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[11.5px] text-ink-soft">
                  重複取得期間（欠測補完）:{' '}
                  <select className="rounded border border-line bg-white px-2 py-1 text-[12px] text-ink" value={overlapHours} onChange={(event) => setOverlapHours(Number(event.target.value))}>
                    {OVERLAP_OPTIONS.map((h) => (
                      <option key={h} value={h}>
                        {h}時間（{h / 24}日）
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {targets.length === 0 ? (
                <p className="mt-3 text-[11.5px] text-ink-mute">
                  WebStorage に登録されている機器が見つかりませんでした（T&D API の認証情報と接続を確認してください）。
                </p>
              ) : (
                <ul className="mt-3 space-y-1.5">
                  {targets.map((t) => {
                    const state = deviceStates.find((d) => d.serial === t.serial);
                    return (
                      <li key={t.serial} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-line/70 px-2.5 py-1.5 text-[12px]">
                        <label className="inline-flex items-center gap-2">
                          <input type="checkbox" checked={t.enabled} onChange={(event) => toggleTarget(t.serial, event.target.checked)} />
                          <span className="font-mono text-[11.5px]">{t.serial}</span>
                          <span className="text-ink-soft">{t.name}</span>
                        </label>
                        <label className="text-[11px] text-ink-mute">
                          間隔:{' '}
                          <select
                            className="rounded border border-line bg-white px-1.5 py-0.5 text-[11px] text-ink"
                            value={t.intervalHours === null ? '' : String(t.intervalHours)}
                            onChange={(event) => changeTargetInterval(t.serial, event.target.value)}
                          >
                            <option value="">全体（{intervalHours}時間）</option>
                            {INTERVAL_OPTIONS.map((h) => (
                              <option key={h} value={h}>
                                {h}時間ごと
                              </option>
                            ))}
                          </select>
                        </label>
                        <span className="text-[11px] text-ink-mute">
                          最終取得 {timeText(state?.lastFetchAt)}／最終バックアップ {timeText(state?.lastBackupAt)}／保存 {state?.savedRows ?? 0}件／欠測 {state?.missingRows ?? 0}件
                          {state?.lastError ? `／エラー: ${state.lastError.message}` : ''}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}

              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn-secondary min-h-10 px-3 text-[12px]" disabled={busy !== null} onClick={() => void saveSettings('save')}>
                  {busy === 'save' ? '保存中…' : '設定を保存'}
                </button>
                {!enabled ? (
                  <button
                    type="button"
                    className="btn-primary min-h-10 px-3 text-[12px]"
                    disabled={busy !== null || !boxConnected || !folder}
                    title={!boxConnected ? '先にBoxへ接続してください' : !folder ? '先にバックアップ先フォルダを選択してください' : undefined}
                    onClick={() => void saveSettings('enable')}
                  >
                    {busy === 'enable' ? '有効化中…' : '自動バックアップを有効にする'}
                  </button>
                ) : (
                  <button type="button" className="btn-ghost min-h-10 px-3 text-[12px]" disabled={busy !== null} onClick={() => void saveSettings('disable')}>
                    {busy === 'disable' ? '無効化中…' : '自動バックアップを無効にする'}
                  </button>
                )}
              </div>
              {(!boxConnected || !folder) && (
                <p className="mt-2 text-[11px] text-warn">有効化には Box 接続と保存先フォルダの選択が必要です。手動バックアップ実行も同じ条件が必要です。</p>
              )}
            </div>

            {/* 実行結果 */}
            {runResult && (
              <div className="rounded-md border border-line px-3 py-2.5">
                <h3 className="text-[12.5px] font-bold text-ink">実行結果（{runResult.status}）</h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{runResult.message}</p>
                {runResult.devices.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {runResult.devices.map((d) => (
                      <li key={d.serial} className="text-[11.5px] leading-relaxed text-ink-soft">
                        <span className="font-mono text-[11px]">{d.serial}</span> {d.name}／{d.status}／{d.daysProcessed}日・新規{d.rowsAdded}件・訂正{d.rowsCorrected}件／{d.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* 保存状態確認の結果 */}
            {verifyResult && verifyResult.results.length > 0 && (
              <div className="rounded-md border border-line px-3 py-2.5">
                <h3 className="text-[12.5px] font-bold text-ink">保存状態確認（{verifyResult.passed}件一致 / {verifyResult.failed}件不一致）</h3>
                <ul className="mt-2 space-y-1">
                  {verifyResult.results.map((item) => (
                    <li key={`${item.serial}-${item.date}`} className="text-[11.5px] leading-relaxed text-ink-soft">
                      <span className="font-mono text-[11px]">{item.serial}</span> {item.date}／{item.fileName || '（ファイルなし）'}／
                      <span className={item.ok ? 'text-ok' : 'text-err'}>{item.ok ? '一致' : '不一致'}</span>／{item.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-[10.5px] leading-relaxed text-ink-mute">
              {cron?.hobbyNote} スケジュール: <code className="font-mono">{cron?.schedule}</code>（{cron?.scheduleLabel}）。
              {cron && !cron.secretConfigured && ' CRON_SECRET が未設定のため Cron からの実行は 503 になります。'}
              v1.6.0 から、日次CSVは作らず、取得した観測データをその月の月次CSV <code className="font-mono">グループ名_機器名_yyyymm.csv</code>（同名機器は <code className="font-mono">_シリアル番号</code> 付き）へ統合し、新しいバージョンとして保存します。
              保存後に再取得して件数・観測期間・チェックサムを照合し、失敗した場合は旧版へ戻します。値の訂正があった場合は <code className="font-mono">グループ名_機器名_yyyymm_history.csv</code> に変更履歴を追記します。
            </p>
          </>
        )}
      </div>
    </section>
    <BackupHistorySection runs={data?.runs ?? []} />
    </>
  );
}

/* ============================================================================
 * v1.3.0: 05 バックアップ履歴
 * 実行日時・対象機器・対象期間・保存ファイル名・件数・BoxファイルID・保存結果・検証結果・エラー内容。
 * 状態は 成功 / 一部成功 / 失敗 / 検証失敗 / 未実行 を区別する（アップロード応答だけでは成功にしない）。
 * ========================================================================== */

const HISTORY_STATUS_BADGE: Record<string, { label: string; className: string }> = {
  success: { label: '成功', className: 'border-ok/30 bg-ok/[0.07] text-ok' },
  ok: { label: '成功', className: 'border-ok/30 bg-ok/[0.07] text-ok' },
  partial: { label: '一部成功', className: 'border-warn/40 bg-warn/[0.08] text-warn' },
  failed: { label: '失敗', className: 'border-err/30 bg-err/[0.06] text-err' },
  verify_failed: { label: '検証失敗', className: 'border-err/30 bg-err/[0.06] text-err' },
  skipped: { label: '未実行', className: 'border-line bg-paper text-ink-mute' },
};

function historyTriggerLabel(trigger: BackupRunHistoryView['trigger']): string {
  return trigger === 'cron' ? 'Cron（日次自動）' : trigger === 'manual' ? '手動バックアップ' : '失敗分の再実行';
}

function BackupHistorySection({ runs }: { runs: BackupRunHistoryView[] }) {
  return (
    <section className="card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[10px] font-bold text-accent">05</span>
          <h2 className="text-[13px] font-bold tracking-tight text-ink">バックアップ履歴</h2>
        </div>
        <p className="text-[10.5px] text-ink-mute">新しい順・最大20件（実行 {runs.length} 件）</p>
      </header>
      <div className="space-y-3 px-4 py-4 md:px-5">
        <p className="text-[11.5px] leading-relaxed text-ink-mute">
          結果は「成功」「一部成功」「失敗」「検証失敗」「未実行」で区別します。アップロード後に再取得して件数・観測期間・チェックサムを照合できた日だけを成功とします。時刻は日本時間です。
        </p>
        {runs.length === 0 && (
          <p className="text-[12px] text-ink-mute">
            バックアップ履歴はまだありません（自動バックアップを有効にして Cron を待つか、「手動バックアップ実行」を押してください）。
          </p>
        )}
        {runs.map((run) => {
          const runBadge = HISTORY_STATUS_BADGE[run.status] ?? HISTORY_STATUS_BADGE.skipped;
          return (
            <article key={`${run.at}-${run.trigger}`} className="rounded-md border border-line">
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 bg-paper/50 px-3 py-2">
                <p className="text-[12px] font-semibold text-ink">
                  {formatEpochJst(run.at)}
                  <span className="ml-2 font-normal text-ink-mute">{historyTriggerLabel(run.trigger)}</span>
                </p>
                <span className={`inline-flex items-center rounded-full border px-2.5 py-[2px] text-[10.5px] font-semibold ${runBadge.className}`}>
                  {runBadge.label}
                </span>
              </header>
              <div className="space-y-2 px-3 py-2.5">
                <p className="break-words text-[11.5px] leading-relaxed text-ink-soft">{run.message}</p>
                {run.devices.length === 0 && <p className="text-[11px] text-ink-mute">対象機器なし（バックアップは実行されませんでした）。</p>}
                {run.devices.map((d) => {
                  const verifyFailed = d.files.some((f) => !f.verified);
                  const devKey = verifyFailed ? 'verify_failed' : d.status;
                  const devBadge = HISTORY_STATUS_BADGE[devKey] ?? HISTORY_STATUS_BADGE.skipped;
                  return (
                    <div key={d.serial} className="rounded border border-line/70 px-2.5 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[12px] font-semibold text-ink">
                          {d.name} <span className="font-mono text-[10.5px] font-normal text-ink-mute">{d.serial}</span>
                        </p>
                        <span className={`inline-flex items-center rounded-full border px-2 py-[1px] text-[10.5px] font-semibold ${devBadge.className}`}>
                          {devBadge.label}
                        </span>
                      </div>
                      <p className="mt-1 break-words text-[11px] leading-relaxed text-ink-soft">
                        対象期間 {d.daysProcessed} 日分（新規 {d.rowsAdded} 件・訂正 {d.rowsCorrected} 件）／ {d.message}
                      </p>
                      {d.files.length > 0 && (
                        <div className="mt-1.5 overflow-x-auto">
                          <table className="min-w-full text-left text-[11px]">
                            <thead>
                              <tr className="border-b border-line text-[10px] text-ink-mute">
                                <th className="py-1 pr-3 font-semibold">対象期間（日）</th>
                                <th className="py-1 pr-3 font-semibold">保存ファイル名</th>
                                <th className="py-1 pr-3 font-semibold">観測データ件数</th>
                                <th className="py-1 pr-3 font-semibold">BoxファイルID</th>
                                <th className="py-1 pr-3 font-semibold">検証結果</th>
                                <th className="py-1 pr-3 font-semibold">エラー内容</th>
                              </tr>
                            </thead>
                            <tbody>
                              {d.files.map((f) => (
                                <tr key={`${f.serial}-${f.date}`} className="border-b border-line/50 align-top">
                                  <td className="num whitespace-nowrap py-1 pr-3 text-ink">{f.date}</td>
                                  <td className="break-all py-1 pr-3 font-mono text-[10.5px] text-ink">{f.fileName}</td>
                                  <td className="num whitespace-nowrap py-1 pr-3 text-ink">{f.rows.toLocaleString('ja-JP')} 件</td>
                                  <td className="break-all py-1 pr-3 font-mono text-[10px] text-ink-soft">{f.fileId || '—'}</td>
                                  <td className={`whitespace-nowrap py-1 pr-3 font-semibold ${f.verified ? 'text-ok' : 'text-err'}`}>
                                    {f.verified ? '一致（成功）' : '不一致（検証失敗）'}
                                  </td>
                                  <td className="break-words py-1 pr-3 text-[10.5px] text-err">{f.verifyError ?? '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {d.files.length === 0 && d.status === 'failed' && (
                        <p className="mt-1 break-words text-[11px] text-err">エラー: {d.message}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}


/* ============================================================================
 * v1.4.0: 06 解析用Excel（月次CSVの生成 → 解析用Excelの生成・ダウンロード・Boxへ保存）
 * 原本の日次CSVは削除・上書きしない。既存Excelの更新はテスト保存で検証が完了するまで無効。
 * ========================================================================== */

const ANALYSIS_RESULT_BADGE: Record<string, { label: string; className: string }> = {
  ok: { label: '成功', className: 'border-ok/30 bg-ok/[0.07] text-ok' },
  success: { label: '成功', className: 'border-ok/30 bg-ok/[0.07] text-ok' },
  unchanged: { label: '変更なし', className: 'border-line bg-paper text-ink-mute' },
  partial: { label: '一部成功', className: 'border-warn/40 bg-warn/[0.08] text-warn' },
  skipped: { label: '対象なし', className: 'border-line bg-paper text-ink-mute' },
  failed: { label: '失敗', className: 'border-err/30 bg-err/[0.06] text-err' },
  verify_failed: { label: '検証失敗', className: 'border-err/30 bg-err/[0.06] text-err' },
};

const ANALYSIS_HISTORY_BADGE: Record<string, { label: string; className: string }> = {
  success: { label: '成功', className: 'border-ok/30 bg-ok/[0.07] text-ok' },
  partial: { label: '一部成功', className: 'border-warn/40 bg-warn/[0.08] text-warn' },
  failed: { label: '失敗', className: 'border-err/30 bg-err/[0.06] text-err' },
};

function analysisKindLabel(kind: string): string {
  if (kind === 'monthly') return '月次CSV生成';
  if (kind === 'excel_generate') return '解析用Excel生成';
  if (kind === 'excel_update') return '既存Excel更新';
  return '解析用Excel保存';
}

const ANALYSIS_BTN_PRIMARY =
  'rounded-md bg-accent px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-40';
const ANALYSIS_BTN_SECONDARY =
  'rounded-md border border-line bg-white px-3 py-1.5 text-[12px] font-semibold text-ink hover:border-accent/50 disabled:cursor-not-allowed disabled:opacity-40';

export function AnalysisExcelSection({ boxConnected, folder }: { boxConnected: boolean; folder: BoxFolderRef | null }) {
  const nowYear = new Date().getFullYear();
  const [data, setData] = useState<AnalysisStatusResponse | null>(null);
  const [serial, setSerial] = useState('');
  const [year, setYear] = useState(nowYear);
  const [busy, setBusy] = useState<null | 'load' | 'monthly' | 'generate' | 'save' | 'update' | 'policy' | 'folder'>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [monthlyResult, setMonthlyResult] = useState<AnalysisMonthlyResponse | null>(null);
  const [generated, setGenerated] = useState<AnalysisExcelGenerateResponse | null>(null);
  const [saveResult, setSaveResult] = useState<AnalysisExcelSaveResponse | null>(null);
  const [folderInput, setFolderInput] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  const messageOf = (caught: unknown, fallback: string): string =>
    caught instanceof ApiClientError ? `${caught.message}${caught.hint ? `（${caught.hint}）` : ''}` : fallback;

  const load = useCallback(async (nextSerial: string, nextYear: number) => {
    const res = await api.analysisStatus({ serial: nextSerial || null, year: nextYear });
    setData(res);
    setSerial(res.serial ?? nextSerial);
    setYear(res.year ?? nextYear);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setBusy('load');
      try {
        const res = await api.analysisStatus({ serial: null, year: nowYear });
        if (cancelled) return;
        setData(res);
        setSerial(res.serial ?? '');
        setYear(res.year ?? nowYear);
      } catch (caught) {
        if (!cancelled) setError(messageOf(caught, '解析用Excelの状態を取得できませんでした。'));
      } finally {
        if (!cancelled) setBusy(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [nowYear]);

  const changeSerial = async (value: string) => {
    setSerial(value);
    setGenerated(null);
    setSaveResult(null);
    setMonthlyResult(null);
    setError(null);
    setNotice(null);
    setBusy('load');
    try {
      await load(value, year);
    } catch (caught) {
      setError(messageOf(caught, '状態を取得できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const changeYear = async (value: number) => {
    setYear(value);
    setGenerated(null);
    setSaveResult(null);
    setMonthlyResult(null);
    setError(null);
    setNotice(null);
    setBusy('load');
    try {
      await load(serial, value);
    } catch (caught) {
      setError(messageOf(caught, '状態を取得できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const refresh = async () => {
    setBusy('load');
    setError(null);
    try {
      await load(serial, year);
    } catch (caught) {
      setError(messageOf(caught, '状態を取得できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const runMonthly = async () => {
    if (!serial) return;
    setBusy('monthly');
    setError(null);
    setNotice(null);
    try {
      const res = await api.analysisMonthly({ serial, year });
      setMonthlyResult(res);
      setGenerated(null);
      setSaveResult(null);
      setNotice({ tone: res.failed === 0 ? (res.generated + res.unchanged > 0 ? 'success' : 'info') : res.generated + res.unchanged > 0 ? 'info' : 'error', text: res.message });
      await load(serial, year);
    } catch (caught) {
      setError(messageOf(caught, '月次CSVを生成できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const runGenerate = async () => {
    if (!serial) return;
    setBusy('generate');
    setError(null);
    setNotice(null);
    setSaveResult(null);
    try {
      const res = await api.analysisExcelGenerate({ serial, year });
      setGenerated(res);
      setNotice({ tone: 'success', text: res.message });
      await load(serial, year);
    } catch (caught) {
      setGenerated(null);
      setError(messageOf(caught, '解析用Excelを生成できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const runSave = async (update: boolean) => {
    if (!serial) return;
    setBusy(update ? 'update' : 'save');
    setError(null);
    setNotice(null);
    setSaveResult(null);
    try {
      const res = await api.analysisExcelSave({ serial, year, update });
      setSaveResult(res);
      setNotice({ tone: res.verified ? 'success' : 'error', text: res.message });
      await load(serial, year);
    } catch (caught) {
      setError(messageOf(caught, '解析用ExcelをBoxへ保存できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const runPolicy = async (enabled: boolean) => {
    setBusy('policy');
    setError(null);
    setNotice(null);
    try {
      const res = await api.analysisUpdatePolicy(enabled);
      setNotice({ tone: 'success', text: res.message });
      await load(serial, year);
    } catch (caught) {
      setError(messageOf(caught, '既存Excelの更新設定を変更できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const runFolder = async (folderId: string) => {
    setBusy('folder');
    setError(null);
    setNotice(null);
    try {
      const res = await api.analysisExcelFolder(folderId);
      setNotice({ tone: 'success', text: res.message });
      setFolderInput('');
      await load(serial, year);
    } catch (caught) {
      setError(messageOf(caught, '保存先フォルダを変更できませんでした。'));
    } finally {
      setBusy(null);
    }
  };

  const months = data?.monthly ?? [];
  const excel = data?.excel ?? null;
  const history = data?.history ?? [];
  const updateEnabled = data?.excelUpdateEnabled ?? false;
  const canEnableUpdate = data?.canEnableUpdate ?? false;
  const selected = data?.devices.find((d) => d.serial === serial) ?? null;
  const busyAny = busy !== null;
  const needsBox = !boxConnected || !folder;
  const ready = Boolean(data?.configured) && !needsBox && Boolean(serial);
  const excelState = excel
    ? excel.verified
      ? { label: 'Boxへ保存済み・検証一致', className: 'border-ok/30 bg-ok/[0.07] text-ok' }
      : { label: 'Boxへ保存済み・検証失敗', className: 'border-err/30 bg-err/[0.06] text-err' }
    : generated
      ? { label: '生成済み（未保存）', className: 'border-warn/40 bg-warn/[0.08] text-warn' }
      : months.length > 0
        ? { label: '未生成', className: 'border-line bg-paper text-ink-mute' }
        : { label: '月次CSVなし', className: 'border-line bg-paper text-ink-mute' };
  const downloadHref = `/api/analysis/excel/download?serial=${encodeURIComponent(serial)}&year=${year}`;
  const downloadReady = Boolean(serial) && months.length > 0;
  const excelError = excel && !excel.verified ? excel.parts.find((p) => !p.verified)?.verifyError ?? '検証に失敗しました' : null;

  return (
    <section className="card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[10px] font-bold text-accent">06</span>
          <h2 className="text-[13px] font-bold tracking-tight text-ink">解析用Excel</h2>
        </div>
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${excelState.className}`}>
          {excelState.label}
        </span>
      </header>

      <div className="space-y-4 px-4 py-4 md:px-5">
        <p className="text-[11.5px] leading-relaxed text-ink-mute">
          月次CSV（原本）を読み込んで解析用Excelを生成します。月次CSVは毎日の取得データが統合される原本で、解析用Excelを作っても変更しません。Excelは1機器・1年につき1ファイルです。
          解析用Excelは先頭が「解析用」シート（日別の最高・最低・平均）、続いて年月別シート（yyyymm・A列に観測日時、B列以降に測定項目ごとの列）です。
        </p>

        {error && (
          <Notice tone="error" title="解析用Excelの操作を完了できませんでした">
            <p>{error}</p>
          </Notice>
        )}
        {notice && <Notice tone={notice.tone} title={notice.text} />}

        {data && !data.configured && (
          <Notice tone="warning" title="解析用Excelの設定が完了していません" meta={data.missing}>
            <p>Box連携（Boxに接続・保存先フォルダ）と暗号化キー（BOX_TOKEN_ENCRYPTION_KEY）の設定が必要です。</p>
          </Notice>
        )}
        {data?.configured && needsBox && (
          <Notice tone="warning" title="Boxに接続し、バックアップ先フォルダを選ぶと利用できます">
            <p>接続状態と保存先フォルダは、このページの 01・02 で設定できます。</p>
          </Notice>
        )}
        {busy === 'load' && !data && <p className="text-[12px] text-ink-mute">読み込み中…</p>}

        {data && (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-[11.5px] text-ink-soft">
                対象機器:{' '}
                <select
                  className="rounded border border-line bg-white px-2 py-1 text-[12px] text-ink"
                  value={serial}
                  disabled={busyAny}
                  onChange={(event) => void changeSerial(event.target.value)}
                >
                  {data.devices.length === 0 && <option value="">（対象機器がありません）</option>}
                  {data.devices.map((d) => (
                    <option key={d.serial} value={d.serial}>
                      {d.groupName ? `${d.groupName} / ` : ''}
                      {d.name}（{d.serial}）
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-[11.5px] text-ink-soft">
                対象年:{' '}
                <select
                  className="rounded border border-line bg-white px-2 py-1 text-[12px] text-ink"
                  value={year}
                  disabled={busyAny}
                  onChange={(event) => void changeYear(Number(event.target.value))}
                >
                  {[nowYear, nowYear - 1, nowYear - 2].map((y) => (
                    <option key={y} value={y}>
                      {y}年
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className={ANALYSIS_BTN_SECONDARY} onClick={() => void refresh()} disabled={busyAny}>
                {busy === 'load' ? '更新中…' : '状態を再読み込み'}
              </button>
            </div>

            {/* 読み込む月次CSV */}
            <div className="rounded-md border border-line px-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[12.5px] font-bold text-ink">読み込む月次CSV（{year}年）</h3>
                <button type="button" className={ANALYSIS_BTN_PRIMARY} onClick={() => void runMonthly()} disabled={busyAny || !ready}>
                  {busy === 'monthly' ? '月次CSVを確認中…' : '月次CSVを確認（対象年）'}
                </button>
              </div>
              {months.length === 0 ? (
                <p className="mt-2 text-[11.5px] text-ink-mute">
                  この年の月次CSVはまだありません。ホームの「月次バックアップ」または日次自動回収を実行すると、その月の月次CSV（グループ名_機器名_yyyymm.csv）が作られます。旧方式の日次CSVが Box に残っている月は、「月次CSVを確認」でその日次CSVから月次CSVを作れます（移行）。
                </p>
              ) : (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full min-w-[680px] border-collapse text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-line text-ink-mute">
                        <th className="py-1 pr-3 font-semibold">月</th>
                        <th className="py-1 pr-3 font-semibold">保存ファイル名</th>
                        <th className="py-1 pr-3 font-semibold">観測データ件数</th>
                        <th className="py-1 pr-3 font-semibold">欠測</th>
                        <th className="py-1 pr-3 font-semibold">検証</th>
                        <th className="py-1 pr-3 font-semibold">生成日時</th>
                      </tr>
                    </thead>
                    <tbody>
                      {months.map((m) => (
                        <tr key={m.yyyymm} className="border-b border-line/60 align-top text-ink-soft">
                          <td className="py-1 pr-3 font-semibold text-ink">{m.month}</td>
                          <td className="break-all py-1 pr-3 font-mono text-[10.5px]">{m.fileName}</td>
                          <td className="py-1 pr-3">{m.rows.toLocaleString()}件</td>
                          <td className="py-1 pr-3">
                            {m.missingDays.length}日 / 空欄{m.missingRows}件
                          </td>
                          <td className={`py-1 pr-3 ${m.verified ? 'text-ok' : 'text-err'}`}>{m.verified ? '一致' : '不一致'}</td>
                          <td className="py-1 pr-3">{formatEpochJst(m.generatedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {months.some((m) => m.stale) && (
                <p className="mt-2 text-[11px] text-ink-mute">※ 日次自動回収・月次バックアップを実行すると、その月の月次CSVへ自動で統合されます。</p>
              )}
              {monthlyResult && monthlyResult.results.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {monthlyResult.results.map((r) => {
                    const badge = ANALYSIS_RESULT_BADGE[r.status] ?? ANALYSIS_RESULT_BADGE.failed;
                    return (
                      <li key={r.yyyymm} className="break-words text-[11px] leading-relaxed text-ink-soft">
                        <span className="font-mono">{r.month}</span>{' '}
                        <span className={`font-semibold ${badge.className}`}>{badge.label}</span> {r.message}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* 解析用Excel */}
            <div className="rounded-md border border-line px-3 py-3">
              <h3 className="text-[12.5px] font-bold text-ink">解析用Excel（{year}年）</h3>
              <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-[11.5px] sm:grid-cols-[9.5rem_1fr]">
                <dt className="text-ink-mute">対象機器</dt>
                <dd className="break-words text-ink">
                  {selected ? `${selected.groupName ? `${selected.groupName} / ` : ''}${selected.name}（${selected.serial}）` : '—'}
                </dd>
                <dt className="text-ink-mute">対象年</dt>
                <dd className="text-ink">{year}年</dd>
                <dt className="text-ink-mute">読み込む月次CSV</dt>
                <dd className="break-words text-ink">
                  {months.length === 0 ? 'なし' : months.map((m) => `${m.month}（${m.rows.toLocaleString()}件）`).join('、')}
                </dd>
                <dt className="text-ink-mute">Excel生成状態</dt>
                <dd className="break-words text-ink">
                  <span className={`inline-flex items-center rounded-full border px-2 py-[1px] text-[10.5px] font-semibold ${excelState.className}`}>{excelState.label}</span>
                  {generated && (
                    <span className="ml-2 text-ink-soft">
                      {generated.fileName}（{generated.partCount}ファイル・{generated.rows.toLocaleString()}行）
                    </span>
                  )}
                  {excel && !generated && <span className="ml-2 text-ink-soft">{excel.fileName}</span>}
                </dd>
                <dt className="text-ink-mute">最終生成日時</dt>
                <dd className="text-ink">{excel ? formatEpochJst(excel.savedAt) : generated ? formatEpochJst(generated.generatedAt) : '—'}</dd>
                <dt className="text-ink-mute">シート構成</dt>
                <dd className="break-words text-ink">
                  {(generated?.sheets ?? excel?.sheets ?? []).length === 0
                    ? '—'
                    : (generated?.sheets ?? excel?.sheets ?? []).map((sh) => `${sh.name}（${sh.rows.toLocaleString()}行）`).join('、')}
                </dd>
                <dt className="text-ink-mute">保存先フォルダ</dt>
                <dd className="break-words text-ink">
                  {excel
                    ? `${excel.folderName}（ID: ${excel.folderId}）`
                    : data.box.excelFolder
                      ? `${data.box.excelFolder.name}（ID: ${data.box.excelFolder.id}）`
                      : `未作成（「Boxへ保存」でバックアップ先フォルダ「${folder?.name ?? '—'}」の直下に「解析用Excel」を作成）`}
                </dd>
                <dt className="text-ink-mute">エラー内容</dt>
                <dd className={`break-words ${excelError ? 'text-err' : 'text-ink-soft'}`}>
                  {excelError ?? (generated && generated.warnings.length > 0 ? generated.warnings.join(' / ') : '—')}
                </dd>
              </dl>

              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={ANALYSIS_BTN_PRIMARY} onClick={() => void runGenerate()} disabled={busyAny || !ready || months.length === 0}>
                  {busy === 'generate' ? '生成中…' : '解析用Excelを生成'}
                </button>
                {downloadReady ? (
                  <a href={downloadHref} className={ANALYSIS_BTN_SECONDARY} download>
                    Excelをダウンロード
                  </a>
                ) : (
                  <span className={`${ANALYSIS_BTN_SECONDARY} pointer-events-none opacity-40`}>Excelをダウンロード</span>
                )}
                <button
                  type="button"
                  className={ANALYSIS_BTN_PRIMARY}
                  onClick={() => void runSave(false)}
                  disabled={busyAny || !ready || Boolean(excel) || generated === null}
                >
                  {busy === 'save' ? '保存中…' : 'Boxへ保存'}
                </button>
                <button
                  type="button"
                  className={ANALYSIS_BTN_SECONDARY}
                  onClick={() => void runSave(true)}
                  disabled={busyAny || !ready || !excel || !excel.verified || !updateEnabled}
                  title={!updateEnabled ? 'テスト保存で検証が完了するまで無効です' : undefined}
                >
                  {busy === 'update' ? '更新中…' : '既存Excelを更新'}
                </button>
              </div>

              {excel && (
                <div className="mt-3 rounded border border-line/70 px-2.5 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11.5px] text-ink-soft">
                      既存Excelの更新:{' '}
                      <span className={updateEnabled ? 'font-semibold text-ok' : 'font-semibold text-ink-mute'}>
                        {updateEnabled ? '有効' : '無効（テスト保存で検証が完了するまで無効）'}
                      </span>
                    </p>
                    <button
                      type="button"
                      className={ANALYSIS_BTN_SECONDARY}
                      onClick={() => void runPolicy(!updateEnabled)}
                      disabled={busyAny || (!updateEnabled && !canEnableUpdate)}
                    >
                      {busy === 'policy' ? '変更中…' : updateEnabled ? '既存Excelの更新を無効にする' : '既存Excelの更新を有効にする'}
                    </button>
                  </div>
                  {!updateEnabled && !canEnableUpdate && (
                    <p className="mt-1 text-[10.5px] text-ink-mute">
                      「Boxへ保存」で新規保存し、再取得した内容の検証が一致すると有効にできます（テスト用ファイルでの検証）。
                    </p>
                  )}
                  {excel && !excel.verified && (
                    <p className="mt-1 text-[10.5px] text-err">保存済みのExcelは検証に失敗しています。内容を確認してからやり直してください（Box上の既存ファイルは削除しません）。</p>
                  )}
                </div>
              )}

              {generated && generated.warnings.length > 0 && (
                <ul className="mt-2 space-y-1 text-[11px] text-warn">
                  {generated.warnings.map((w) => (
                    <li key={w}>・{w}</li>
                  ))}
                </ul>
              )}

              {saveResult && (
                <div className="mt-2 rounded border border-line/70 px-2.5 py-2 text-[11px] text-ink-soft">
                  <p className="break-words leading-relaxed">{saveResult.message}</p>
                  <ul className="mt-1 space-y-0.5">
                    {saveResult.parts.map((p) => (
                      <li key={p.fileName} className="break-all">
                        <span className="font-mono text-[10.5px]">{p.fileName}</span>／{p.rows.toLocaleString()}行／
                        <span className={p.verified ? 'text-ok' : 'text-err'}>{p.verified ? '検証一致' : '検証失敗'}</span>
                        {p.verifyError ? `（${p.verifyError}）` : ''}
                        {p.fileId ? `／BoxファイルID ${p.fileId}` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-end gap-2">
                <label className="text-[11px] text-ink-soft">
                  保存先フォルダを変更（BoxのフォルダID）:{' '}
                  <input
                    className="w-40 rounded border border-line bg-white px-2 py-1 font-mono text-[11.5px] text-ink"
                    value={folderInput}
                    onChange={(event) => setFolderInput(event.target.value)}
                    placeholder="例: 123456789"
                    disabled={busyAny}
                  />
                </label>
                <button type="button" className={ANALYSIS_BTN_SECONDARY} onClick={() => void runFolder(folderInput.trim())} disabled={busyAny || folderInput.trim() === ''}>
                  {busy === 'folder' ? '変更中…' : 'このフォルダに変更'}
                </button>
                <button type="button" className={ANALYSIS_BTN_SECONDARY} onClick={() => void runFolder('')} disabled={busyAny || !data.box.excelFolder}>
                  自動（解析用Excel）に戻す
                </button>
              </div>
            </div>

            {/* 生成履歴 */}
            <div className="rounded-md border border-line px-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[12.5px] font-bold text-ink">生成履歴</h3>
                <button
                  type="button"
                  className={ANALYSIS_BTN_SECONDARY}
                  onClick={() => {
                    setShowHistory((prev) => !prev);
                    if (!showHistory) void refresh();
                  }}
                  disabled={busy === 'load'}
                >
                  {showHistory ? '生成履歴を閉じる' : '生成履歴を確認'}
                </button>
              </div>
              {showHistory &&
                (history.length === 0 ? (
                  <p className="mt-2 text-[11.5px] text-ink-mute">生成履歴はまだありません。</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {history.map((h) => {
                      const badge = ANALYSIS_HISTORY_BADGE[h.status] ?? ANALYSIS_HISTORY_BADGE.failed;
                      return (
                        <li key={`${h.at}-${h.kind}`} className="rounded border border-line/70 px-2.5 py-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-[11.5px] text-ink">
                              <span className="font-semibold">{analysisKindLabel(h.kind)}</span>
                              <span className="ml-2 text-ink-mute">
                                {formatEpochJst(h.at)}・{h.period}
                              </span>
                            </p>
                            <span className={`inline-flex items-center rounded-full border px-2 py-[1px] text-[10.5px] font-semibold ${badge.className}`}>{badge.label}</span>
                          </div>
                          <p className="mt-1 break-words text-[11px] leading-relaxed text-ink-soft">{h.message}</p>
                          {h.files.length > 0 && (
                            <ul className="mt-1 text-[10.5px] text-ink-mute">
                              {h.files.map((f) => (
                                <li key={f.fileName} className="break-all">
                                  ・<span className="font-mono">{f.fileName}</span>（{f.rows.toLocaleString()}件
                                  {f.fileId ? `・BoxファイルID ${f.fileId}` : ''}
                                  {f.verified ? '・検証一致' : ''}）
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

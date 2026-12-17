import { useCallback, useEffect, useState } from 'react';
import { api, ApiClientError } from '../lib/api';
import { formatEpochJst } from '../lib/format';
import { Notice } from '../components/Notice';
import type {
  BoxConnectionView,
  BoxFolderRef,
  BoxFoldersResponse,
  BoxStatusResponse,
  BoxTestStepView,
  BoxTestUploadResponse,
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

const FUTURE_FEATURES: Array<{ title: string; body: string }> = [
  { title: '日次自動バックアップ', body: 'T&D WebStorage の観測データを毎日1回取得し、機器ごとの日次CSVとして Box へ保存します（一定期間の重複取得で欠測を補完）。' },
  { title: '月次CSVの自動生成', body: '日次CSVを統合し、重複を除いて観測日時順に並べた月次CSVを作成して Box へ保存します。元の日次CSVは削除しません。' },
  { title: '既存Excelの月次更新', body: 'Box上の既存Excelの対象月シート（例: 1101-1130）へ日別の最高・最低・平均を反映します。テスト用コピーで検証が終わるまで本番更新は無効です。' },
  { title: '古いバックアップの整理', body: '保存期間を過ぎたバックアップの一覧を表示し、利用者の確認後に整理します。' },
];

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

export function BoxView() {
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

  const loadStatus = useCallback(async () => {
    try {
      const data = await api.boxStatus();
      setStatus(data);
      setLoadError(null);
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
    if (!folderView) return;
    setBusy('select');
    setActionError(null);
    setNotice(null);
    try {
      const res = await api.boxSelectFolder(folderView.folder.id);
      setBrowserOpen(false);
      await loadStatus();
      setNotice({
        tone: 'success',
        text: `バックアップ先フォルダを「${res.folder?.name ?? folderView.folder.name}」（ID: ${res.folder?.id ?? folderView.folder.id}）に設定しました。`,
      });
    } catch (error) {
      handleError(error);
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

  return (
    <div className="space-y-4 pb-8 md:space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-[20px] font-bold leading-tight tracking-tightest text-ink md:text-[22px]">Box連携</h1>
          <p className="mt-1 max-w-[760px] text-[12px] leading-relaxed text-ink-mute">
            Box OAuth 2.0 で接続し、バックアップ先フォルダの選択とテストCSVの保存・検証を行います。日次バックアップなどの自動実行は
            このバージョンでは有効にしていません。トークンはサーバー側で暗号化して保存し、この画面には表示しません。
          </p>
        </div>
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">v1.2.0</span>
      </div>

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
            <Row label="接続アカウント" value={connection?.account ? `${connection.account.name}（${connection.account.login}）` : '—'} />
            <Row label="最終認証日時" value={formatEpochJst(connection?.lastAuthAt)} />
            <Row label="最終接続確認日時" value={formatEpochJst(connection?.lastCheckedAt)} />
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
            「最終バックアップ」は、現在は接続テストCSVの保存結果を表示しています（日次バックアップは未有効です）。時刻は日本時間です。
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
                      disabled={folderBusy || busy !== null || currentFolder?.canUpload === false || alreadySelected}
                      onClick={() => void handleSelectFolder()}
                    >
                      {alreadySelected ? 'このフォルダが現在の保存先です' : 'このフォルダをバックアップ先にする'}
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

      {/* 04 今後の機能（設計のみ） */}
      <section className="card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 md:px-5">
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">04</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">今後の機能（設計のみ・未有効）</h2>
          </div>
          <span className="rounded-full border border-line bg-paper px-2.5 py-1 text-[10.5px] font-semibold text-ink-mute">自動実行は停止中</span>
        </header>
        <div className="space-y-3 px-4 py-4 md:px-5">
          <p className="text-[12px] leading-relaxed text-ink-soft">
            次の機能は v1.2.0 では設計のみで、本番の自動実行は開始していません（Vercel Cron も追加していません）。
          </p>
          <ul className="grid gap-2.5 sm:grid-cols-2">
            {FUTURE_FEATURES.map((feature) => (
              <li key={feature.title} className="rounded-md border border-line bg-paper/40 px-3 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[12.5px] font-bold text-ink">{feature.title}</h3>
                  <span className="rounded-full border border-line bg-white px-2 py-[2px] text-[10px] font-semibold text-ink-mute">設計のみ</span>
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-soft">{feature.body}</p>
              </li>
            ))}
          </ul>
          <p className="text-[10.5px] leading-relaxed text-ink-mute">
            日次バックアップ・月次CSV・Excel更新の設計内容（重複取得による欠測補完、重複排除、版の競合確認、テスト用コピーでの検証など）は、リポジトリの docs/BOX_INTEGRATION.md に記載しています。
          </p>
        </div>
      </section>
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { api, ApiClientError } from './lib/api';
import type { ApiErrorPayload, SessionInfo } from './types';
import { Brand } from './components/Brand';
import { LoginGate } from './components/LoginGate';
import { Notice } from './components/Notice';
import { Tabs, type TabKey } from './components/Tabs';
import { ArchiveView } from './views/ArchiveView';
import { ConnectionTestView } from './views/ConnectionTestView';
import { DevicesView } from './views/DevicesView';
import { DiagnosisView } from './views/DiagnosisView';
import { HistoryView } from './views/HistoryView';
import { HomeView } from './views/HomeView';
import { MonthlyCsvView } from './views/MonthlyCsvView';
import { MonthlyView } from './views/MonthlyView';

function toErrorPayload(error: unknown): ApiErrorPayload {
  if (error instanceof ApiClientError) {
    return { kind: error.kind, message: error.message, httpStatus: error.httpStatus, apiCode: error.apiCode, hint: error.hint };
  }
  return { kind: 'network', message: error instanceof Error ? error.message : '不明なエラーが発生しました。' };
}

export default function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('home');
  /** ホーム画面から月次CSV出力へ引き継ぐシリアル番号 */
  const [csvSerial, setCsvSerial] = useState<string | null>(null);

  const loadSession = useCallback(async () => {
    try {
      const info = await api.session();
      setSession(info);
      setSessionError(null);
    } catch (caught) {
      setSession(null);
      setSessionError(toErrorPayload(caught).message);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const handleLogin = async (password: string) => {
    await api.login(password);
    await loadSession();
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } finally {
      setSession(null);
      setTab('home');
      setCsvSerial(null);
    }
  };

  if (!session) {
    if (sessionError) {
      return <LoginGate configured={false} sessionError={sessionError} onLogin={handleLogin} />;
    }
    return (
      <div className="flex min-h-screen items-center justify-center px-5">
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-mute">Loading…</p>
      </div>
    );
  }

  if (!session.authenticated) {
    return <LoginGate configured={session.configured} sessionError={null} onLogin={handleLogin} />;
  }

  const envProblems = session.envProblems ?? [];
  const missingEnv = [
    !session.env.apiKey ? 'ONDOTORI_API_KEY' : null,
    !session.env.loginId ? 'ONDOTORI_LOGIN_ID' : null,
    !session.env.loginPass ? 'ONDOTORI_LOGIN_PASS' : null,
  ].filter((item): item is string => Boolean(item));
  const setup = session.setup;

  return (
    <div className="min-h-screen pb-14">
      <header className="sticky top-0 z-20 border-b border-line bg-paper/90 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3">
          <Brand />
          <div className="order-3 w-full sm:order-2 sm:w-auto">
            <Tabs active={tab} onChange={setTab} />
          </div>
          <div className="order-2 flex items-center gap-3 sm:order-3">
            <span
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em] md:inline-flex ${
                missingEnv.length === 0
                  ? 'border-ok/25 bg-ok/[0.06] text-ok'
                  : 'border-warn/30 bg-warn/[0.07] text-warn'
              }`}
            >
              <span className={`h-1 w-1 rounded-full ${missingEnv.length === 0 ? 'bg-ok' : 'bg-warn'}`} />
              {missingEnv.length === 0 ? 'Ready' : 'Setup'}
            </span>
            <span className="hidden font-mono text-[10px] uppercase tracking-[0.16em] text-ink-mute sm:inline">v1.1.3</span>
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={handleLogout}>
              ログアウト
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1200px] px-5 pt-6">
        {(missingEnv.length > 0 || envProblems.length > 0) && (
          <div className="mb-4">
            <Notice tone="warning" title="T&D API の認証情報が不足しています" meta={missingEnv}>
              <p>
                公式APIは <code className="font-mono">api-key</code>・<code className="font-mono">login-id</code>・
                <code className="font-mono">login-pass</code> の3点が必須です。Vercel の Environment Variables に登録し、
                再デプロイしてください。値はこの画面には表示されません。
              </p>
              {envProblems.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {envProblems.map((problem) => (
                    <li key={problem} className="flex gap-2">
                      <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-warn" />
                      <span className="font-mono text-[11.5px] leading-relaxed text-ink-soft">{problem}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Notice>
          </div>
        )}

        {setup && !setup.supabase && (
          <div className="mb-4">
            <Notice tone="info" title="Supabase 未設定（v1.1.3 では必須ではありません）" meta={setup.supabaseMissing}>
              「ホーム（接続確認・観測データ）」「月次CSV出力」「機器管理」は Supabase なしで動作します。Vercel の Cron による
              自動取得と「月次アーカイブ」を使う場合のみ、
              <code className="font-mono">SUPABASE_URL</code> と <code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code>{' '}
              を登録してください。本番用 Cron は無効にしています。
            </Notice>
          </div>
        )}

        {tab === 'home' && (
          <HomeView
            onNavigate={setTab}
            supabaseReady={Boolean(setup?.supabase)}
            onOpenCsv={(serial) => {
              setCsvSerial(serial);
              setTab('csv');
            }}
          />
        )}
        {tab === 'diagnosis' && <DiagnosisView />}
        {tab === 'csv' && (
          <MonthlyCsvView initialSerial={csvSerial} onInitialConsumed={() => setCsvSerial(null)} />
        )}
        {tab === 'monthly' && <MonthlyView onNavigate={setTab} />}
        {tab === 'archive' && <ArchiveView />}
        {tab === 'devices' && <DevicesView supabaseReady={Boolean(setup?.supabase)} />}
        {tab === 'history' && <HistoryView />}
        {tab === 'test' && <ConnectionTestView onNavigate={setTab} />}

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-[10.5px] text-ink-mute">
          <p>データ提供: ティアンドデイ おんどとり WebStorage 公開API。本アプリは社内利用（v1.1.3）です。</p>
          <p className="font-mono uppercase tracking-[0.14em]">server-side proxy · no api key in browser</p>
        </footer>
      </main>
    </div>
  );
}

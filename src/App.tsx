import { useCallback, useEffect, useState } from 'react';
import { api, ApiClientError } from './lib/api';
import type { ApiErrorPayload, SessionInfo } from './types';
import { Brand } from './components/Brand';
import { APP_VERSION, MobileHeader } from './components/mobile/MobileHeader';
import { LoginGate } from './components/LoginGate';
import { Notice } from './components/Notice';
import { TAB_LABEL, Tabs, type TabKey } from './components/Tabs';
import { ArchiveView } from './views/ArchiveView';
import { ConnectionTestView } from './views/ConnectionTestView';
import { DevicesView } from './views/DevicesView';
import { DiagnosisView } from './views/DiagnosisView';
import { HistoryView } from './views/HistoryView';
import { HomeView } from './views/HomeView';
import { BoxView } from './views/BoxView';
import { MonthlyCsvView } from './views/MonthlyCsvView';
import { MonthlyView } from './views/MonthlyView';

/** v1.2.0: Box OAuth のコールバック戻り先（/?tab=box&box=...）から画面を開く */
const TAB_KEYS: TabKey[] = ['home', 'diagnosis', 'test', 'csv', 'monthly', 'archive', 'devices', 'history', 'box'];
function initialTabFromUrl(): TabKey {
  try {
    const value = new URLSearchParams(window.location.search).get('tab');
    if (value && (TAB_KEYS as string[]).includes(value)) return value as TabKey;
  } catch {
    /* URL が読めない環境ではホーム */
  }
  return 'home';
}

function toErrorPayload(error: unknown): ApiErrorPayload {
  if (error instanceof ApiClientError) {
    return { kind: error.kind, message: error.message, httpStatus: error.httpStatus, apiCode: error.apiCode, hint: error.hint };
  }
  return { kind: 'network', message: error instanceof Error ? error.message : '不明なエラーが発生しました。' };
}

/** ヘッダーに出す3画面。それ以外はホーム配下の画面として扱う */
const HEADER_TABS: TabKey[] = ['home', 'devices', 'history'];

export default function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>(initialTabFromUrl);
  /** ホーム画面の操作パネルから引き継ぐシリアル番号（複数可） */
  const [csvSerials, setCsvSerials] = useState<string[] | null>(null);
  /** ホーム画面の選択状態（画面を移動しても維持する） */
  const [homeSelection, setHomeSelection] = useState<string[]>([]);
  /** ホームから「月次データ取得」へ引き継ぐシリアル番号 */
  const [monthlySerials, setMonthlySerials] = useState<string[] | null>(null);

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

  // v1.2.0: Box 認証から戻ったときの ?tab=box を読んだあと、URL から tab だけを取り除く
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('tab')) {
        url.searchParams.delete('tab');
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      /* 履歴APIが使えない環境では何もしない */
    }
  }, []);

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
      setCsvSerials(null);
      setMonthlySerials(null);
      setHomeSelection([]);
    }
  };

  const consumeCsvSerials = useCallback(() => setCsvSerials(null), []);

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
  const onHomeChild = !HEADER_TABS.includes(tab);

  return (
    <div className="min-h-screen pb-14">
      <MobileHeader
        tab={tab}
        onNavigate={setTab}
        onLogout={() => {
          void handleLogout();
        }}
      />
      <header className="sticky top-0 z-20 hidden border-b border-line bg-paper/90 backdrop-blur md:block">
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
            <span className="hidden font-mono text-[10px] uppercase tracking-[0.16em] text-ink-mute sm:inline">
              {APP_VERSION}
            </span>
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={handleLogout}>
              ログアウト
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1200px] px-4 pt-4 sm:px-5 md:pt-6">
        {onHomeChild && (
          <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-line pb-2.5">
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={() => setTab('home')}>
              ← ホームへ戻る
            </button>
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-mute">/ {TAB_LABEL[tab]}</span>
          </div>
        )}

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
            <Notice tone="info" title="Supabase 未設定（v1.2.0 では必須ではありません）" meta={setup.supabaseMissing}>
              「ホーム」「機器管理」「月次CSV出力」は Supabase なしで動作します。Vercel の Cron による自動取得と
              「月次アーカイブ」を使う場合のみ、
              <code className="font-mono">SUPABASE_URL</code> と <code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code>{' '}
              を登録してください。本番用 Cron は無効にしています。
            </Notice>
          </div>
        )}

        {tab === 'home' && (
          <HomeView
            onNavigate={setTab}
            selectedIds={homeSelection}
            onSelectionChange={setHomeSelection}
            onOpenCsv={(serials) => {
              setCsvSerials(serials);
              setTab('csv');
            }}
            onOpenMonthly={(serials) => {
              setMonthlySerials(serials);
              setTab('monthly');
            }}
          />
        )}
        {tab === 'diagnosis' && <DiagnosisView />}
        {tab === 'csv' && (
          <MonthlyCsvView initialSerials={csvSerials} onInitialConsumed={consumeCsvSerials} />
        )}
        {tab === 'monthly' && (
          <MonthlyView
            onNavigate={setTab}
            initialSerials={monthlySerials}
            onInitialConsumed={() => setMonthlySerials(null)}
          />
        )}
        {tab === 'archive' && <ArchiveView />}
        {tab === 'devices' && <DevicesView supabaseReady={Boolean(setup?.supabase)} />}
        {tab === 'history' && <HistoryView />}
        {tab === 'test' && <ConnectionTestView onNavigate={setTab} />}
        {tab === 'box' && <BoxView />}

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-[10.5px] text-ink-mute">
          <p>データ提供: ティアンドデイ おんどとり WebStorage 公開API。本アプリは社内利用（v1.2.0）です。</p>
          <p className="font-mono uppercase tracking-[0.14em]">server-side proxy · no api key in browser</p>
        </footer>
      </main>
    </div>
  );
}

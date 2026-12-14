import { useEffect, useMemo, useState } from 'react';
import { api, ApiClientError } from './lib/api';
import { buildObservationCsv, csvFileName, downloadCsv } from './lib/csv';
import { localInputToUnix, toLocalInputValue } from './lib/format';
import type {
  ApiErrorPayload,
  AppStatus,
  ObservationResult,
  SessionInfo,
  TestResult,
} from './types';
import { Brand } from './components/Brand';
import { DeviceForm } from './components/DeviceForm';
import { LoginGate } from './components/LoginGate';
import { Notice } from './components/Notice';
import { ObservationTable } from './components/ObservationTable';
import { StatusPanel } from './components/StatusPanel';

const SERIAL_PATTERN = /^[0-9A-Z]{8}$/;

function toErrorPayload(error: unknown): ApiErrorPayload {
  if (error instanceof ApiClientError) {
    return {
      kind: error.kind,
      message: error.message,
      httpStatus: error.httpStatus,
      apiCode: error.apiCode,
      hint: error.hint,
    };
  }
  return {
    kind: 'network',
    message: error instanceof Error ? error.message : '不明なエラーが発生しました。',
  };
}

export default function App() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [status, setStatus] = useState<AppStatus>('idle');
  const [error, setError] = useState<ApiErrorPayload | null>(null);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [observation, setObservation] = useState<ObservationResult | null>(null);

  const [deviceName, setDeviceName] = useState('');
  const [serial, setSerial] = useState('');
  const [location, setLocation] = useState('');
  const [ch1Name, setCh1Name] = useState('');
  const [ch2Name, setCh2Name] = useState('');
  const [from, setFrom] = useState(() => toLocalInputValue(new Date(Date.now() - 24 * 3600 * 1000)));
  const [to, setTo] = useState(() => toLocalInputValue(new Date()));

  const busy = status === 'testing' || status === 'fetching';

  const loadSession = async () => {
    try {
      const info = await api.session();
      setSession(info);
      setSessionError(null);
    } catch (caught) {
      setSession(null);
      setSessionError(toErrorPayload(caught).message);
    }
  };

  useEffect(() => {
    void loadSession();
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
      setTestResult(null);
      setObservation(null);
      setStatus('idle');
      setError(null);
    }
  };

  const handleUnauthorized = (payload: ApiErrorPayload) => {
    if (payload.kind === 'session') {
      setSession((current) => (current ? { ...current, authenticated: false } : current));
    }
  };

  const validateSerial = (): string | null => {
    const value = serial.trim().toUpperCase();
    if (!SERIAL_PATTERN.test(value)) {
      setError({
        kind: 'validation',
        message: 'シリアル番号は8文字の英数字で入力してください（例: 52120001）。',
      });
      return null;
    }
    return value;
  };

  const handleTest = async () => {
    if (busy) return;
    const target = validateSerial();
    if (!target) return;

    setError(null);
    setStatus('testing');
    try {
      const result = await api.testConnection(target);
      setTestResult(result);
      setStatus(result.ok ? 'test_success' : 'test_failed');
    } catch (caught) {
      const payload = toErrorPayload(caught);
      handleUnauthorized(payload);
      setError(payload);
      setStatus('test_failed');
    }
  };

  const handleFetch = async () => {
    if (busy) return;
    const target = validateSerial();
    if (!target) return;

    const fromUnix = localInputToUnix(from);
    const toUnix = localInputToUnix(to);
    if (fromUnix === null || toUnix === null) {
      setError({ kind: 'validation', message: '取得期間の日時を正しく入力してください。' });
      return;
    }
    if (fromUnix >= toUnix) {
      setError({
        kind: 'validation',
        message: '取得開始日時は取得終了日時より前に設定してください。',
      });
      return;
    }

    setError(null);
    setStatus('fetching');
    try {
      const result = await api.observations({ serial: target, from: fromUnix, to: toUnix });
      setObservation(result);
      setStatus('fetch_success');
    } catch (caught) {
      const payload = toErrorPayload(caught);
      handleUnauthorized(payload);
      setError(payload);
      setStatus('fetch_failed');
    }
  };

  const handleCsv = () => {
    if (!observation || observation.rows.length === 0) return;
    downloadCsv(csvFileName(observation), buildObservationCsv(observation));
  };

  const envProblems = useMemo(() => session?.envProblems ?? [], [session]);

  const missingEnv = useMemo(() => {
    if (!session) return [] as string[];
    const missing: string[] = [];
    if (!session.env.apiKey) missing.push('ONDOTORI_API_KEY');
    if (!session.env.loginId) missing.push('ONDOTORI_LOGIN_ID');
    if (!session.env.loginPass) missing.push('ONDOTORI_LOGIN_PASS');
    return missing;
  }, [session]);

  if (!session) {
    if (sessionError) {
      return (
        <LoginGate
          configured={false}
          sessionError={sessionError}
          onLogin={handleLogin}
        />
      );
    }
    return (
      <div className="flex min-h-screen items-center justify-center px-5">
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-mute">
          Loading…
        </p>
      </div>
    );
  }

  if (!session.authenticated) {
    return (
      <LoginGate
        configured={session.configured}
        sessionError={null}
        onLogin={handleLogin}
      />
    );
  }

  return (
    <div className="min-h-screen pb-14">
      <header className="sticky top-0 z-20 border-b border-line bg-paper/90 backdrop-blur">
        <div className="mx-auto flex w-full max-w-[1200px] items-center justify-between gap-4 px-5 py-3">
          <Brand />
          <div className="flex items-center gap-3">
            <span
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em] sm:inline-flex ${
                missingEnv.length === 0
                  ? 'border-ok/25 bg-ok/[0.06] text-ok'
                  : 'border-warn/30 bg-warn/[0.07] text-warn'
              }`}
            >
              <span
                className={`h-1 w-1 rounded-full ${missingEnv.length === 0 ? 'bg-ok' : 'bg-warn'}`}
              />
              API env {missingEnv.length === 0 ? 'ready' : 'missing'}
            </span>
            <span className="hidden font-mono text-[10px] uppercase tracking-[0.16em] text-ink-mute md:inline">
              v0.1.2
            </span>
            <button type="button" className="btn-ghost h-8 px-2.5 text-[12px]" onClick={handleLogout}>
              ログアウト
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1200px] px-5 pt-6">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink">
              接続テスト
            </h1>
            <p className="mt-1 text-[12px] text-ink-mute">
              公式API経由で TR-71wb の観測データを取得します。値は実データのみを表示し、欠損値は補完しません。
            </p>
          </div>
          <p className="font-mono text-[10.5px] text-ink-mute">
            ENDPOINT /v1/devices/current · /latest-data · /data
          </p>
        </div>

        {(missingEnv.length > 0 || envProblems.length > 0) && (
          <div className="mb-4">
            <Notice
              tone="warning"
              title="T&D API の認証情報が不足しています"
              meta={missingEnv}
            >
              <p>
                公式APIは <code className="font-mono">api-key</code>・
                <code className="font-mono">login-id</code>・
                <code className="font-mono">login-pass</code> の3点が必須です（APIキーだけでは認証できません）。
                Vercel の Project Settings → Environment Variables に登録し、再デプロイしてください。
                <code className="font-mono">login-id</code> は WebStorage の利用者ID（8文字）または参照専用ID、
                <code className="font-mono">login-pass</code> はそのパスワードです。値はこの画面には表示されません。
              </p>
              {envProblems.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {envProblems.map((problem) => (
                    <li key={problem} className="flex gap-2">
                      <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-warn" />
                      <span className="font-mono text-[11.5px] leading-relaxed text-ink-soft">
                        {problem}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Notice>
          </div>
        )}

        {error && (
          <div className="mb-4">
            <Notice
              tone="error"
              title={error.message}
              meta={[
                error.httpStatus !== undefined ? `HTTP ${error.httpStatus}` : undefined,
                error.apiCode !== undefined ? `API code ${error.apiCode}` : undefined,
              ]}
            >
              {error.hint ?? null}
            </Notice>
          </div>
        )}

        <div className="grid items-start gap-5 lg:grid-cols-[minmax(320px,392px)_1fr]">
          <DeviceForm
            deviceName={deviceName}
            serial={serial}
            from={from}
            to={to}
            location={location}
            ch1Name={ch1Name}
            ch2Name={ch2Name}
            busy={busy}
            canDownload={Boolean(observation && observation.rows.length > 0)}
            onDeviceNameChange={setDeviceName}
            onSerialChange={setSerial}
            onFromChange={setFrom}
            onToChange={setTo}
            onLocationChange={setLocation}
            onCh1NameChange={setCh1Name}
            onCh2NameChange={setCh2Name}
            onTest={handleTest}
            onFetch={handleFetch}
            onCsv={handleCsv}
          />
          <StatusPanel status={status} result={testResult} />
        </div>

        <ObservationTable
          result={observation}
          fallbackName={deviceName}
          onDownload={handleCsv}
        />

        <footer className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-[10.5px] text-ink-mute">
          <p>
            データ提供: ティアンドデイ おんどとり WebStorage 公開API。本アプリは API
            接続検証用（v0.1）です。
          </p>
          <p className="font-mono uppercase tracking-[0.14em]">
            server-side proxy · no api key in browser
          </p>
        </footer>
      </main>
    </div>
  );
}

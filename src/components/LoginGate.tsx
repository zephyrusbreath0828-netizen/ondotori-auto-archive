import { useState } from 'react';
import type { SessionInfo } from '../types';
import { Brand } from './Brand';
import { Notice } from './Notice';

interface LoginGateProps {
  configured: boolean;
  sessionError: string | null;
  onLogin: (password: string) => Promise<void>;
}

export function LoginGate({ configured, sessionError, onLogin }: LoginGateProps) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!password) {
      setError('パスワードを入力してください。');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onLogin(password);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'ログインに失敗しました。');
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center px-5 py-12">
      <div className="w-full max-w-[420px]">
        <div className="mb-6 flex justify-center">
          <Brand />
        </div>

        <div className="card overflow-hidden">
          <div className="border-b border-line bg-paper/60 px-6 py-4">
            <p className="text-[13px] font-bold text-ink">社内利用者ログイン</p>
            <p className="mt-0.5 text-[11.5px] text-ink-mute">
              このアプリは社内の観測データを扱うため、パスワード認証が必要です。
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
            <div>
              <label htmlFor="password" className="label">
                アクセスパスワード
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                className="input font-sans"
                placeholder="管理者から共有されたパスワード"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoFocus
              />
            </div>

            {error && <Notice tone="error" title={error} />}
            {sessionError && <Notice tone="error" title="サーバーに接続できません" >{sessionError}</Notice>}
            {!configured && (
              <Notice tone="warning" title="サーバーのアクセス制御が未設定です">
                管理者は Vercel の環境変数 <code className="font-mono">APP_LOGIN_PASSWORD</code> と{' '}
                <code className="font-mono">SESSION_SECRET</code> を設定してください。
              </Notice>
            )}

            <button type="submit" className="btn-primary w-full" disabled={submitting || !configured}>
              {submitting ? '認証中…' : 'ログイン'}
            </button>

            <p className="text-[11px] leading-relaxed text-ink-mute">
              セッションは8時間有効です。APIキーなどの認証情報がブラウザへ送られることはありません。
            </p>
          </form>
        </div>

        <p className="mt-5 text-center font-mono text-[10px] uppercase tracking-[0.18em] text-ink-mute">
          v0.1 — API connection test
        </p>
      </div>
    </div>
  );
}

export type { LoginGateProps };
export type LoginSession = SessionInfo;

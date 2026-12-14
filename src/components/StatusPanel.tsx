import type { AppStatus, TestResult } from '../types';
import { formatUnixtime } from '../lib/format';

const STATUS: Record<
  AppStatus,
  { label: string; wrap: string; dot: string; pulse?: boolean }
> = {
  idle: { label: '接続待機中', wrap: 'border-line bg-white text-ink-soft', dot: 'bg-ink-mute' },
  testing: {
    label: '接続確認中',
    wrap: 'border-accent/30 bg-accent-soft text-accent-dark',
    dot: 'bg-accent',
    pulse: true,
  },
  test_success: { label: '接続成功', wrap: 'border-ok/30 bg-ok/[0.07] text-ok', dot: 'bg-ok' },
  test_failed: { label: '接続失敗', wrap: 'border-err/30 bg-err/[0.06] text-err', dot: 'bg-err' },
  fetching: {
    label: 'データ取得中',
    wrap: 'border-accent/30 bg-accent-soft text-accent-dark',
    dot: 'bg-accent',
    pulse: true,
  },
  fetch_success: {
    label: 'データ取得成功',
    wrap: 'border-ok/30 bg-ok/[0.07] text-ok',
    dot: 'bg-ok',
  },
  fetch_failed: { label: 'データ取得失敗', wrap: 'border-err/30 bg-err/[0.06] text-err', dot: 'bg-err' },
};

export function StatusPill({ status }: { status: AppStatus }) {
  const style = STATUS[status];
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[12px] font-semibold ${style.wrap}`}
      role="status"
      aria-live="polite"
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot} ${style.pulse ? 'animate-pulse' : ''}`} />
      {style.label}
    </span>
  );
}

const STEP_MARK: Record<string, { text: string; className: string }> = {
  ok: { text: '✓', className: 'border-ok/30 bg-ok/[0.08] text-ok' },
  fail: { text: '✕', className: 'border-err/30 bg-err/[0.07] text-err' },
  skip: { text: '–', className: 'border-line bg-paper text-ink-mute' },
};

export function StatusPanel({ status, result }: { status: AppStatus; result: TestResult | null }) {
  return (
    <section className="card">
      <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div>
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-[10px] font-bold text-accent">02</span>
            <h2 className="text-[13px] font-bold tracking-tight text-ink">接続ステータス</h2>
          </div>
          <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.16em] text-ink-mute">
            Connection &amp; data checks
          </p>
        </div>
        <StatusPill status={status} />
      </header>

      <div className="px-5 py-4">
        {!result ? (
          <>
            <p className="text-[12.5px] leading-relaxed text-ink-mute">
              「API接続テスト」を押すと、サーバー側から T&amp;D WebStorage
              へ接続し、①認証 ②指定機器へのアクセス ③API応答 ④観測データ取得可否
              の4項目を順に確認します。APIキーはブラウザに送信されません。
            </p>
            <div className="mt-4 border-t border-line pt-3.5">
              <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-ink-mute">
                How to test
              </p>
              <ol className="mt-2 space-y-2">
                {[
                  ['1', 'シリアル番号を入力する（8文字）'],
                  ['2', '「API接続テスト」で接続を確認する'],
                  ['3', '「観測データ取得」→「CSVダウンロード」'],
                ].map(([step, text]) => (
                  <li key={step} className="flex items-baseline gap-2 text-[11.5px] text-ink-soft">
                    <span className="font-mono text-[10px] font-bold text-accent">{step}</span>
                    {text}
                  </li>
                ))}
              </ol>
            </div>
            <p className="mt-3 rounded border border-line bg-paper/70 px-3 py-2 text-[10.5px] leading-relaxed text-ink-mute">
              TR-71wb は TR-7nw/wb/wf シリーズとして、現在値・直近300件・期間指定データの3APIに対応しています（公式ドキュメント記載）。
            </p>
          </>
        ) : (
          <>
            <ol className="space-y-2.5">
              {result.steps.map((step) => {
                const mark = STEP_MARK[step.status] ?? STEP_MARK.skip;
                return (
                  <li key={step.id} className="flex gap-3">
                    <span
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border font-mono text-[11px] ${mark.className}`}
                      aria-hidden="true"
                    >
                      {mark.text}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <p className="text-[12.5px] font-semibold text-ink">{step.label}</p>
                        {step.httpStatus !== undefined && (
                          <span className="rounded border border-line bg-paper px-1.5 py-px font-mono text-[10px] text-ink-mute">
                            HTTP {step.httpStatus}
                          </span>
                        )}
                        {step.apiCode !== undefined && (
                          <span className="rounded border border-line bg-paper px-1.5 py-px font-mono text-[10px] text-ink-mute">
                            code {step.apiCode}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 break-words text-[12px] leading-relaxed text-ink-soft">
                        {step.message}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>

            {result.device && (
              <div className="mt-4 rounded border border-line bg-paper/70 px-3.5 py-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-mute">
                  Device
                </p>
                <p className="mt-1 text-[13px] font-semibold text-ink">
                  {result.device.name || '（機器名称なし）'}
                </p>
                <p className="mt-0.5 font-mono text-[11.5px] text-ink-soft">
                  {result.device.model || '機種不明'} / {result.device.serial}
                  {result.device.unixtime
                    ? ` / 最終測定 ${formatUnixtime(result.device.unixtime, 9 * 3600)}`
                    : ''}
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

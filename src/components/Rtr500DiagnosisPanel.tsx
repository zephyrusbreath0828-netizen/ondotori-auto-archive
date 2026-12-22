/**
 * v1.7.0: 取得診断パネル
 * Boxへは保存せず、T&D WebStorageから観測データを取得できるかだけを確認する。
 * 1. 親機情報の登録状態 / 2. 子機情報の登録状態 / 3. API対応状況 / 4. API接続結果 /
 * 5. API応答件数 / 6. データ解析後の件数 / 7. 最新観測日時 / 8. エラー内容
 */
import { useState } from 'react';
import type { MonthlyDevice } from '../types';
import { api } from '../lib/api';
import { Notice } from './Notice';
import { methodLabel, type Rtr500DiagnosisResponse, type Rtr500UnitsResponse } from '../lib/rtr500';

interface Props {
  device: MonthlyDevice;
  units: Rtr500UnitsResponse | null;
  onClose: () => void;
}

function jstDate(offsetDays: number): string {
  const time = Date.now() + 9 * 3600 * 1000 + offsetDays * 86400 * 1000;
  return new Date(time).toISOString().slice(0, 10);
}

function jstTime(sec: number | null): string {
  if (!sec) return '—';
  const d = new Date((sec + 9 * 3600) * 1000);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 19)}`;
}

const TONE: Record<string, string> = {
  ok: 'border-ok/30 bg-ok/[0.07] text-ok',
  warn: 'border-warn/30 bg-warn/[0.06] text-warn',
  err: 'border-err/30 bg-err/[0.06] text-err',
};

export function Rtr500DiagnosisPanel({ device, units, onClose }: Props) {
  const [from, setFrom] = useState(jstDate(-2));
  const [to, setTo] = useState(jstDate(0));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Rtr500DiagnosisResponse | null>(null);

  const link = units?.links.find((item) => item.serial === device.serialNumber) ?? null;
  const base = units?.bases.find((item) => item.serial === (link?.baseSerial || device.parents[0]?.serial || '')) ?? null;

  const run = async () => {
    setError(null);
    setBusy(true);
    setResult(null);
    try {
      const response = await api.rtr500Diagnose({ serial: device.serialNumber, from, to });
      setResult(response);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '取得診断を実行できませんでした。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card" aria-label="取得診断">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[10px] font-bold text-accent">診断</span>
          <h2 className="text-[13px] font-bold tracking-tight text-ink">
            取得診断：{device.deviceName}（{device.model}／{device.serialNumber}）
          </h2>
        </div>
        <button type="button" className="btn-ghost h-8 px-2 text-[11.5px]" onClick={onClose}>
          閉じる
        </button>
      </header>

      <div className="space-y-3 px-5 py-4">
        <p className="text-[11.5px] leading-relaxed text-ink-mute">
          Boxへは保存しません。T&amp;D WebStorageのAPIへ問い合わせ、観測データを取得できるかだけを確認します。
          取得件数が0件のときは理由（対象期間にデータなし／API非対応／認証エラー／親機情報不足／データ解析失敗／通信エラー／原因未特定）を表示します。
        </p>

        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label htmlFor="diag-from" className="label">開始日</label>
            <input id="diag-from" type="date" className="input w-[150px] px-2 text-[12px]" value={from} onChange={(event) => setFrom(event.target.value)} />
          </div>
          <div>
            <label htmlFor="diag-to" className="label">終了日</label>
            <input id="diag-to" type="date" className="input w-[150px] px-2 text-[12px]" value={to} onChange={(event) => setTo(event.target.value)} />
          </div>
          <button type="button" className="btn-primary h-9 px-4 text-[12.5px]" onClick={() => void run()} disabled={busy}>
            {busy ? '確認しています…' : '取得診断を実行'}
          </button>
          <span className="self-center text-[11px] text-ink-mute">登録済みの親機：{base ? `${base.name}（${base.model}／${methodLabel(base.method)}）` : '未設定'}</span>
        </div>

        {error && <Notice tone="error" title="取得診断を実行できませんでした">{error}</Notice>}

        {result && (
          <div className="space-y-3">
            <p className={`rounded border px-3 py-2 text-[12px] ${TONE[result.ok ? 'ok' : result.zeroReason === 'no_data_in_period' ? 'warn' : 'err']}`}>
              <span className="font-bold">{result.ok ? '取得成功' : `取得できません（${result.zeroReasonLabel ?? '原因未特定'}）`}</span>
              <span className="ml-2">{result.message}</span>
            </p>
            <dl className="grid gap-x-4 gap-y-2 border-t border-line pt-3 text-[12px] md:grid-cols-[220px_1fr]">
              <dt className="text-ink-mute">1. 親機情報の登録状態</dt>
              <dd className="text-ink-soft">
                {result.base.registered
                  ? `登録済み：${result.base.name ?? ''}（${result.base.model ?? '—'}／${result.base.serial ?? '—'}・${methodLabel(result.base.method)}）`
                  : `未登録または未設定${result.base.serial ? `（親機シリアル ${result.base.serial}）` : '（子機の親機設定が未設定）'}`}
              </dd>
              <dt className="text-ink-mute">2. 子機情報の登録状態</dt>
              <dd className="text-ink-soft">
                {result.child.registered ? '登録済み（親機の関連付けあり）' : '未登録（親機との関連付けなし）'}
                {result.child.model ? `／型式 ${result.child.model}` : ''}
                {result.child.name ? `／WebStorage上の名称 ${result.child.name}` : ''}
              </dd>
              <dt className="text-ink-mute">3. API対応状況</dt>
              <dd className="text-ink-soft">
                <span className="rounded border border-line px-1.5 py-0.5 text-[11px]">{result.api.label}</span>
                {result.api.endpoint && <span className="ml-2 font-mono text-[10.5px] text-ink-mute">{result.api.endpoint}</span>}
                {result.api.reason && <p className="text-[11px] text-warn">{result.api.reason}</p>}
              </dd>
              <dt className="text-ink-mute">4. API接続結果</dt>
              <dd className="text-ink-soft">
                {!result.connection.attempted
                  ? '未実行（API対応外のため問い合わせていません）'
                  : result.connection.ok
                    ? `接続成功（HTTP ${result.connection.httpStatus ?? 200}）`
                    : `接続失敗${result.connection.httpStatus ? `（HTTP ${result.connection.httpStatus}）` : ''}${result.connection.message ? `：${result.connection.message}` : ''}`}
              </dd>
              <dt className="text-ink-mute">5. API応答件数</dt>
              <dd className="num text-ink-soft">{result.rawCount}件</dd>
              <dt className="text-ink-mute">6. データ解析後の件数</dt>
              <dd className="num text-ink-soft">
                {result.parsedCount}件
                {result.channels.length > 0 && <span className="ml-2 text-[11px] text-ink-mute">（{result.channels.join(' / ')}）</span>}
              </dd>
              <dt className="text-ink-mute">7. 最新観測日時</dt>
              <dd className="num text-ink-soft">{result.parsedCount > 0 ? `${jstTime(result.latestAt)}（JST）` : '—'}</dd>
              <dt className="text-ink-mute">8. エラー内容</dt>
              <dd className="text-ink-soft">
                {result.error ?? '—'}
                {result.zeroReasonLabel && <span className="ml-2 rounded border border-line px-1.5 py-0.5 text-[11px]">分類：{result.zeroReasonLabel}</span>}
              </dd>
            </dl>
            <p className="text-[10.5px] text-ink-mute">
              対象期間：{result.from}〜{result.to}／この診断はBoxへの保存を行いません。正常に取得できた機器は、ホームの月次バックアップで保存できます。
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

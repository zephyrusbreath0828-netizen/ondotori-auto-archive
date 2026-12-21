/**
 * v1.5.0: 設定画面
 *   ・Box設定（接続状態・接続/解除・保存先フォルダ・接続テスト・テストCSV保存）
 *   ・自動回収設定（日次自動バックアップの有効/無効・対象機器・実行予定・手動実行・履歴）
 *   ・詳細設定（折りたたみ: API接続診断・エラー詳細・システム情報・バージョン情報・その他の画面へのリンク）
 * 通常の月次バックアップ操作では使わない機能をここに集約している。
 */
import { useState } from 'react';
import type { SessionSetup } from '../types';
import type { TabKey } from '../components/Tabs';
import { Notice } from '../components/Notice';
import { APP_VERSION } from '../components/mobile/MobileHeader';
import { AutoBackupSection, BoxView } from './BoxView';
import { ConnectionTestView } from './ConnectionTestView';
import { DiagnosisView } from './DiagnosisView';
import type { BoxStatusResponse } from '../types';

export function SettingsView({
  onNavigate,
  configured,
  missingEnv,
  envProblems,
  setup,
}: {
  onNavigate: (tab: TabKey) => void;
  configured: boolean;
  missingEnv: string[];
  envProblems: string[];
  setup?: SessionSetup;
}) {
  const [box, setBox] = useState<BoxStatusResponse | null>(null);

  const otherScreens: Array<{ key: TabKey; label: string; note: string }> = [
    { key: 'monitor', label: '観測データ', note: 'おんどとりの最新値・期間データの取得とグラフ（従来のホーム画面）' },
    { key: 'csv', label: '月次CSV出力', note: '期間を指定して観測データをCSVにする' },
    { key: 'monthly', label: '月次データ取得', note: '機器ごとの月次データと欠測の確認' },
    { key: 'archive', label: '月次アーカイブ', note: 'v1.0 の月次アーカイブ（取得履歴の詳細）' },
    { key: 'history', label: '取得履歴（単独画面）', note: 'ホームの「過去の実行履歴」と同じデータ' },
  ];

  return (
    <div className="space-y-5 pb-10">
      <div>
        <h1 className="text-[22px] font-bold leading-tight tracking-tightest text-ink md:text-[24px]">設定</h1>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-mute">
          Boxの接続、自動回収（日次自動バックアップ）、通常は使わない詳細設定をまとめています。
        </p>
      </div>

      {/* CSVの保存方式（v1.6.0） */}
      <section className="card" aria-labelledby="settings-csv-mode">
        <header className="border-b border-line px-4 py-3 md:px-5">
          <h2 id="settings-csv-mode" className="text-[15px] font-bold text-ink">CSVの保存方式（月次CSVへの継続保存）</h2>
          <p className="text-[11.5px] text-ink-mute">v1.6.0 から、Boxには機器別・月別の月次CSVだけを保存します。</p>
        </header>
        <ul className="space-y-1.5 px-4 py-3 text-[12px] leading-relaxed text-ink-soft md:px-5">
          <li>・1機器・1か月につき1つのCSV（<span className="font-mono">グループ名_機器名_yyyymm.csv</span>）を長期保存用の原本として Box に置きます。日次CSVは新しく作りません。</li>
          <li>・日次自動回収（毎日）とホームの「月次バックアップ」は、取得した観測データをその月の月次CSVへ統合し、既存ファイルの新しいバージョンとして保存します。</li>
          <li>・保存後に再取得して件数・観測期間・チェックサムを検証し、一致したときだけ「保存・確認済み」とします。検証に失敗した場合は旧版（更新前の内容）へ戻します。</li>
          <li>・更新前の内容は Box のバージョン履歴に残ります。観測データは削除して作り直さず、取得値が空でも既存の値を消しません（欠測は0として扱いません）。</li>
          <li>・値が訂正された場合は、その月の変更履歴（<span className="font-mono">グループ名_機器名_yyyymm_history.csv</span>）に変更前後を追記します。</li>
          <li>・以前の方式で保存した日次CSVは自動削除しません。保存データ画面の「旧日次CSV」から月次CSVと内容を照合できます。</li>
          <li>・解析用Excelは月次CSVから生成し、1機器・1年につき1ファイル（<span className="font-mono">グループ名_機器名_yyyy.xlsx</span>）です。月次CSVは変更しません。</li>
        </ul>
      </section>

      {/* Box設定 */}
      <section className="space-y-3" aria-labelledby="settings-box">
        <div>
          <h2 id="settings-box" className="text-[15px] font-bold text-ink">Box設定</h2>
          <p className="text-[11.5px] text-ink-mute">Boxの接続状態、バックアップ先フォルダ、接続テスト（テストCSVの保存・検証）です。</p>
        </div>
        <BoxView embedded onStatus={setBox} />
      </section>

      {/* 自動回収設定 */}
      <section className="space-y-3" aria-labelledby="settings-auto">
        <div>
          <h2 id="settings-auto" className="text-[15px] font-bold text-ink">自動回収設定（日次自動バックアップ）</h2>
          <p className="text-[11.5px] leading-relaxed text-ink-mute">
            おんどとり端末の記録が上書きされる前に、T&amp;D WebStorage の観測データを毎日Boxへ回収します（既定は無効）。
            ホームの「月次バックアップ」とは別の処理で、上書き防止のための定期自動回収です。
          </p>
        </div>
        <AutoBackupSection boxConnected={box?.connection.state === 'connected'} folder={box?.connection.folder ?? null} />
      </section>

      {/* 詳細設定（折りたたみ） */}
      <details className="card group">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 md:px-5">
          <span>
            <span className="block text-[13.5px] font-bold text-ink">詳細設定</span>
            <span className="block text-[11px] text-ink-mute">API接続診断・エラー詳細・システム情報・バージョン情報・その他の画面</span>
          </span>
          <svg className="h-4 w-4 shrink-0 text-ink-mute transition group-open:rotate-90" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M7.5 4.5L13 10l-5.5 5.5" />
          </svg>
        </summary>
        <div className="space-y-5 border-t border-line px-4 py-4 md:px-5">
          {missingEnv.length > 0 && (
            <Notice tone="warning" title="T&D API の認証情報が不足しています" meta={missingEnv}>
              <p>Vercel の Environment Variables に登録し、再デプロイしてください。値はこの画面には表示されません。</p>
              {envProblems.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {envProblems.map((problem) => (
                    <li key={problem} className="text-[11.5px] text-ink-soft">
                      {problem}
                    </li>
                  ))}
                </ul>
              )}
            </Notice>
          )}

          <section>
            <h3 className="text-[12.5px] font-bold text-ink">システム情報</h3>
            <dl className="mt-2 grid gap-x-6 gap-y-2 text-[12px] sm:grid-cols-2">
              <div className="flex justify-between gap-3 border-b border-line/60 py-1">
                <dt className="text-ink-mute">バージョン</dt>
                <dd className="font-mono text-ink">{APP_VERSION}</dd>
              </div>
              <div className="flex justify-between gap-3 border-b border-line/60 py-1">
                <dt className="text-ink-mute">ログイン（アクセス制御）</dt>
                <dd className="text-ink">{configured ? '設定済み' : '未設定'}</dd>
              </div>
              <div className="flex justify-between gap-3 border-b border-line/60 py-1">
                <dt className="text-ink-mute">T&amp;D WebStorage API</dt>
                <dd className="text-ink">{missingEnv.length === 0 ? '設定済み' : `不足 ${missingEnv.length}件`}</dd>
              </div>
              <div className="flex justify-between gap-3 border-b border-line/60 py-1">
                <dt className="text-ink-mute">データ保存（クラウド）</dt>
                <dd className="text-ink">{setup?.supabase ? '設定済み' : '未使用（Boxへ直接保存）'}</dd>
              </div>
              <div className="flex justify-between gap-3 border-b border-line/60 py-1">
                <dt className="text-ink-mute">定期実行（Cron）</dt>
                <dd className="text-ink">{setup?.cron ? '設定済み' : '未設定'}</dd>
              </div>
            </dl>
          </section>

          <section>
            <h3 className="text-[12.5px] font-bold text-ink">その他の画面（従来の機能）</h3>
            <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {otherScreens.map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={() => onNavigate(item.key)}
                    className="flex min-h-[48px] w-full items-center justify-between gap-2 rounded border border-line bg-white px-3 py-2 text-left transition hover:border-ink-mute/40"
                  >
                    <span>
                      <span className="block text-[12.5px] font-semibold text-ink">{item.label}</span>
                      <span className="block text-[10.5px] leading-snug text-ink-mute">{item.note}</span>
                    </span>
                    <span className="shrink-0 text-[11px] font-semibold text-accent">開く</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="text-[12.5px] font-bold text-ink">API接続診断（接続テスト）</h3>
            <div className="mt-2">
              <ConnectionTestView onNavigate={onNavigate} />
            </div>
          </section>

          <section>
            <h3 className="text-[12.5px] font-bold text-ink">機器状態の一括診断</h3>
            <div className="mt-2">
              <DiagnosisView />
            </div>
          </section>
        </div>
      </details>
    </div>
  );
}

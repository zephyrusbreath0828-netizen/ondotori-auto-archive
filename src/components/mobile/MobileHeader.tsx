import { useEffect, useRef, useState } from 'react';
import type { TabKey } from '../Tabs';

/**
 * v1.1.5 モバイル版ヘッダー（md 未満のみ表示）
 *
 * 左: OAAアイコン / アプリ名 / バージョン、右: ハンバーガーメニュー。
 * v1.3.0: ナビゲーションは「ホーム / 機器管理 / 取得履歴 / BOX」の4つ。Box接続・バックアップは BOX 画面に集約。
 * 月次CSV・月次データ取得・アーカイブ・接続テストは、ホームのデバイス選択後の操作パネルから開く
 * （ヘッダーの独立メニューとしては復活させない）。
 */

const NAV: Array<{ key: TabKey; label: string }> = [
  { key: 'home', label: 'ホーム' },
  { key: 'devices', label: '機器管理' },
  { key: 'data', label: '保存データ' },
  { key: 'settings', label: '設定' },
];

/** ホーム配下の画面を開いているとき、どのメニューを強調するか */
const PARENT: Partial<Record<TabKey, TabKey>> = {
  data: 'data',
  csv: 'data',
  monthly: 'data',
  archive: 'data',
  settings: 'settings',
  box: 'settings',
  diagnosis: 'settings',
  test: 'settings',
  devices: 'devices',
  monitor: 'devices',
};

export const APP_VERSION = 'v1.6.0';

export function MobileHeader({
  tab,
  onNavigate,
  onLogout,
}: {
  tab: TabKey;
  onNavigate: (tab: TabKey) => void;
  onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  /* ホーム配下の画面（月次CSV など）を開いているときは「ホーム」を強調する */
  const activeKey: TabKey = NAV.some((item) => item.key === tab) ? tab : PARENT[tab] ?? 'home';

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const timer = window.setTimeout(() => {
      panelRef.current?.querySelector<HTMLElement>('button')?.focus();
    }, 30);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(timer);
    };
  }, [open]);

  const select = (next: TabKey) => {
    setOpen(false);
    onNavigate(next);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-white/95 backdrop-blur md:hidden">
      <div className="flex h-14 items-center gap-2.5 px-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-ink font-mono text-[10px] font-bold tracking-wider text-white">
          OAA
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-bold leading-tight tracking-tightest text-ink">Ondotori Auto Archive</p>
          <p className="truncate font-mono text-[10px] uppercase tracking-[0.16em] text-ink-mute">{APP_VERSION}</p>
        </div>
        <button
          ref={buttonRef}
          type="button"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-line bg-white text-ink"
          aria-label={open ? 'メニューを閉じる' : 'メニューを開く'}
          aria-expanded={open}
          aria-controls="mobile-nav"
          onClick={() => setOpen((current) => !current)}
        >
          <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            {open ? (
              <>
                <path d="M5 5l10 10" />
                <path d="M15 5L5 15" />
              </>
            ) : (
              <>
                <path d="M3 5.5h14" />
                <path d="M3 10h14" />
                <path d="M3 14.5h14" />
              </>
            )}
          </svg>
        </button>
      </div>

      {open && (
        <>
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className="fixed inset-0 top-14 z-30 cursor-default bg-ink/40"
            onClick={() => setOpen(false)}
          />
          <div
            ref={panelRef}
            id="mobile-nav"
            className="absolute inset-x-0 top-full z-40 border-b border-line bg-white shadow-card"
          >
            <nav aria-label="メインメニュー">
              <ul>
                {NAV.map((item) => {
                  const isActive = item.key === activeKey;
                  return (
                    <li key={item.key} className="border-b border-line/70">
                      <button
                        type="button"
                        onClick={() => select(item.key)}
                        aria-current={isActive ? 'page' : undefined}
                        className={`flex min-h-[52px] w-full items-center justify-between px-4 text-[15px] font-semibold ${
                          isActive ? 'text-accent' : 'text-ink'
                        }`}
                      >
                        {item.label}
                        {isActive && (
                          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-accent">表示中</span>
                        )}
                      </button>
                    </li>
                  );
                })}
                <li className="border-b border-line/70">
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onLogout();
                    }}
                    className="flex min-h-[52px] w-full items-center px-4 text-[15px] text-ink-soft"
                  >
                    ログアウト
                  </button>
                </li>
              </ul>
            </nav>
            <p className="px-4 py-3 text-[10.5px] leading-relaxed text-ink-mute">
              ホームでは対象月と機器を選んで月次バックアップを実行します。Boxの接続・自動回収・詳細設定は「設定」、保存済みのCSVとExcelは「保存データ」から開きます。
            </p>
          </div>
        </>
      )}
    </header>
  );
}

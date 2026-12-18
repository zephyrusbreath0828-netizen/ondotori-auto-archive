export type TabKey = 'home' | 'diagnosis' | 'test' | 'csv' | 'monthly' | 'archive' | 'devices' | 'history' | 'box';

/**
 * v1.1.5 ヘッダーメニュー（PC版）
 *
 * v1.3.0: ヘッダーに出すのは「ホーム / 機器管理 / 取得履歴 / BOX」の4画面。
 * 月次CSV出力・月次データ取得・月次アーカイブ・接続テストはホーム画面の操作パネルから開く
 * （画面と処理は残しており、ホーム配下の画面として表示する）。
 */
const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'home', label: 'ホーム' },
  { key: 'devices', label: '機器管理' },
  { key: 'history', label: '取得履歴' },
  { key: 'box', label: 'BOX' },
];

/** ヘッダーに表示しない（ホーム配下の）画面名 */
export const TAB_LABEL: Record<TabKey, string> = {
  home: 'ホーム',
  devices: '機器管理',
  history: '取得履歴',
  diagnosis: '診断',
  csv: '月次CSV出力',
  monthly: '月次データ取得',
  archive: '月次アーカイブ',
  test: '接続テスト（詳細診断）',
  box: 'BOX',
};

export function Tabs({ active, onChange }: { active: TabKey; onChange: (tab: TabKey) => void }) {
  const onHomeChild = active !== 'home' && !TABS.some((tab) => tab.key === active);
  return (
    <nav className="-mx-1 flex items-center gap-0.5 overflow-x-auto">
      {TABS.map((tab) => {
        const isActive = tab.key === active || (onHomeChild && tab.key === 'home');
        return (
          <button
            key={tab.key}
            type="button"
            onClick={() => onChange(tab.key)}
            aria-current={tab.key === active ? 'page' : undefined}
            className={`shrink-0 border-b-2 px-3 py-2 text-[12.5px] font-semibold transition ${
              tab.key === active
                ? 'border-accent text-accent'
                : isActive
                  ? 'border-line text-ink'
                  : 'border-transparent text-ink-mute hover:border-line hover:text-ink-soft'
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </nav>
  );
}

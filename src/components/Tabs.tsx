export type TabKey = 'home' | 'diagnosis' | 'test' | 'csv' | 'monthly' | 'archive' | 'devices' | 'history';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'home', label: 'ホーム' },
  { key: 'diagnosis', label: '診断' },
  { key: 'csv', label: '月次CSV出力' },
  { key: 'monthly', label: '月次データ取得' },
  { key: 'archive', label: '月次アーカイブ' },
  { key: 'devices', label: '機器管理' },
  { key: 'history', label: '取得履歴' },
  { key: 'test', label: '接続テスト' },
];

export function Tabs({ active, onChange }: { active: TabKey; onChange: (tab: TabKey) => void }) {
  return (
    <nav className="-mx-1 flex items-center gap-0.5 overflow-x-auto">
      {TABS.map((tab) => {
        const isActive = tab.key === active;
        return (
          <button
            key={tab.key}
            type="button"
            onClick={() => onChange(tab.key)}
            aria-current={isActive ? 'page' : undefined}
            className={`shrink-0 border-b-2 px-3 py-2 text-[12.5px] font-semibold transition ${
              isActive
                ? 'border-accent text-accent'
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

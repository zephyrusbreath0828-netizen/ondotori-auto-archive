/**
 * v1.5.0 ヘッダーメニュー（PC版）
 *
 * ヘッダーは「ホーム / 機器管理 / 保存データ / 設定」の4画面。
 * それ以外の画面（観測データ・月次CSV出力・月次データ取得・月次アーカイブ・取得履歴・接続診断）は
 * ホーム配下の画面として残しており、保存データ・設定・ホームの各画面から開ける。
 * 取得履歴は独立したメニューから外し、ホームの「過去の実行履歴」に統合した。
 */
export type TabKey =
  | 'home'
  | 'monitor'
  | 'diagnosis'
  | 'test'
  | 'csv'
  | 'monthly'
  | 'archive'
  | 'devices'
  | 'history'
  | 'data'
  | 'settings'
  | 'box';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'home', label: 'ホーム' },
  { key: 'devices', label: '機器管理' },
  { key: 'data', label: '保存データ' },
  { key: 'settings', label: '設定' },
];

/** ヘッダーに表示する画面（＝ホーム配下ではない画面） */
export const HEADER_KEYS: TabKey[] = TABS.map((tab) => tab.key);

/** ヘッダーに表示しない（ホーム配下の）画面名 */
export const TAB_LABEL: Record<TabKey, string> = {
  home: 'ホーム（月次バックアップ）',
  monitor: '観測データ',
  devices: '機器管理',
  data: '保存データ',
  settings: '設定',
  history: '取得履歴',
  diagnosis: '接続診断',
  csv: '月次CSV出力',
  monthly: '月次データ取得',
  archive: '月次アーカイブ',
  test: '接続テスト（詳細診断）',
  box: '設定',
};

export function Tabs({ active, onChange }: { active: TabKey; onChange: (tab: TabKey) => void }) {
  const onHomeChild = !HEADER_KEYS.includes(active);
  return (
    <nav className="-mx-1 flex items-center gap-0.5 overflow-x-auto" aria-label="メインメニュー">
      {TABS.map((tab) => {
        const isActive = tab.key === active || (onHomeChild && tab.key === 'home');
        return (
          <button
            key={tab.key}
            type="button"
            onClick={() => onChange(tab.key)}
            aria-current={tab.key === active ? 'page' : undefined}
            className={`shrink-0 border-b-2 px-3.5 py-2 text-[13px] font-semibold transition ${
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

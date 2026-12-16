/**
 * v1.1.5 モバイル版の選択デバイス操作バー（画面下部に固定）
 *
 * 1台以上選択されているときだけ表示する。セーフエリアを考慮し、
 * スマートフォンのシステム操作領域と重ならないようにする。
 * 月次CSVは「選択した機器だけ」を対象に、既存の取得設定画面へ引き継ぐ。
 */
export function MobileSelectionBar({
  selectedCount,
  workCount,
  onOpenCsv,
  onClear,
}: {
  selectedCount: number;
  /** 月次CSVの対象になる台数（親機・無効を除く） */
  workCount: number;
  onOpenCsv: () => void;
  onClear: () => void;
}) {
  if (selectedCount === 0) return null;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 px-3 pt-2 backdrop-blur md:hidden"
      style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 8px)' }}
    >
      <div className="flex items-center gap-2.5">
        <div className="min-w-0">
          <p className="text-[13px] font-bold text-ink">
            <span className="num">{selectedCount}</span>台選択中
          </p>
          <p className="text-[10.5px] leading-tight text-ink-mute">
            {workCount > 0 ? `CSV対象 ${workCount}台` : 'CSV対象なし（親機・無効）'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClear}
          className="ml-auto flex h-11 shrink-0 items-center rounded-lg px-2.5 text-[12px] font-semibold text-ink-soft"
        >
          解除
        </button>
        <button
          type="button"
          className="btn-primary h-11 min-w-0 flex-1 text-[14px]"
          disabled={workCount === 0}
          onClick={onOpenCsv}
        >
          月次CSVを取得
        </button>
      </div>
    </div>
  );
}

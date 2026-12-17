import { useEffect, useRef, useState } from 'react';
import type { DataFilter, HealthFilter, HomeFilterState, SelectionFilter } from '../../lib/deviceFilter';
import {
  DATA_FILTERS,
  DEFAULT_FILTERS,
  HEALTH_FILTERS,
  SELECTION_FILTERS,
} from '../../lib/deviceFilter';
import { SERIES } from '../../lib/models';

/**
 * v1.1.5 モバイル版のフィルターパネル（Bottom Sheet）
 *
 * - 画面下部から表示し、背景を半透明の暗色で覆う
 * - 上部に閉じるボタン、背景タップ・Escキーでも閉じる
 * - パネル内は縦スクロール可、スマートフォンのセーフエリアに対応
 * - 条件は「適用」を押したときだけ反映する（条件変更でAPIは呼ばない）
 */

interface Props {
  open: boolean;
  filters: HomeFilterState;
  seriesCounts: Record<string, number>;
  dataCounts: Record<DataFilter, number>;
  healthCounts: Record<HealthFilter, number>;
  selectionCounts: Record<SelectionFilter, number>;
  hiddenCount: number;
  onApply: (next: HomeFilterState) => void;
  onClose: () => void;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function RadioGroup<T extends string>({
  legend,
  name,
  value,
  options,
  counts,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: ReadonlyArray<{ key: T; label: string }>;
  counts: Record<string, number>;
  onChange: (next: T) => void;
}) {
  return (
    <fieldset>
      <legend className="text-[13px] font-bold text-ink">{legend}</legend>
      <div className="mt-1.5 divide-y divide-line overflow-hidden rounded-lg border border-line">
        {options.map((option) => (
          <label
            key={option.key}
            className="flex min-h-[44px] cursor-pointer items-center gap-2.5 px-3 text-[14px] text-ink"
          >
            <input
              type="radio"
              name={name}
              value={option.key}
              checked={value === option.key}
              onChange={() => onChange(option.key)}
              className="h-4 w-4 shrink-0 accent-accent"
            />
            <span className="flex-1">{option.label}</span>
            <span className="num text-[12px] text-ink-mute">{counts[option.key] ?? 0}台</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function MobileFilterSheet({
  open,
  filters,
  seriesCounts,
  dataCounts,
  healthCounts,
  selectionCounts,
  hiddenCount,
  onApply,
  onClose,
}: Props) {
  const [draft, setDraft] = useState<HomeFilterState>(filters);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  /* 開いたときに現在の条件を複製する（「適用」を押すまで反映しない） */
  useEffect(() => {
    if (open) setDraft(filters);
  }, [open, filters]);

  /* 背景スクロールの停止 */
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  /* Escで閉じる・Tabのフォーカスをパネル内に保つ */
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (item) => item.offsetParent !== null,
      );
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const timer = window.setTimeout(() => closeRef.current?.focus(), 40);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.clearTimeout(timer);
    };
  }, [open, onClose]);

  if (!open) return null;

  const seriesOptions = [
    { key: 'all' as const, label: 'すべて' },
    ...SERIES.map((item) => ({ key: item.id, label: item.label })),
  ];

  return (
    <div className="fixed inset-0 z-50 md:hidden">
      <button
        type="button"
        tabIndex={-1}
        aria-label="フィルターを閉じる"
        className="absolute inset-0 cursor-default bg-ink/45"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="filter-sheet-title"
        className="absolute inset-x-0 bottom-0 flex max-h-[88vh] flex-col rounded-t-2xl bg-white shadow-2xl"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <h2 id="filter-sheet-title" className="text-[15px] font-bold tracking-tight text-ink">
            絞り込み
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="flex h-11 w-11 items-center justify-center rounded-lg text-ink-soft"
            aria-label="フィルターを閉じる"
            onClick={onClose}
          >
            <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <path d="M5 5l10 10" />
              <path d="M15 5L5 15" />
            </svg>
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
          <RadioGroup
            legend="シリーズ"
            name="filter-series"
            value={draft.series}
            options={seriesOptions}
            counts={seriesCounts}
            onChange={(next) => setDraft({ ...draft, series: next })}
          />
          <RadioGroup
            legend="通信状態"
            name="filter-health"
            value={draft.health}
            options={HEALTH_FILTERS}
            counts={healthCounts}
            onChange={(next) => setDraft({ ...draft, health: next })}
          />
          <RadioGroup
            legend="データ取得可否"
            name="filter-data"
            value={draft.data}
            options={DATA_FILTERS}
            counts={dataCounts}
            onChange={(next) => setDraft({ ...draft, data: next })}
          />
          <RadioGroup
            legend="選択状態"
            name="filter-selection"
            value={draft.selection}
            options={SELECTION_FILTERS}
            counts={selectionCounts}
            onChange={(next) => setDraft({ ...draft, selection: next })}
          />

          <div>
            <p className="text-[13px] font-bold text-ink">非表示機器</p>
            <button
              type="button"
              role="switch"
              aria-checked={draft.showHidden}
              onClick={() => setDraft({ ...draft, showHidden: !draft.showHidden })}
              className="mt-1.5 flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg border border-line px-3 text-left text-[14px] text-ink"
            >
              <span>
                非表示機器も表示
                <span className="mt-0.5 block text-[11px] text-ink-mute">通常非表示の機器 {hiddenCount} 台を含めます</span>
              </span>
              <span
                aria-hidden="true"
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                  draft.showHidden ? 'bg-accent' : 'bg-line'
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                    draft.showHidden ? 'left-[22px]' : 'left-0.5'
                  }`}
                />
              </span>
            </button>
          </div>

          <p className="text-[10.5px] leading-relaxed text-ink-mute">
            条件は「適用」を押したときだけ反映します。条件を変えてもAPIは呼びません。
            未診断の機器は「未診断」として表示し、取得不可とは判定しません。
          </p>
        </div>

        <div className="border-t border-line px-4 py-3">
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-secondary h-11 flex-1 text-[14px]"
              onClick={() => setDraft({ ...DEFAULT_FILTERS, search: draft.search })}
            >
              リセット
            </button>
            <button
              type="button"
              className="btn-primary h-11 flex-[1.4] text-[14px]"
              onClick={() =>
                onApply({
                  ...filters,
                  series: draft.series,
                  data: draft.data,
                  health: draft.health,
                  selection: draft.selection,
                  showHidden: draft.showHidden,
                })
              }
            >
              適用
            </button>
          </div>
          {draft.search.trim() !== '' && (
            <p className="mt-1.5 text-[10.5px] text-ink-mute">検索欄の文字（「{draft.search.trim()}」）はそのまま残ります。</p>
          )}
        </div>
      </div>
    </div>
  );
}

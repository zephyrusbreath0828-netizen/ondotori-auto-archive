/**
 * 機種カタログ（v1.1.1）
 *
 * 今回の月次CSV取得対象は TR-71wb のみ。
 * 他の機種は「将来追加予定」として一覧に保持するだけで、取得対象には自動追加しない。
 * 機種ごとに測定項目・APIのデータ構造が異なるため、対応を検証してから supported を true にする。
 */

export interface ModelSpec {
  id: string;
  label: string;
  /** true = 現在の月次CSV取得に対応 */
  supported: boolean;
  channels: number;
  note: string;
}

export const MODELS: ModelSpec[] = [
  { id: 'TR-71wb', label: 'TR-71wb', supported: true, channels: 2, note: '温度2ch（今回の取得対象）' },
  { id: 'TR-71nw', label: 'TR-71nw', supported: false, channels: 2, note: '未対応（追加予定・検証前）' },
  { id: 'TR-72wb', label: 'TR-72wb', supported: false, channels: 2, note: '未対応（追加予定・検証前）' },
  { id: 'RTR502B', label: 'RTR502B', supported: false, channels: 2, note: '未対応（追加予定・検証前）' },
  { id: 'RTR503B', label: 'RTR503B', supported: false, channels: 2, note: '未対応（追加予定・検証前）' },
  { id: 'RTR-576', label: 'RTR-576', supported: false, channels: 2, note: '未対応（追加予定・検証前）' },
];

export const DEFAULT_MODEL = 'TR-71wb';

export const SUPPORTED_MODELS: string[] = MODELS.filter((model) => model.supported).map((model) => model.id);

export function isSupportedModel(model: string | null | undefined): boolean {
  if (!model) return false;
  return SUPPORTED_MODELS.includes(model.trim());
}

export function modelNote(model: string): string {
  const found = MODELS.find((item) => item.id === model);
  return found ? found.note : '一覧にない機種です（取得対象外）';
}

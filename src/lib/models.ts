/**
 * 機種カタログ（v1.1.1）
 *
 * 「機器登録への対応」と「観測データ取得への対応」を分けて管理する。
 * - すべての機種を登録・選択できる（registerable は将来の除外用に保持）
 * - 観測データ（月次CSV）を取得できるのは、公式APIのデータ取得対象機種に
 *   記載があるものだけ（data: 'supported'）。
 *
 * 公式仕様（2026-12 時点）:
 *   /v1/devices/data         対象: TR7A2/7A, TR-7nw/wb/wf, TR4A, TR32B
 *   /v1/devices/latest-data  対象: 同上
 *   /v1/devices/current      対象: 上記 + RTR500Bシリーズ, RTR-500シリーズ
 *   https://ondotori.webstorage.jp/docs/api/reference/devices_data.html
 *
 * したがって RTR500B／RTR-500 シリーズは「一覧・現在値」は取得できるが、
 * 履歴データ（/devices/data）の対象外のため月次CSVは作成しない。
 * 実機での取得は未検証。検証できた機種だけ data を 'supported' に変更する。
 *
 * ここは DOM に依存しない純粋データのみ（サーバー側からも import する）。
 */

export type SeriesId = 'tr7' | 'rtr500b' | 'rtr500' | 'other';

export interface SeriesSpec {
  id: SeriesId;
  label: string;
}

/** 表示順・分類（この順で画面に並べる） */
export const SERIES: SeriesSpec[] = [
  { id: 'tr7', label: 'TR7シリーズ' },
  { id: 'rtr500b', label: 'RTR500Bシリーズ' },
  { id: 'rtr500', label: 'RTR-500シリーズ' },
  { id: 'other', label: 'その他（未分類）' },
];

export function seriesLabel(id: SeriesId | string | null | undefined): string {
  const found = SERIES.find((item) => item.id === id);
  return found ? found.label : 'その他';
}

export type DeviceRole = 'logger' | 'base';

/** 観測データ（履歴）取得の可否 */
export type DataCapability = 'supported' | 'unsupported';

export interface ChannelSpec {
  key: string;
  /** 既定の表示名（画面で編集できる。API応答があればそちらを優先） */
  label: string;
  unit: string;
}

export interface ModelSpec {
  /** 型番（APIの model 表記に合わせる） */
  id: string;
  label: string;
  series: SeriesId;
  /** base = 親機（計測チャンネルを持たない） */
  role: DeviceRole;
  /** 機器登録に対応するか */
  registerable: boolean;
  data: DataCapability;
  dataNote: string;
  /** 既定の測定項目。API応答の channel[] が優先 */
  channels: ChannelSpec[];
}

const TR7_NOTE = '公式APIのデータ取得対象機種（/devices/data の対象一覧に記載）。実機での取得は未検証。';
const RTR_NOTE =
  '現在値（/devices/current）のみ対応。履歴データ（/devices/data）の対象機種に記載がないため月次CSVは作成しません。';

const temp = (): ChannelSpec => ({ key: 'ch1', label: '温度', unit: '℃' });

export const MODELS: ModelSpec[] = [
  /* ===== TR7シリーズ ===== */
  {
    id: 'TR-71wb',
    label: 'TR-71wb',
    series: 'tr7',
    role: 'logger',
    registerable: true,
    data: 'supported',
    dataNote: TR7_NOTE,
    channels: [
      { key: 'ch1', label: '温度', unit: '℃' },
      { key: 'ch2', label: '温度', unit: '℃' },
    ],
  },
  {
    id: 'TR-71nw',
    label: 'TR-71nw',
    series: 'tr7',
    role: 'logger',
    registerable: true,
    data: 'supported',
    dataNote: TR7_NOTE,
    channels: [
      { key: 'ch1', label: '温度', unit: '℃' },
      { key: 'ch2', label: '温度', unit: '℃' },
    ],
  },
  {
    id: 'TR-72wb',
    label: 'TR-72wb',
    series: 'tr7',
    role: 'logger',
    registerable: true,
    data: 'supported',
    dataNote: TR7_NOTE,
    channels: [
      { key: 'ch1', label: '温度', unit: '℃' },
      { key: 'ch2', label: '湿度', unit: '%' },
    ],
  },

  /* ===== RTR500Bシリーズ ===== */
  {
    id: 'RTR500BM',
    label: 'RTR500BM（親機）',
    series: 'rtr500b',
    role: 'base',
    registerable: true,
    data: 'unsupported',
    dataNote: '親機（ベースユニット）。計測チャンネルを持たないため、子機の状態を確認してください。',
    channels: [],
  },
  {
    id: 'RTR500BW',
    label: 'RTR500BW（親機）',
    series: 'rtr500b',
    role: 'base',
    registerable: true,
    data: 'unsupported',
    dataNote: '親機（ベースユニット）。計測チャンネルを持たないため、子機の状態を確認してください。',
    channels: [],
  },
  {
    id: 'RTR502B',
    label: 'RTR502B',
    series: 'rtr500b',
    role: 'logger',
    registerable: true,
    data: 'unsupported',
    dataNote: RTR_NOTE,
    channels: [temp()],
  },
  {
    id: 'RTR503B',
    label: 'RTR503B',
    series: 'rtr500b',
    role: 'logger',
    registerable: true,
    data: 'unsupported',
    dataNote: RTR_NOTE,
    channels: [
      { key: 'ch1', label: '温度', unit: '℃' },
      { key: 'ch2', label: '湿度', unit: '%' },
    ],
  },

  /* ===== RTR-500シリーズ ===== */
  {
    id: 'RTR-576',
    label: 'RTR-576',
    series: 'rtr500',
    role: 'logger',
    registerable: true,
    data: 'unsupported',
    dataNote: RTR_NOTE,
    channels: [
      { key: 'ch1', label: 'CO₂濃度', unit: 'ppm' },
      { key: 'ch2', label: '温度', unit: '℃' },
      { key: 'ch3', label: '湿度', unit: '%' },
    ],
  },
  {
    id: 'RTR-574',
    label: 'RTR-574',
    series: 'rtr500',
    role: 'logger',
    registerable: true,
    data: 'unsupported',
    dataNote: `${RTR_NOTE} 測定項目は公式APIの応答（channel[]）に従い、表示名は画面で編集できます。`,
    channels: [
      { key: 'ch1', label: '照度', unit: 'lx' },
      { key: 'ch2', label: '紫外線', unit: 'mW/m²' },
    ],
  },
];

export const DEFAULT_MODEL = 'TR-71wb';

/** 型番の表記ゆれ（ハイフン・大小・空白）を吸収した比較キー */
function modelKey(value: string): string {
  return value.replace(/[\s\-_]/g, '').toUpperCase();
}

/** APIの model 表記からカタログを引く（見つからなければ null） */
export function findModel(model: string | null | undefined): ModelSpec | null {
  if (!model) return null;
  const key = modelKey(model);
  return MODELS.find((item) => modelKey(item.id) === key || modelKey(item.label) === key) ?? null;
}

export function seriesOf(model: string | null | undefined): SeriesId {
  return findModel(model)?.series ?? 'other';
}

export function roleOf(model: string | null | undefined): DeviceRole {
  return findModel(model)?.role ?? 'logger';
}

/** 履歴データ（月次CSV）を取得できる機種か */
export function isDataSupported(model: string | null | undefined): boolean {
  return findModel(model)?.data === 'supported';
}

export function dataNoteOf(model: string): string {
  return findModel(model)?.dataNote ?? '一覧にない機種です（取得可否は未確認）。';
}

export function defaultChannelsFor(model: string): ChannelSpec[] {
  const spec = findModel(model);
  if (spec) return spec.channels;
  return [{ key: 'ch1', label: 'CH1', unit: '' }];
}

/** 画面のセレクト用（シリーズ順） */
export function modelsBySeries(): Array<{ id: SeriesId; label: string; models: ModelSpec[] }> {
  return SERIES.map((series) => ({
    id: series.id,
    label: series.label,
    models: MODELS.filter((model) => model.series === series.id),
  }));
}

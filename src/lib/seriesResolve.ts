/**
 * v1.1.2 シリーズ所属の判定（ブラウザ側の純粋ロジック）
 *
 * RTR シリーズは、子機の型番だけでは RTR500B と RTR-500 を区別できない
 * （RTR502B / RTR503B / RTR-576 / RTR-574 が両方の一覧に登場する）。
 * そこで「親機（ベースユニット）の型番」を優先して所属を決める。
 *
 *   1. 親機の型番（parents[].model、無ければ同じシリアルの登録機器の型番）
 *   2. 親機の型番が WebStorage 上でしか分からない場合は、登録情報の型番
 *   3. どちらも不明な場合のみ、機種カタログの分類にフォールバックする
 *
 * フォールバックした場合は画面に「親機未設定」と表示し、
 * 親機が判明した時点（機器一覧の更新）で分類が確定する。
 */

import type { MonthlyDevice } from '../types';
import { SERIES, findModel, seriesOf, type SeriesId } from './models';

/**
 * 親機（ベースユニット）の型番からシリーズを判定する。
 * RTR500B（RTR500BM / RTR500BW など）と RTR-500（RTR-500 / RTR-500B など）を区別する。
 */
export function seriesOfBaseModel(model: string | null | undefined): SeriesId {
  const text = (model ?? '').trim();
  if (!text) return 'other';

  const spec = findModel(text);
  if (spec && spec.role === 'base' && spec.series !== 'other') return spec.series;

  // 型番の書き分けで系列を判定する（RTR500Bシリーズはハイフンなし、RTR-500シリーズはハイフンあり）
  const compact = text.replace(/[\s_]/g, '').toUpperCase();
  if (/^RTR-500/.test(compact)) return 'rtr500';
  if (/^RTR500/.test(compact)) return 'rtr500b';
  return spec?.series ?? 'other';
}

/** 機器1台のシリーズ所属（親機の型番を優先し、子機の型番では推測しない） */
export function effectiveSeries(device: MonthlyDevice, all: MonthlyDevice[]): SeriesId {
  if (device.role === 'base') {
    const own = seriesOf(device.model);
    return own !== 'other' ? own : seriesOfBaseModel(device.model);
  }

  const bySerial = new Map(all.map((item) => [item.serialNumber, item]));
  for (const parent of device.parents) {
    const parentModel = parent.model?.trim() || bySerial.get(parent.serial)?.model || '';
    const series = seriesOfBaseModel(parentModel);
    if (series !== 'other') return series;
  }

  return device.series !== 'other' ? device.series : seriesOf(device.model);
}

/** 親機が判明しているか（画面で「親機未設定」を示すために使う） */
export function hasKnownParent(device: MonthlyDevice, all: MonthlyDevice[]): boolean {
  if (device.role === 'base') return true;
  const bySerial = new Map(all.map((item) => [item.serialNumber, item]));
  return device.parents.some((parent) => {
    const parentModel = parent.model?.trim() || bySerial.get(parent.serial)?.model || '';
    return seriesOfBaseModel(parentModel) !== 'other';
  });
}

/** シリーズ順にグループ化する（空のシリーズは含めない） */
export function groupDevicesBySeries(
  devices: MonthlyDevice[],
): Array<{ id: SeriesId; label: string; devices: MonthlyDevice[] }> {
  const annotated = devices.map((device) => ({ device, series: effectiveSeries(device, devices) }));
  return SERIES.map((series) => ({
    id: series.id,
    label: series.label,
    devices: annotated.filter((item) => item.series === series.id).map((item) => item.device),
  })).filter((group) => group.devices.length > 0);
}

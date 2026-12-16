/**
 * v1.1.2 任意期間の観測データ取得（ホーム画面用）
 *
 * 既存の /api/monthly/chunk（T&D API の /devices/data をサーバー側で呼ぶ）を
 * そのまま使い、7日以下の区間に分割して取得する。新しいAPIは追加しない。
 *
 * - 分割・重複除去・欠測判定は月次CSVと同じ関数（planChunks / mergeMonthlyPoints）を使う
 * - 描画用の間引きは行わない（グラフ側で間引く）。CSV出力用の元データは全件保持する
 */

import { api } from './api';
import { mergeMonthlyPoints, planChunks, type MergeOutcome, type MonthlyPoint } from './monthlyChunks';

export interface PeriodFetchInput {
  serial: string;
  from: number;
  to: number;
  /** 記録間隔（秒）。null = 未設定（欠測を算定しない） */
  intervalSeconds: number | null;
  onProgress?: (done: number, total: number) => void;
}

export interface PeriodFetchResult {
  points: MonthlyPoint[];
  merge: MergeOutcome;
  chunks: number;
  /** API件数上限により途中終了した区間の数 */
  truncatedChunks: number;
  from: number;
  to: number;
}

export async function fetchPeriodPoints(input: PeriodFetchInput): Promise<PeriodFetchResult> {
  const plans = planChunks(input.from, input.to);
  const collected: MonthlyPoint[] = [];
  let truncatedChunks = 0;

  for (const plan of plans) {
    input.onProgress?.(plan.index, plans.length);
    const response = await api.monthlyChunk({ serial: input.serial, from: plan.from, to: plan.to });
    if (!response.complete) truncatedChunks += 1;
    for (const row of response.rows) collected.push({ t: row.t, values: row.values });
  }
  input.onProgress?.(plans.length, plans.length);

  const merge = mergeMonthlyPoints(collected, input.from, input.to, input.intervalSeconds);
  return {
    points: merge.points,
    merge,
    chunks: plans.length,
    truncatedChunks,
    from: input.from,
    to: input.to,
  };
}

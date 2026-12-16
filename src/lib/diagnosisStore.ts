/**
 * v1.1.3 診断結果の保存先（ブラウザのみ・データベース不使用）
 *
 * 保存するのは「シリアル番号・最終診断日時・診断結果・エラー種別」だけ。
 * APIキー・ログインID・パスワード・セッションCookieは保存しない。
 *
 * キー: ondotori.diagnosis.v1
 * 保存内容は前回診断結果であり、現在の通信状態ではない（画面で明示する）。
 */

import type {
  DeviceHealth,
  DiagnosisApiState,
  DiagnosisDataState,
  DiagnosisDetail,
  DiagnosisRecord,
} from '../types';

const STORAGE_KEY = 'ondotori.diagnosis.v1';
const MAX_RECORDS = 200;

const API_STATES: DiagnosisApiState[] = ['ok', 'fail', 'unknown'];
const DATA_STATES: DiagnosisDataState[] = ['ok', 'past', 'none', 'fail', 'unsupported', 'unknown'];
const HEALTH_STATES: DeviceHealth[] = ['normal', 'delayed', 'error', 'stopped', 'unknown'];

let snapshot: Record<string, DiagnosisRecord> = {};
let loaded = false;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function oneOf<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  return typeof value === 'string' && (allowed as string[]).includes(value) ? (value as T) : fallback;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function normaliseDetail(raw: unknown): DiagnosisDetail | null {
  if (!isRecord(raw)) return null;
  return {
    found: raw.found === true,
    currentAt: numberOrNull(raw.currentAt),
    recordAt: numberOrNull(raw.recordAt),
    recordCount: numberOrNull(raw.recordCount),
    battery: stringOrNull(raw.battery),
    intervalSeconds: numberOrNull(raw.intervalSeconds),
    intervalBasis:
      raw.intervalBasis === 'setting' || raw.intervalBasis === 'estimated' || raw.intervalBasis === 'none'
        ? raw.intervalBasis
        : 'none',
    lastValues: Array.isArray(raw.lastValues)
      ? raw.lastValues.map((value) => (typeof value === 'string' ? value : null))
      : [],
    recordSupported: raw.recordSupported === true,
  };
}

function normaliseRecord(raw: unknown): DiagnosisRecord | null {
  if (!isRecord(raw)) return null;
  const serial = typeof raw.serial === 'string' ? raw.serial.trim().toUpperCase() : '';
  if (!/^[0-9A-Z]{8}$/.test(serial)) return null;
  const lastDiagnosedAt = numberOrNull(raw.lastDiagnosedAt);
  if (lastDiagnosedAt === null) return null;

  return {
    serial,
    lastDiagnosedAt,
    api: oneOf(raw.api, API_STATES, 'unknown'),
    health: oneOf(raw.health, HEALTH_STATES, 'unknown'),
    data: oneOf(raw.data, DATA_STATES, 'unknown'),
    errorKind: stringOrNull(raw.errorKind),
    errorMessage: stringOrNull(raw.errorMessage),
    healthReason: typeof raw.healthReason === 'string' ? raw.healthReason : '',
    dataMessage: typeof raw.dataMessage === 'string' ? raw.dataMessage : '',
    detail: normaliseDetail(raw.detail),
  };
}

function parse(text: string | null): Record<string, DiagnosisRecord> {
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    const source = isRecord(parsed) && isRecord(parsed.records) ? parsed.records : parsed;
    if (!isRecord(source)) return {};
    const records: Record<string, DiagnosisRecord> = {};
    for (const value of Object.values(source)) {
      const record = normaliseRecord(value);
      if (record) records[record.serial] = record;
    }
    return records;
  } catch {
    return {};
  }
}

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  const store = storage();
  snapshot = parse(store ? store.getItem(STORAGE_KEY) : null);
}

function persist(): void {
  const store = storage();
  if (!store) return;
  const entries = Object.values(snapshot)
    .sort((a, b) => b.lastDiagnosedAt - a.lastDiagnosedAt)
    .slice(0, MAX_RECORDS);
  try {
    store.setItem(STORAGE_KEY, JSON.stringify({ version: 1, records: entries }));
  } catch {
    // 容量不足などで保存できない場合も、画面上の結果は保持する
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

/* ===== 公開API ===== */

export function subscribeDiagnosis(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDiagnosisRecords(): Record<string, DiagnosisRecord> {
  ensureLoaded();
  return snapshot;
}

export function setDiagnosisRecord(record: DiagnosisRecord): void {
  ensureLoaded();
  snapshot = { ...snapshot, [record.serial]: record };
  persist();
  emit();
}

export function removeDiagnosisRecord(serial: string): void {
  ensureLoaded();
  if (!snapshot[serial]) return;
  const next = { ...snapshot };
  delete next[serial];
  snapshot = next;
  persist();
  emit();
}

export function clearDiagnosisRecords(): void {
  ensureLoaded();
  snapshot = {};
  persist();
  emit();
}

/** 直近の診断日時（1件も無ければ null） */
export function latestDiagnosisAt(records: Record<string, DiagnosisRecord>): number | null {
  let latest: number | null = null;
  for (const record of Object.values(records)) {
    if (latest === null || record.lastDiagnosedAt > latest) latest = record.lastDiagnosedAt;
  }
  return latest;
}

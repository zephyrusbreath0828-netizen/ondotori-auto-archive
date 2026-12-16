/**
 * v1.1.3 診断の実行（画面をまたいで動くモジュールレベルのランナー）
 *
 * - 起動時には何もしない。利用者がボタンを押したときだけ startDiagnosis() を呼ぶ。
 * - 同時に扱う機器は最大2台（1リクエストあたり）。全機器を一度に送信しない。
 * - /devices/current のレートリミット（10回/120秒）と /devices/data（20回/60秒）に
 *   合わせて待機する。待機中も画面操作は可能（この状態は subscribe で通知される）。
 * - 1台ごとに結果を保存するので、一部の機器が失敗しても他の機器の結果は残る。
 * - 二重実行は startDiagnosis() が false を返して防ぐ。
 */

import type { ApiErrorKind, DeviceStatusItem, DiagnosisRecord, MonthlyDevice } from '../types';
import { api, ApiClientError } from './api';
import { setDiagnosisRecord } from './diagnosisStore';
import {
  GROUP_SIZE,
  PROBE_WINDOWS,
  chunkDevices,
  failureRecord,
  makeRecord,
  type DataProbe,
} from './diagnosis';

/** all = 全機器 / filtered = 表示中 / selected = 選択中 / single = 行の個別診断 */
export type RunScope = 'all' | 'filtered' | 'selected' | 'single';

export interface DiagnosisRunState {
  running: boolean;
  scope: RunScope | null;
  total: number;
  done: number;
  ok: number;
  fail: number;
  canceled: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  /** いまAPIへ送信している機器のシリアル */
  activeSerials: string[];
  /** レートリミット待機の終了予定時刻（Date.now() 基準） */
  waitingUntil: number | null;
  message: string | null;
}

const INITIAL: DiagnosisRunState = {
  running: false,
  scope: null,
  total: 0,
  done: 0,
  ok: 0,
  fail: 0,
  canceled: false,
  startedAt: null,
  finishedAt: null,
  activeSerials: [],
  waitingUntil: null,
  message: null,
};

let state: DiagnosisRunState = INITIAL;
const listeners = new Set<() => void>();
let runToken = 0;

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<DiagnosisRunState>): void {
  state = { ...state, ...patch };
  emit();
}

export function subscribeRun(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getRunState(): DiagnosisRunState {
  return state;
}

/* ===== レートリミット ===== */

const LIMITS: Record<'current' | 'data', { max: number; windowMs: number; label: string }> = {
  current: { max: 10, windowMs: 120_000, label: '/devices/current' },
  data: { max: 20, windowMs: 60_000, label: '/devices/data' },
};

const callWindows: Record<'current' | 'data', number[]> = { current: [], data: [] };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 利用制限の空きができるまで待つ。中止された場合は false。
 * 呼び出し時刻を記録する（実際にAPIを呼ぶ直前に呼ぶ）。
 */
async function acquire(kind: 'current' | 'data', token: number): Promise<boolean> {
  const limit = LIMITS[kind];
  for (;;) {
    if (token !== runToken || state.canceled) return false;
    const now = Date.now();
    const recent = callWindows[kind].filter((time) => now - time < limit.windowMs);
    if (recent.length < limit.max) {
      callWindows[kind] = [...recent, now];
      return true;
    }
    const waitMs = limit.windowMs - (now - recent[0]) + 250;
    setState({
      waitingUntil: Date.now() + waitMs,
      message: `APIの利用制限（${limit.label} ${limit.max}回/${Math.round(
        limit.windowMs / 1000,
      )}秒）に合わせて待機しています。`,
    });
    await sleep(waitMs);
    setState({ waitingUntil: null, message: null });
  }
}

/* ===== 実行 ===== */

function toError(error: unknown): { kind: ApiErrorKind; message: string } {
  if (error instanceof ApiClientError) return { kind: error.kind, message: error.message };
  return {
    kind: 'network',
    message: error instanceof Error ? error.message : '不明なエラーが発生しました。',
  };
}

/** 直近データが0件のときだけ、過去期間を少量ずつ確認する */
async function probePastData(device: MonthlyDevice, token: number): Promise<DataProbe[] | null> {
  const probes: DataProbe[] = [];
  const now = Math.floor(Date.now() / 1000);
  for (const window of PROBE_WINDOWS) {
    const allowed = await acquire('data', token);
    if (!allowed) return null;
    try {
      const response = await api.monthlyChunk({
        serial: device.serialNumber,
        from: now - window.seconds,
        to: now,
      });
      probes.push({ label: window.label, rows: response.rows.length, failed: false });
      if (response.rows.length > 0) break;
    } catch {
      probes.push({ label: window.label, rows: 0, failed: true });
      break;
    }
  }
  return probes;
}

async function buildRecord(
  device: MonthlyDevice,
  item: DeviceStatusItem | null,
  checkedAt: number,
  token: number,
): Promise<DiagnosisRecord | null> {
  let probes: DataProbe[] = [];
  const needsProbe =
    item !== null &&
    item.found &&
    item.recordSupported &&
    (item.recordCount ?? 0) === 0 &&
    device.role !== 'base';
  if (needsProbe) {
    const result = await probePastData(device, token);
    if (result === null) return null; // 中止
    probes = result;
  }
  return makeRecord(device, item, checkedAt, probes);
}

function findItem(items: DeviceStatusItem[], serial: string): DeviceStatusItem | null {
  return items.find((item) => item.serial === serial) ?? null;
}

async function execute(token: number, devices: MonthlyDevice[]): Promise<void> {
  const groups = chunkDevices(devices, GROUP_SIZE);
  let done = 0;
  let ok = 0;
  let fail = 0;
  let abortMessage: string | null = null;

  const apply = (record: DiagnosisRecord) => {
    setDiagnosisRecord(record);
    done += 1;
    if (record.api === 'ok') ok += 1;
    if (record.api === 'fail') fail += 1;
    setState({ done, ok, fail });
  };

  for (const group of groups) {
    if (token !== runToken || state.canceled) break;

    const allowed = await acquire('current', token);
    if (!allowed) break;

    setState({ activeSerials: group.map((device) => device.serialNumber) });

    try {
      const response = await api.deviceStatus(group.map((device) => device.serialNumber));
      for (const device of group) {
        if (token !== runToken || state.canceled) break;
        const record = await buildRecord(device, findItem(response.items, device.serialNumber), response.checkedAt, token);
        if (!record) break;
        apply(record);
      }
    } catch (caught) {
      const payload = toError(caught);
      const now = Math.floor(Date.now() / 1000);
      for (const device of group) {
        if (token !== runToken || state.canceled) break;
        apply(failureRecord(device, payload.kind, payload.message, now));
      }
      // セッション切れ・環境変数不足は全機器で失敗するため、以降を続けない
      if (payload.kind === 'session' || payload.kind === 'config') {
        abortMessage =
          payload.kind === 'session'
            ? 'ログインの有効期限が切れたため中止しました。再ログイン後に再実行してください。'
            : 'T&D API の認証情報が未設定のため中止しました（Vercel の環境変数を確認してください）。';
        break;
      }
    } finally {
      setState({ activeSerials: [] });
    }
  }

  const canceled = state.canceled || token !== runToken;
  setState({
    running: false,
    scope: null,
    finishedAt: Date.now(),
    activeSerials: [],
    waitingUntil: null,
    canceled,
    message:
      abortMessage ??
      (canceled
        ? '診断を中止しました。未実行の機器は「未診断」として扱います。'
        : `診断が完了しました（成功 ${ok}台 / 失敗 ${fail}台）。`),
  });
}

/**
 * 診断を開始する。
 * @returns false = すでに実行中、または対象が0台（二重実行の防止）
 */
export function startDiagnosis(devices: MonthlyDevice[], scope: RunScope): boolean {
  if (state.running) return false;
  if (devices.length === 0) return false;

  runToken += 1;
  const token = runToken;
  state = {
    running: true,
    scope,
    total: devices.length,
    done: 0,
    ok: 0,
    fail: 0,
    canceled: false,
    startedAt: Date.now(),
    finishedAt: null,
    activeSerials: [],
    waitingUntil: null,
    message: null,
  };
  emit();

  void execute(token, devices).catch((error: unknown) => {
    const payload = toError(error);
    setState({
      running: false,
      scope: null,
      finishedAt: Date.now(),
      activeSerials: [],
      waitingUntil: null,
      message: `診断を継続できませんでした: ${payload.message}`,
    });
  });

  return true;
}

export function cancelDiagnosis(): void {
  if (!state.running) return;
  setState({
    canceled: true,
    message: '中止しました。未実行の機器は「未診断」として扱います。',
  });
}

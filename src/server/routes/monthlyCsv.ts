/**
 * v1.6.0: 月次CSVへ継続統合する保存方式（日次CSVを新規作成しない）
 *
 * これまで: 1日ごとに グループ名_機器名_yyyymmdd.csv を作り、あとから月次CSVへまとめていた。
 * これから: 1機器・1か月につき グループ名_機器名_yyyymm.csv の1ファイルだけを Box に置き、
 *           毎日取得した観測データをその月の月次CSVへ統合する（日次CSVは作らない）。
 *
 * 1回の統合（accumulateDay）の手順
 *   1. 対象月の月次CSVが Box に存在するか確認（無ければ新規作成）
 *   2. 既存CSVを取得し、(観測日時, チャンネル名) をキーに読み込む
 *   3. 新しい観測データを取得（呼び出し元が fetchDay で取得済みのものを受け取る）
 *   4. 重複を除去して統合（同じキーは追加しない。値が違えば新しい値へ更新し訂正履歴を残す。空の取得値で既存値を消さない）
 *   5. 観測日時順（同一時刻はチャンネル順）に並べ替え
 *   6. 更新前の Box ファイルの SHA-1 を If-Match に付けて、既存ファイルの新しいバージョンとして保存（412 なら上書きしない）
 *   7. 保存後に再取得し、件数・観測期間・チェックサム（SHA-256）・バイト数を検証
 *   8. 検証に失敗したら、更新前の内容を新しいバージョンとして再保存して旧版へ戻す（Box のバージョン履歴にも旧版が残る）
 *   9. 検証成功後にだけ「保存・確認済み」として状態を更新する
 *
 * 同時実行対策: 機器×月ごとのロック（Upstash）+ Box の If-Match（楽観的ロック）の二重で守る。
 * Box の既存日次CSVは自動削除しない（このモジュールは日次CSVを読み取り照合するだけで、削除する処理を持たない）。
 */
import { createHash } from 'node:crypto';
import {
  BoxApiError,
  downloadBoxFile,
  listBoxFiles,
  uploadBoxFile,
  uploadBoxFileVersion,
  type BoxFileEntry,
} from '../lib/box/client.js';
import { decryptJson, encryptJson } from '../lib/box/config.js';
import { withLock } from '../lib/box/store.js';
import { readAnalysisState, upsertMonthlyRef, type DeviceIdentity, type MonthResult, type MonthlyRef } from './analysis.js';
import {
  errorInfo,
  jstDateOf,
  jstDateTime,
  parseCsv,
  type ApiDayData,
  type BackupContext,
  type FolderFileCache,
} from './backup.js';

export const MCSV_STATE_KEY = 'ondotori:backup:monthlycsv:v1';
const AAD_MCSV = 'ondotori-backup-monthlycsv-v1';
const LOCK_PREFIX = 'ondotori:backup:lock:mcv:';
const HISTORY_SUFFIX = '_history.csv';
const MAX_RECENT_CORRECTIONS = 20;
const MAX_LEGACY_FILES = 40;

const CSV_HEADER = ['観測機器名', 'シリアル番号', '観測日時', 'チャンネル名', '測定値', '単位', '取得日時'];
const HISTORY_HEADER = ['シリアル番号', '観測日時', 'チャンネル名', '変更回数', '変更前の測定値', '変更後の測定値', '変更前の取得日時', '変更後の取得日時'];

/* ================================ 型 ================================ */

export interface CorrectionItem {
  observedAt: string;
  channel: string;
  oldValue: string;
  newValue: string;
  at: number;
}

export interface MonthlyCsvRef {
  serial: string;
  yyyymm: string;
  fileBase: string;
  fileName: string;
  fileId: string;
  /** v1.6.1: この月次CSVが置かれているバックアップ先フォルダID（保存先変更の検出に使う） */
  folderId: string;
  sha1: string;
  sha256: string;
  bytes: number;
  rows: number;
  channels: number;
  firstAt: string | null;
  lastAt: string | null;
  /** 観測データがある日（YYYY-MM-DD） */
  daysWithRows: string[];
  /** 取得したが観測データが0件だった日 */
  emptyDays: string[];
  missingRows: number;
  corrections: number;
  recentCorrections: CorrectionItem[];
  historyFileId: string | null;
  historyRows: number;
  version: number;
  verified: boolean;
  verifyError: string | null;
  updatedAt: number;
  verifiedAt: number | null;
  /** 1つ前のバージョンの情報（旧版の復旧・確認用。実体は Box のバージョン履歴に残る） */
  prevSha1: string | null;
  prevSha256: string | null;
  prevRows: number | null;
}

export interface MonthlyCsvState {
  version: 1;
  months: Record<string, Record<string, MonthlyCsvRef>>;
  updatedAt: number;
}

export interface AccumulateTarget {
  serial: string;
  name: string;
  groupName: string;
  fileBase: string;
}

export interface AccumulateOutcome {
  yyyymm: string;
  fileName: string;
  fileId: string;
  sha256: string;
  bytes: number;
  rows: number;
  missing: number;
  firstAt: string | null;
  lastAt: string | null;
  added: number;
  corrected: number;
  missingDelta: number;
  uploaded: boolean;
  verified: boolean;
  verifiedAt: number | null;
  /** 同時更新を検出して上書きしなかった */
  conflict: boolean;
  /** 検証失敗時に旧版へ戻せたか（null = 戻す必要がなかった） */
  rolledBack: boolean | null;
  message: string;
}

export class MonthlyCsvError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'MonthlyCsvError';
    this.code = code;
  }
}

/* ================================ 小道具 ================================ */

const sha256Hex = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const sha1Hex = (bytes: Buffer | string): string => createHash('sha1').update(bytes).digest('hex');

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function buildCsvText(rows: string[][]): string {
  const lines = [CSV_HEADER.map(csvCell).join(',')];
  for (const r of rows) lines.push(r.slice(0, 7).map((v) => csvCell(String(v ?? ''))).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function yyyymmOf(date: string): string {
  return `${date.slice(0, 4)}${date.slice(5, 7)}`;
}

export function monthlyCsvFileName(fileBase: string, yyyymm: string): string {
  return `${fileBase}_${yyyymm}.csv`;
}

function daysInMonthOf(yyyymm: string): number {
  const year = Number(yyyymm.slice(0, 4));
  const month = Number(yyyymm.slice(4, 6));
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** その月のうち「観測データが1件も無い日」（今日より後は数えない） */
export function missingDaysOf(daysWithRows: string[], yyyymm: string, today: string): string[] {
  const year = Number(yyyymm.slice(0, 4));
  const month = Number(yyyymm.slice(4, 6));
  const last = `${year}-${pad2(month)}-${pad2(daysInMonthOf(yyyymm))}`;
  const end = last < today ? last : today;
  const have = new Set(daysWithRows);
  const out: string[] = [];
  for (let d = 1; d <= daysInMonthOf(yyyymm); d += 1) {
    const date = `${year}-${pad2(month)}-${pad2(d)}`;
    if (date > end) break;
    if (!have.has(date)) out.push(date);
  }
  return out;
}

/* ================================ 状態 ================================ */

function emptyMonthlyCsvState(): MonthlyCsvState {
  return { version: 1, months: {}, updatedAt: 0 };
}

export async function readMonthlyCsvState(ctx: BackupContext): Promise<MonthlyCsvState> {
  const raw = await ctx.store.get(MCSV_STATE_KEY);
  if (!raw) return emptyMonthlyCsvState();
  try {
    const parsed = decryptJson<MonthlyCsvState>(raw, ctx.key, AAD_MCSV);
    if (!parsed || parsed.version !== 1 || !parsed.months || typeof parsed.months !== 'object') return emptyMonthlyCsvState();
    return { version: 1, months: parsed.months, updatedAt: Number(parsed.updatedAt) || 0 };
  } catch {
    return emptyMonthlyCsvState();
  }
}

async function writeMonthlyCsvState(ctx: BackupContext, state: MonthlyCsvState): Promise<void> {
  state.updatedAt = Date.now();
  await ctx.store.set(MCSV_STATE_KEY, encryptJson(state, ctx.key, AAD_MCSV));
}

export function getMonthlyCsvRef(state: MonthlyCsvState, serial: string, yyyymm: string): MonthlyCsvRef | null {
  return state.months[serial]?.[yyyymm] ?? null;
}

/** 月次CSVの状態を、既存の「解析用Excel・保存データ」が読む MonthlyRef 形式へ変換する */
export function toMonthlyRef(r: MonthlyCsvRef, prev: MonthlyRef | null, today: string): MonthlyRef | null {
  if (!r.fileId) return null;
  const missingDays = missingDaysOf(r.daysWithRows, r.yyyymm, today);
  return {
    serial: r.serial,
    yyyymm: r.yyyymm,
    fileName: r.fileName,
    fileId: r.fileId,
    sha1: r.sha1,
    sha256: r.sha256,
    bytes: r.bytes,
    rows: r.rows,
    channels: r.channels,
    daysCovered: r.daysWithRows.length,
    missingDays,
    missingRows: r.missingRows,
    verified: r.verified,
    verifyError: r.verifyError,
    generatedAt: prev?.generatedAt ?? r.updatedAt,
    verifiedAt: r.verifiedAt,
    version: r.version,
  };
}

async function syncAnalysis(ctx: BackupContext, target: AccumulateTarget, r: MonthlyCsvRef): Promise<void> {
  const ident: DeviceIdentity = { serial: target.serial, name: target.name, groupName: target.groupName, base: target.fileBase };
  const prevState = await readAnalysisState(ctx);
  const prev = prevState.monthly[target.serial]?.[r.yyyymm] ?? null;
  const today = jstDateOf(Math.floor(Date.now() / 1000));
  const mref = toMonthlyRef(r, prev, today);
  if (!mref) return;
  await upsertMonthlyRef(ctx, ident, mref);
}

/**
 * その月に取り込むべき日（月次CSVにまだ観測データが無い日）。
 * 今月は「今日」を必ず含める（その日に増えた観測データを取り込むため。重複は統合時に除去される）。
 */
export function planMissingDates(ref: MonthlyCsvRef | null, year: number, month: number, today: string): string[] {
  const yyyymm = `${year}${pad2(month)}`;
  const days = daysInMonthOf(yyyymm);
  const last = `${year}-${pad2(month)}-${pad2(days)}`;
  const end = last < today ? last : today;
  const have = new Set(ref?.daysWithRows ?? []);
  const out: string[] = [];
  for (let d = 1; d <= days; d += 1) {
    const date = `${year}-${pad2(month)}-${pad2(d)}`;
    if (date > end) break;
    if (!have.has(date)) out.push(date);
  }
  if (`${today.slice(0, 4)}${today.slice(5, 7)}` === yyyymm && !out.includes(today)) out.push(today);
  return out;
}

/* ================================ 訂正履歴（監査用） ================================ */

interface ChangeRecord {
  observedAt: string;
  channel: string;
  oldValue: string;
  newValue: string;
  oldFetchedAt: string;
  newFetchedAt: string;
}

async function appendCorrectionHistory(
  ctx: BackupContext,
  folderId: string,
  serial: string,
  fileName: string,
  changes: ChangeRecord[],
  cache: FolderFileCache,
  knownFileId: string | null,
): Promise<{ fileId: string; rows: number }> {
  let fileId = knownFileId;
  if (cache.files === null) cache.files = await listBoxFiles(ctx.env, ctx.store, folderId);
  if (!fileId) {
    const found = cache.files.find((f) => f.name === fileName) ?? null;
    if (found) fileId = found.id;
  } else if (!cache.files.some((f) => f.id === fileId)) {
    // v1.6.1: 記録している履歴ファイルが現在の保存先フォルダに無い（保存先が変わった）。
    // 旧フォルダの履歴ファイルは変更せず、新しい保存先へ同名ファイルを用意して引き継ぐ。
    const found = cache.files.find((f) => f.name === fileName) ?? null;
    if (found) {
      fileId = found.id;
    } else {
      try {
        const oldHistory = await downloadBoxFile(ctx.env, ctx.store, fileId);
        const copied = await uploadBoxFile(ctx.env, ctx.store, { folderId, fileName, content: oldHistory.bytes, contentType: 'text/csv' });
        fileId = copied.id;
        cache.files.push({ id: copied.id, name: fileName, sha1: copied.sha1, size: oldHistory.bytes.length });
      } catch (error) {
        if (error instanceof BoxApiError && error.status === 404) fileId = null;
        else throw error;
      }
    }
  }
  const existingLines: string[][] = [];
  const revisionByKey = new Map<string, number>();
  if (fileId) {
    try {
      const downloaded = await downloadBoxFile(ctx.env, ctx.store, fileId);
      const parsed = parseCsv(downloaded.bytes.toString('utf8'));
      for (const r of parsed.slice(1)) {
        if (r.length < 8 || r[1] === '') continue;
        existingLines.push(r);
        const key = `${r[1]}|${r[2]}`;
        revisionByKey.set(key, Math.max(revisionByKey.get(key) ?? 0, Number(r[3]) || 0));
      }
    } catch (error) {
      if (error instanceof BoxApiError && error.status === 404) fileId = null;
      else throw error;
    }
  }
  const lines = existingLines.map((r) => r.map(csvCell).join(','));
  for (const c of changes) {
    const key = `${c.observedAt}|${c.channel}`;
    const nextRevision = (revisionByKey.get(key) ?? 0) + 1;
    revisionByKey.set(key, nextRevision);
    lines.push([serial, c.observedAt, c.channel, String(nextRevision), c.oldValue, c.newValue, c.oldFetchedAt, c.newFetchedAt].map(csvCell).join(','));
  }
  const text = `\uFEFF${[HISTORY_HEADER.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
  const bytes = Buffer.from(text, 'utf8');
  const localStorage = sha256Hex(bytes);
  let uploaded: { id: string; sha1: string };
  if (fileId) {
    uploaded = await uploadBoxFileVersion(ctx.env, ctx.store, { fileId, fileName, content: bytes, contentType: 'text/csv' });
  } else {
    uploaded = await uploadBoxFile(ctx.env, ctx.store, { folderId, fileName, content: bytes, contentType: 'text/csv' });
    if (cache.files) cache.files.push({ id: uploaded.id, name: fileName, sha1: uploaded.sha1, size: bytes.length });
  }
  const back = await downloadBoxFile(ctx.env, ctx.store, uploaded.id);
  if (sha256Hex(back.bytes) !== localStorage) {
    throw new Error('訂正履歴ファイルの検証に失敗しました（再取得した内容が一致しません）。');
  }
  return { fileId: uploaded.id, rows: lines.length };
}

/* ================================ 1日分を月次CSVへ統合 ================================ */

export async function accumulateDay(
  ctx: BackupContext,
  folderId: string,
  target: AccumulateTarget,
  date: string,
  api: ApiDayData,
  fetchedAtJst: string,
  cache: FolderFileCache,
): Promise<AccumulateOutcome> {
  const serial = target.serial;
  const yyyymm = yyyymmOf(date);
  const fileName = monthlyCsvFileName(target.fileBase, yyyymm);
  const base0: AccumulateOutcome = {
    yyyymm,
    fileName,
    fileId: '',
    sha256: '',
    bytes: 0,
    rows: 0,
    missing: 0,
    firstAt: null,
    lastAt: null,
    added: 0,
    corrected: 0,
    missingDelta: 0,
    uploaded: false,
    verified: false,
    verifiedAt: null,
    conflict: false,
    rolledBack: null,
    message: '',
  };

  return withLock(
    ctx.store,
    `${LOCK_PREFIX}${serial}:${yyyymm}`,
    async (): Promise<AccumulateOutcome> => {
      const now = Date.now();
      const state = await readMonthlyCsvState(ctx);
      const ref0 = state.months[serial]?.[yyyymm] ?? null;
      const deviceName = api.name.trim() || target.name || serial;

      if (cache.files === null) cache.files = await listBoxFiles(ctx.env, ctx.store, folderId);
      let entry: BoxFileEntry | null = cache.files.find((f) => f.name === fileName) ?? null;
      if (!entry && ref0?.fileId) {
        // 機器名が変わってファイル名が変わった場合も、同じファイル（fileId）を引き継ぐ
        entry = cache.files.find((f) => f.id === ref0.fileId) ?? null;
      }
      // v1.6.1: バックアップ先フォルダが変わったときの引き継ぎ。記録している月次CSVが現在の保存先フォルダに無く、
      // 旧フォルダ側で読める状態で残っている場合は、旧ファイルを移動・変更せずに同じ内容を新しい保存先へ複製し、
      // その複製へ統合を続ける（1機器1か月1CSVを維持し、旧フォルダの月次CSVはそのまま残す）。
      let carriedOver: { fromFileId: string; fromFolderId: string } | null = null;
      if (!entry && ref0?.fileId && ref0.rows > 0) {
        try {
          const oldBytes = await downloadBoxFile(ctx.env, ctx.store, ref0.fileId);
          const copied = await uploadBoxFile(ctx.env, ctx.store, { folderId, fileName, content: oldBytes.bytes, contentType: 'text/csv' });
          entry = { id: copied.id, name: fileName, sha1: copied.sha1, size: oldBytes.bytes.length };
          if (cache.files) cache.files.push(entry);
          carriedOver = { fromFileId: ref0.fileId, fromFolderId: ref0.folderId ?? '' };
        } catch (error) {
          const status = error instanceof BoxApiError ? error.status : 0;
          if (status === 409) {
            cache.files = await listBoxFiles(ctx.env, ctx.store, folderId);
            entry = cache.files.find((f) => f.name === fileName) ?? null;
            if (entry) carriedOver = { fromFileId: ref0.fileId, fromFolderId: ref0.folderId ?? '' };
          } else if (status !== 404) {
            throw error;
          }
          // 404: 旧ファイルを取得できない（削除・権限なし）→ 下の「見つかりません」で要確認とする
        }
      }

      // 記録では観測データがあるはずなのに Box に見つからない → 新規作成で上書きせず、要確認として止める
      if (!entry && ref0 && ref0.rows > 0 && ref0.fileId) {
        const msg = `Box上の月次CSV（${ref0.fileName}）が見つかりません。削除または移動された可能性があるため、新規作成せず要確認としました。`;
        state.months[serial] = state.months[serial] ?? {};
        state.months[serial][yyyymm] = { ...ref0, verified: false, verifyError: msg, verifiedAt: null, updatedAt: now };
        await writeMonthlyCsvState(ctx, state);
        await syncAnalysis(ctx, target, state.months[serial][yyyymm]);
        return { ...base0, conflict: false, message: msg };
      }

      // 1〜2. 既存CSVの取得
      let existingRows: string[][] = [];
      let prevBytes: Buffer | null = null;
      let prevSha1: string | null = null;
      let prevSha256: string | null = null;
      if (entry) {
        const dl = await downloadBoxFile(ctx.env, ctx.store, entry.id);
        prevBytes = dl.bytes;
        prevSha1 = sha1Hex(dl.bytes);
        prevSha256 = sha256Hex(dl.bytes);
        existingRows = parseCsv(dl.bytes.toString('utf8'))
          .slice(1)
          .filter((r) => r.length >= 7 && r[2] !== '')
          .map((r) => [r[0] ?? '', r[1] ?? serial, r[2] ?? '', r[3] ?? '', r[4] ?? '', r[5] ?? '', r[6] ?? '']);
      }

      // 3〜4. 統合（重複除去・値の訂正・空値で既存値を消さない）
      const merged = new Map<string, string[]>();
      const channelOrder: string[] = [];
      for (const row of existingRows) {
        const key = `${row[2]}|${row[3]}`;
        if (merged.has(key)) continue;
        merged.set(key, row);
        if (!channelOrder.includes(row[3])) channelOrder.push(row[3]);
      }
      const changes: ChangeRecord[] = [];
      let added = 0;
      let corrected = 0;
      for (const point of api.points) {
        const observedAt = jstDateTime(point.t);
        for (let i = 0; i < api.channels.length; i += 1) {
          const channel = api.channels[i];
          const value = point.values[i] ?? '';
          const key = `${observedAt}|${channel.name}`;
          const prev = merged.get(key);
          if (!prev) {
            merged.set(key, [deviceName, serial, observedAt, channel.name, value, channel.unit, fetchedAtJst]);
            if (!channelOrder.includes(channel.name)) channelOrder.push(channel.name);
            added += 1;
            continue;
          }
          if (prev[4] === value) continue;
          if (value === '') continue;
          changes.push({ observedAt, channel: channel.name, oldValue: prev[4], newValue: value, oldFetchedAt: prev[6], newFetchedAt: fetchedAtJst });
          merged.set(key, [prev[0] || deviceName, prev[1] || serial, prev[2], prev[3], value, prev[5] || channel.unit, fetchedAtJst]);
          corrected += 1;
        }
      }
      // 5. 並べ替え（観測日時昇順、同一時刻はチャンネル順）
      const orderIndex = new Map(channelOrder.map((c, i) => [c, i]));
      const rows = [...merged.values()].sort((a, b) => {
        if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1;
        return (orderIndex.get(a[3]) ?? 0) - (orderIndex.get(b[3]) ?? 0);
      });
      const missing = rows.filter((r) => (r[4] ?? '') === '').length;
      const datesWithRows = [...new Set(rows.map((r) => r[2].slice(0, 10)))].sort();
      const emptyDays = [...new Set([...(ref0?.emptyDays ?? []).filter((d) => !datesWithRows.includes(d)), ...(rows.length === 0 ? [date] : [])])];

      state.months[serial] = state.months[serial] ?? {};

      // 観測データ0件（新規ファイルも作らない）
      if (rows.length === 0) {
        const placeholder: MonthlyCsvRef = {
          serial,
          yyyymm,
          fileBase: target.fileBase,
          fileName,
          fileId: '',
          folderId: ref0?.folderId ?? '',
          sha1: '',
          sha256: '',
          bytes: 0,
          rows: 0,
          channels: 0,
          firstAt: null,
          lastAt: null,
          daysWithRows: [],
          emptyDays,
          missingRows: 0,
          corrections: ref0?.corrections ?? 0,
          recentCorrections: ref0?.recentCorrections ?? [],
          historyFileId: ref0?.historyFileId ?? null,
          historyRows: ref0?.historyRows ?? 0,
          version: ref0?.version ?? 0,
          verified: true,
          verifyError: null,
          updatedAt: now,
          verifiedAt: now,
          prevSha1: ref0?.prevSha1 ?? null,
          prevSha256: ref0?.prevSha256 ?? null,
          prevRows: ref0?.prevRows ?? null,
        };
        state.months[serial][yyyymm] = placeholder;
        await writeMonthlyCsvState(ctx, state);
        return { ...base0, verified: true, verifiedAt: now, message: 'この日の観測データは0件でした（月次CSVは作成していません）' };
      }

      // 変化なし → アップロードせず、保存記録との一致だけを更新する
      if (entry && added === 0 && corrected === 0) {
        const consistent = prevSha256 !== null && (ref0 === null || prevSha256 === ref0.sha256);
        // 保存記録のチェックサムと一致していれば確認済み（検証失敗のあと旧版へ戻した場合もここで回復する）
        const verified = consistent;
        const next: MonthlyCsvRef = {
          serial,
          yyyymm,
          fileBase: target.fileBase,
          fileName,
          fileId: entry.id,
          folderId,
          sha1: prevSha1 ?? '',
          sha256: prevSha256 ?? '',
          bytes: prevBytes?.length ?? 0,
          rows: rows.length,
          channels: channelOrder.length,
          firstAt: rows[0]?.[2] ?? null,
          lastAt: rows[rows.length - 1]?.[2] ?? null,
          daysWithRows: datesWithRows,
          emptyDays,
          missingRows: missing,
          corrections: ref0?.corrections ?? 0,
          recentCorrections: ref0?.recentCorrections ?? [],
          historyFileId: ref0?.historyFileId ?? null,
          historyRows: ref0?.historyRows ?? 0,
          version: carriedOver ? 1 : ref0?.version ?? 1,
          verified,
          verifyError: verified ? null : '保存済みの月次CSVが保存記録（チェックサム）と一致しません。上書きせず要確認としました。',
          updatedAt: now,
          verifiedAt: verified ? (ref0?.verifiedAt ?? now) : null,
          prevSha1: ref0?.prevSha1 ?? null,
          prevSha256: ref0?.prevSha256 ?? null,
          prevRows: ref0?.prevRows ?? null,
        };
        state.months[serial][yyyymm] = next;
        await writeMonthlyCsvState(ctx, state);
        await syncAnalysis(ctx, target, next);
        return {
          ...base0,
          fileId: next.fileId,
          sha256: next.sha256,
          bytes: next.bytes,
          rows: next.rows,
          missing,
          firstAt: next.firstAt,
          lastAt: next.lastAt,
          verified,
          verifiedAt: next.verifiedAt,
          conflict: false,
          message: verified
            ? carriedOver
              ? '保存先フォルダが変わったため、旧フォルダの月次CSVを新しい保存先へ同じ内容で複製して引き継ぎました（旧ファイルは変更していません）'
              : '既存の月次CSVと一致（変化なし・アップロード不要）'
            : next.verifyError ?? '保存記録と一致しません',
        };
      }

      // 訂正履歴（値が変わったときだけ。監査用で、観測データのCSVではない）
      let historyFileId = ref0?.historyFileId ?? null;
      let historyRows = ref0?.historyRows ?? 0;
      if (changes.length > 0) {
        const h = await appendCorrectionHistory(ctx, folderId, serial, `${target.fileBase}_${yyyymm}${HISTORY_SUFFIX}`, changes, cache, historyFileId);
        historyFileId = h.fileId;
        historyRows = h.rows;
      }

      const localBytes = Buffer.from(buildCsvText(rows), 'utf8');
      const localSha = sha256Hex(localBytes);
      const firstAt = rows[0]?.[2] ?? null;
      const lastAt = rows[rows.length - 1]?.[2] ?? null;

      // 6. 既存ファイルの新しいバージョンとして保存（If-Match で更新競合を検出。競合時は上書きしない）
      let uploaded: { id: string; sha1: string };
      let created = false;
      try {
        if (entry) {
          uploaded = await uploadBoxFileVersion(ctx.env, ctx.store, {
            fileId: entry.id,
            fileName,
            content: localBytes,
            contentType: 'text/csv',
            ifMatch: prevSha1 ?? undefined,
          });
        } else {
          uploaded = await uploadBoxFile(ctx.env, ctx.store, { folderId, fileName, content: localBytes, contentType: 'text/csv' });
          created = true;
          if (cache.files) cache.files.push({ id: uploaded.id, name: fileName, sha1: uploaded.sha1, size: localBytes.length });
        }
      } catch (error) {
        if (error instanceof BoxApiError && (error.status === 412 || error.status === 409)) {
          const msg =
            error.status === 412
              ? `月次CSV（${fileName}）が別の実行で更新されました（同時更新を検出）。上書きせず要確認としました。もう一度実行すると最新の内容に統合されます。`
              : `同じ名前の月次CSV（${fileName}）が同時に作成されました。上書きせず要確認としました。もう一度実行すると最新の内容に統合されます。`;
          if (cache.files) cache.files = null; // 一覧を取り直してもらう
          return { ...base0, conflict: true, rows: rows.length, firstAt, lastAt, message: msg };
        }
        throw error;
      }

      // 7. 保存後に再取得して検証（件数・観測期間・チェックサム・バイト数）
      let verified = false;
      let verifyError: string | null = null;
      try {
        const back = await downloadBoxFile(ctx.env, ctx.store, uploaded.id);
        const backRows = parseCsv(back.bytes.toString('utf8'))
          .slice(1)
          .filter((r) => r.length >= 7 && r[2] !== '');
        const checks = {
          checksum: sha256Hex(back.bytes) === localSha,
          bytes: back.bytes.length === localBytes.length,
          rows: backRows.length === rows.length,
          first: (backRows[0]?.[2] ?? null) === firstAt,
          last: (backRows[backRows.length - 1]?.[2] ?? null) === lastAt,
        };
        verified = checks.checksum && checks.bytes && checks.rows && checks.first && checks.last;
        if (!verified) {
          verifyError = `検証不一致（チェックサム:${checks.checksum ? 'OK' : 'NG'} バイト数:${checks.bytes ? 'OK' : 'NG'} 件数:${backRows.length}/${rows.length} 期間:${backRows[0]?.[2] ?? '-'}〜${backRows[backRows.length - 1]?.[2] ?? '-'}）`;
        }
      } catch (error) {
        verifyError = `再取得できませんでした: ${errorInfo(error).message}`;
      }

      // 8. 検証失敗 → 旧版（更新前の内容）を新しいバージョンとして戻す
      let rolledBack: boolean | null = null;
      if (!verified && prevBytes && prevSha256) {
        try {
          const rb = await uploadBoxFileVersion(ctx.env, ctx.store, {
            fileId: uploaded.id,
            fileName,
            content: prevBytes,
            contentType: 'text/csv',
            ifMatch: uploaded.sha1 || undefined,
          });
          const back = await downloadBoxFile(ctx.env, ctx.store, rb.id);
          rolledBack = sha256Hex(back.bytes) === prevSha256;
        } catch {
          rolledBack = false;
        }
      }

      if (!verified) {
        const message =
          rolledBack === true
            ? `保存後の検証に失敗したため旧版へ戻しました（${verifyError}）。Boxのバージョン履歴にも旧版が残っています。`
            : rolledBack === false
              ? `保存後の検証に失敗し、旧版への自動復帰にも失敗しました。Boxのファイル履歴から旧版を復元してください（${verifyError}）。`
              : `保存後の検証に失敗しました（${verifyError}）。`;
        const failedRef: MonthlyCsvRef = {
          ...(ref0 ?? {
            serial,
            yyyymm,
            fileBase: target.fileBase,
            fileName,
            fileId: '',
            folderId: '',
            sha1: '',
            sha256: '',
            bytes: 0,
            rows: 0,
            channels: 0,
            firstAt: null,
            lastAt: null,
            daysWithRows: [],
            emptyDays: [],
            missingRows: 0,
            corrections: 0,
            recentCorrections: [],
            historyFileId: null,
            historyRows: 0,
            version: 0,
            verified: false,
            verifyError: null,
            updatedAt: now,
            verifiedAt: null,
            prevSha1: null,
            prevSha256: null,
            prevRows: null,
          }),
          fileId: uploaded.id,
          folderId,
          sha1: rolledBack === false ? uploaded.sha1 : rolledBack ? prevSha1 ?? ref0?.sha1 ?? '' : uploaded.sha1,
          sha256: rolledBack === false ? localSha : rolledBack ? prevSha256 ?? ref0?.sha256 ?? '' : localSha,
          bytes: rolledBack ? prevBytes?.length ?? ref0?.bytes ?? localBytes.length : localBytes.length,
          rows: rolledBack ? existingRows.length : rows.length,
          verified: false,
          verifyError: message,
          verifiedAt: null,
          updatedAt: now,
          prevSha1: ref0?.sha1 ?? null,
          prevSha256: ref0?.sha256 ?? null,
          prevRows: ref0?.rows ?? null,
        };
        state.months[serial][yyyymm] = failedRef;
        if (cache.files) cache.files = null;
        await writeMonthlyCsvState(ctx, state);
        await syncAnalysis(ctx, target, failedRef);
        return {
          ...base0,
          fileId: uploaded.id,
          sha256: failedRef.sha256,
          bytes: failedRef.bytes,
          rows: rows.length,
          missing,
          firstAt,
          lastAt,
          uploaded: true,
          verified: false,
          rolledBack,
          message,
        };
      }

      // 9. 検証成功 → 状態を更新
      const next: MonthlyCsvRef = {
        serial,
        yyyymm,
        fileBase: target.fileBase,
        fileName,
        fileId: uploaded.id,
        folderId,
        sha1: uploaded.sha1 || sha1Hex(localBytes),
        sha256: localSha,
        bytes: localBytes.length,
        rows: rows.length,
        channels: channelOrder.length,
        firstAt,
        lastAt,
        daysWithRows: datesWithRows,
        emptyDays,
        missingRows: missing,
        corrections: (ref0?.corrections ?? 0) + corrected,
        recentCorrections: [
          ...changes.slice(-MAX_RECENT_CORRECTIONS).map((c) => ({ observedAt: c.observedAt, channel: c.channel, oldValue: c.oldValue, newValue: c.newValue, at: now })),
          ...(ref0?.recentCorrections ?? []),
        ].slice(0, MAX_RECENT_CORRECTIONS),
        historyFileId,
        historyRows,
        version: carriedOver ? 1 : (ref0?.version ?? 0) + 1,
        verified: true,
        verifyError: null,
        updatedAt: now,
        verifiedAt: now,
        prevSha1: prevSha1 ?? ref0?.sha1 ?? null,
        prevSha256: prevSha256 ?? ref0?.sha256 ?? null,
        prevRows: prevBytes ? existingRows.length : ref0?.rows ?? null,
      };
      state.months[serial][yyyymm] = next;
      await writeMonthlyCsvState(ctx, state);
      await syncAnalysis(ctx, target, next);
      return {
        ...base0,
        fileId: next.fileId,
        sha256: next.sha256,
        bytes: next.bytes,
        rows: next.rows,
        missing,
        firstAt,
        lastAt,
        added,
        corrected,
        uploaded: true,
        verified: true,
        verifiedAt: now,
        message: `${carriedOver ? '保存先フォルダが変わったため旧フォルダの月次CSVを新しい保存先へ複製して引き継ぎ、' : ''}${created ? '月次CSVを新規保存' : '月次CSVに統合して新バージョンを保存'} → 再取得して一致（${rows.length}件・${firstAt ?? '-'}〜${lastAt ?? '-'}／新規${added}件・訂正${corrected}件）`,
      };
    },
    { ttlMs: 120_000, waitMs: 10_000 },
  );
}

/* ================================ 月次CSVの検証 ================================ */

export async function verifyMonthlyCsv(
  ctx: BackupContext,
  ident: DeviceIdentity,
  yyyymm: string,
  _cache?: FolderFileCache,
): Promise<{ result: MonthResult; ref: MonthlyCsvRef | null }> {
  const serial = ident.serial;
  const monthLabel = `${yyyymm.slice(0, 4)}-${yyyymm.slice(4, 6)}`;
  const fileName = monthlyCsvFileName(ident.base, yyyymm);
  const empty = (status: MonthResult['status'], message: string): MonthResult => ({
    yyyymm,
    month: monthLabel,
    status,
    fileName,
    fileId: '',
    rows: 0,
    bytes: 0,
    missingDays: 0,
    missingRows: 0,
    verified: false,
    message,
  });
  const state = await readMonthlyCsvState(ctx);
  const ref0 = state.months[serial]?.[yyyymm] ?? null;
  if (!ref0 || !ref0.fileId) {
    return { result: empty('skipped', `${monthLabel} の月次CSVはまだありません（ホームの月次バックアップ、または日次自動回収で作られます）。`), ref: null };
  }
  const today = jstDateOf(Math.floor(Date.now() / 1000));
  try {
    const dl = await downloadBoxFile(ctx.env, ctx.store, ref0.fileId);
    const sha = sha256Hex(dl.bytes);
    const rows = parseCsv(dl.bytes.toString('utf8'))
      .slice(1)
      .filter((r) => r.length >= 7 && r[2] !== '');
    const keys = new Set(rows.map((r) => `${r[2]}|${r[3]}`));
    let sorted = true;
    for (let i = 1; i < rows.length; i += 1) {
      if (rows[i - 1][2] > rows[i][2]) {
        sorted = false;
        break;
      }
    }
    const checks = {
      checksum: sha === ref0.sha256,
      bytes: dl.bytes.length === ref0.bytes,
      rows: rows.length === ref0.rows,
      unique: keys.size === rows.length,
      sorted,
    };
    const verified = checks.checksum && checks.bytes && checks.rows && checks.unique && checks.sorted;
    const missingDays = missingDaysOf(ref0.daysWithRows, yyyymm, today);
    const missingRows = rows.filter((r) => (r[4] ?? '') === '').length;
    const now = Date.now();
    const verifyError = verified
      ? null
      : `保存記録と一致しません（チェックサム:${checks.checksum ? 'OK' : 'NG'} バイト数:${checks.bytes ? 'OK' : 'NG'} 件数:${rows.length}/${ref0.rows} 重複なし:${checks.unique ? 'OK' : 'NG'} 並び順:${checks.sorted ? 'OK' : 'NG'}）`;
    const next: MonthlyCsvRef = {
      ...ref0,
      verified,
      verifyError,
      verifiedAt: verified ? (ref0.verified ? ref0.verifiedAt ?? now : now) : null,
      updatedAt: now,
    };
    if (verified !== ref0.verified || verifyError !== ref0.verifyError) {
      state.months[serial][yyyymm] = next;
      await writeMonthlyCsvState(ctx, state);
      await syncAnalysis(ctx, { serial, name: ident.name, groupName: ident.groupName, fileBase: ident.base }, next);
    }
    return {
      result: {
        yyyymm,
        month: monthLabel,
        status: verified ? 'unchanged' : 'verify_failed',
        fileName: ref0.fileName,
        fileId: ref0.fileId,
        rows: rows.length,
        bytes: dl.bytes.length,
        missingDays: missingDays.length,
        missingRows,
        verified,
        message: verified
          ? `再取得して保存記録と一致（${rows.length}件・${rows[0]?.[2] ?? '-'}〜${rows[rows.length - 1]?.[2] ?? '-'}・観測データのない日 ${missingDays.length}日）`
          : verifyError ?? '検証に失敗しました',
      },
      ref: next,
    };
  } catch (error) {
    const info = errorInfo(error);
    return { result: empty('verify_failed', `月次CSVを取得できませんでした: ${info.message}`), ref: ref0 };
  }
}

/** 旧方式（日次CSVから buildMonthly で作った月次CSV）を新しい状態へ取り込む */
export async function adoptMonthlyRef(ctx: BackupContext, ident: DeviceIdentity, ref: MonthlyRef): Promise<MonthlyCsvRef | null> {
  if (!ref.fileId) return null;
  try {
    const dl = await downloadBoxFile(ctx.env, ctx.store, ref.fileId);
    const rows = parseCsv(dl.bytes.toString('utf8'))
      .slice(1)
      .filter((r) => r.length >= 7 && r[2] !== '');
    const state = await readMonthlyCsvState(ctx);
    const prev = state.months[ident.serial]?.[ref.yyyymm] ?? null;
    const next: MonthlyCsvRef = {
      serial: ident.serial,
      yyyymm: ref.yyyymm,
      fileBase: ident.base,
      fileName: ref.fileName,
      fileId: ref.fileId,
      folderId: prev?.folderId ?? '',
      sha1: ref.sha1,
      sha256: ref.sha256,
      bytes: ref.bytes,
      rows: rows.length,
      channels: ref.channels,
      firstAt: rows[0]?.[2] ?? null,
      lastAt: rows[rows.length - 1]?.[2] ?? null,
      daysWithRows: [...new Set(rows.map((r) => r[2].slice(0, 10)))].sort(),
      emptyDays: prev?.emptyDays ?? [],
      missingRows: rows.filter((r) => (r[4] ?? '') === '').length,
      corrections: prev?.corrections ?? 0,
      recentCorrections: prev?.recentCorrections ?? [],
      historyFileId: prev?.historyFileId ?? null,
      historyRows: prev?.historyRows ?? 0,
      version: Math.max(ref.version, prev?.version ?? 0),
      verified: Boolean(ref.verified),
      verifyError: ref.verifyError,
      updatedAt: ref.generatedAt,
      verifiedAt: ref.verifiedAt,
      prevSha1: prev?.prevSha1 ?? null,
      prevSha256: prev?.prevSha256 ?? null,
      prevRows: prev?.prevRows ?? null,
    };
    state.months[ident.serial] = state.months[ident.serial] ?? {};
    state.months[ident.serial][ref.yyyymm] = next;
    await writeMonthlyCsvState(ctx, state);
    return next;
  } catch {
    return null;
  }
}

/* ================================ 旧日次CSVとの照合（削除はしない） ================================ */

function legacyDateOf(name: string): string | null {
  const compact = name.match(/_(\d{4})(\d{2})(\d{2})\.csv$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const dashed = name.match(/^ondotori_.+_(\d{4}-\d{2}-\d{2})\.csv$/);
  if (dashed) return dashed[1];
  return null;
}

export interface LegacyCheckFile {
  fileName: string;
  fileId: string;
  date: string;
  rows: number;
  matched: number;
  valueDiff: number;
  onlyInLegacy: number;
}

export interface LegacyCheckResult {
  serial: string;
  yyyymm: string;
  clean: boolean;
  legacy: { files: LegacyCheckFile[]; rows: number; truncated: boolean };
  monthly: { fileName: string; fileId: string; rows: number };
  matched: number;
  onlyInLegacy: number;
  valueDiff: number;
  onlyInMonthly: number;
  samples: Array<{ observedAt: string; channel: string; kind: 'only_legacy' | 'value_diff'; legacyValue: string; monthlyValue: string }>;
  message: string;
}

/**
 * 旧方式の日次CSV（Boxに残っているもの）と月次CSVの内容を照合する。読み取りだけで削除はしない。
 * clean=true なら「旧日次CSVの全行が月次CSVに同じ値で入っている」。
 */
export async function compareLegacyDaily(
  ctx: BackupContext,
  folderId: string,
  serial: string,
  yyyymm: string,
  cache: FolderFileCache,
): Promise<LegacyCheckResult> {
  const state = await readMonthlyCsvState(ctx);
  const ref = state.months[serial]?.[yyyymm] ?? null;
  const base: LegacyCheckResult = {
    serial,
    yyyymm,
    clean: false,
    legacy: { files: [], rows: 0, truncated: false },
    monthly: { fileName: ref?.fileName ?? '', fileId: ref?.fileId ?? '', rows: 0 },
    matched: 0,
    onlyInLegacy: 0,
    valueDiff: 0,
    onlyInMonthly: 0,
    samples: [],
    message: '',
  };
  if (!ref || !ref.fileId) {
    return { ...base, message: `${yyyymm.slice(0, 4)}年${Number(yyyymm.slice(4, 6))}月の月次CSVがありません。先に月次バックアップを実行してください。` };
  }
  const monthlyDl = await downloadBoxFile(ctx.env, ctx.store, ref.fileId);
  const monthlyRows = parseCsv(monthlyDl.bytes.toString('utf8'))
    .slice(1)
    .filter((r) => r.length >= 7 && r[2] !== '');
  const monthlyMap = new Map<string, string>();
  for (const r of monthlyRows) monthlyMap.set(`${r[2]}|${r[3]}`, r[4] ?? '');
  base.monthly.rows = monthlyRows.length;

  if (cache.files === null) cache.files = await listBoxFiles(ctx.env, ctx.store, folderId);
  const candidates = cache.files.filter((f) => {
    if (f.id === ref.fileId) return false;
    const d = legacyDateOf(f.name);
    return d !== null && yyyymmOf(d) === yyyymm;
  });
  const truncated = candidates.length > MAX_LEGACY_FILES;
  const files = candidates.slice(0, MAX_LEGACY_FILES);
  const legacyKeys = new Set<string>();
  const filesOut: LegacyCheckFile[] = [];
  let legacyRows = 0;
  let matched = 0;
  let onlyInLegacy = 0;
  let valueDiff = 0;
  const samples: LegacyCheckResult['samples'] = [];

  for (const f of files) {
    let parsed: string[][];
    try {
      const dl = await downloadBoxFile(ctx.env, ctx.store, f.id);
      parsed = parseCsv(dl.bytes.toString('utf8'));
    } catch {
      continue;
    }
    const rows = parsed.slice(1).filter((r) => r.length >= 7 && r[2] !== '' && (r[1] ?? '').toUpperCase() === serial.toUpperCase());
    const summary: LegacyCheckFile = { fileName: f.name, fileId: f.id, date: legacyDateOf(f.name) ?? '', rows: rows.length, matched: 0, valueDiff: 0, onlyInLegacy: 0 };
    for (const r of rows) {
      const key = `${r[2]}|${r[3]}`;
      legacyKeys.add(key);
      legacyRows += 1;
      const mv = monthlyMap.get(key);
      if (mv === undefined) {
        onlyInLegacy += 1;
        summary.onlyInLegacy += 1;
        if (samples.length < 5) samples.push({ observedAt: r[2], channel: r[3], kind: 'only_legacy', legacyValue: r[4] ?? '', monthlyValue: '' });
      } else if (mv !== (r[4] ?? '')) {
        valueDiff += 1;
        summary.valueDiff += 1;
        if (samples.length < 5) samples.push({ observedAt: r[2], channel: r[3], kind: 'value_diff', legacyValue: r[4] ?? '', monthlyValue: mv });
      } else {
        matched += 1;
        summary.matched += 1;
      }
    }
    filesOut.push(summary);
  }
  let onlyInMonthly = 0;
  for (const key of monthlyMap.keys()) if (!legacyKeys.has(key)) onlyInMonthly += 1;

  const clean = filesOut.length > 0 && onlyInLegacy === 0 && valueDiff === 0;
  const message =
    filesOut.length === 0
      ? 'この月の旧日次CSVはBoxの保存先フォルダに見つかりませんでした（照合の対象なし）。'
      : clean
        ? `旧日次CSV ${filesOut.length}ファイル（${legacyRows}件）は、すべて月次CSVと同じ値で含まれています。`
        : `旧日次CSV ${filesOut.length}ファイル（${legacyRows}件）のうち、月次CSVに無い行 ${onlyInLegacy}件・値の違い ${valueDiff}件があります。内容を確認してから削除を検討してください。`;
  return {
    serial,
    yyyymm,
    clean,
    legacy: { files: filesOut, rows: legacyRows, truncated },
    monthly: base.monthly,
    matched,
    onlyInLegacy,
    valueDiff,
    onlyInMonthly,
    samples,
    message,
  };
}

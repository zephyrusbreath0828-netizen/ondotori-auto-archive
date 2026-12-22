/**
 * v1.7.0: RTR500B／RTR-500 シリーズ対応（親機・子機の管理、専用APIの判定、CSV一括登録）
 *
 * DOM に依存しない純粋な定義（画面とサーバーの両方から import する）。
 * 実際の親機・子機の情報はソースコードに固定せず、画面（機器管理）から登録する。
 */

import { findModel, isDataSupported, seriesOf } from './models.js';

/* ================================ 通信方式 ================================ */

export type Rtr500Method = 'https' | 'ftp' | 'unknown';

export const RTR500_METHODS: Rtr500Method[] = ['https', 'ftp', 'unknown'];

export const METHOD_LABEL: Record<Rtr500Method, string> = {
  https: 'HTTPS',
  ftp: 'FTP',
  unknown: '不明（未確認）',
};

export function methodLabel(value: string | null | undefined): string {
  return METHOD_LABEL[(value as Rtr500Method) ?? 'unknown'] ?? METHOD_LABEL.unknown;
}

export function normaliseMethod(value: unknown): Rtr500Method {
  return value === 'https' || value === 'ftp' || value === 'unknown' ? value : 'unknown';
}

/* ================================ 親機の型式 ================================ */

export interface BaseModelSpec {
  id: string;
  label: string;
  series: 'rtr500b' | 'rtr500';
  /** RTR500B専用API（data-rtr500）の対象になり得る親機か */
  api: boolean;
  note: string;
}

export const RTR500_BASE_MODELS: BaseModelSpec[] = [
  {
    id: 'RTR500BW',
    label: 'RTR500BW',
    series: 'rtr500b',
    api: true,
    note: 'HTTPS送信の場合、RTR500B専用API（data-rtr500）で観測データを取得できます。',
  },
  {
    id: 'RTR500BM',
    label: 'RTR500BM',
    series: 'rtr500b',
    api: true,
    note: 'HTTPS送信の場合、RTR500B専用API（data-rtr500）で観測データを取得できます。',
  },
  {
    id: 'RTR500BC',
    label: 'RTR500BC',
    series: 'rtr500b',
    api: false,
    note: 'RTR500BCを親機とする構成は専用APIの対象外です（過去データはAPIで取得できません）。',
  },
  {
    id: 'RTR-500',
    label: 'RTR-500（旧シリーズ親機）',
    series: 'rtr500',
    api: false,
    note: '旧RTR-500シリーズの親機は専用APIの対象外です。',
  },
  {
    id: 'RTR-500NW',
    label: 'RTR-500NW（旧シリーズ親機）',
    series: 'rtr500',
    api: false,
    note: '旧RTR-500シリーズの親機は専用APIの対象外です。',
  },
  {
    id: 'RTR-500AW',
    label: 'RTR-500AW（旧シリーズ親機）',
    series: 'rtr500',
    api: false,
    note: '旧RTR-500シリーズの親機は専用APIの対象外です。',
  },
];

function baseKey(value: string): string {
  return value.replace(/[\s\-_（）()]/g, '').toUpperCase();
}

export function findBaseModel(model: string | null | undefined): BaseModelSpec | null {
  if (!model) return null;
  const key = baseKey(model);
  return RTR500_BASE_MODELS.find((spec) => baseKey(spec.id) === key || baseKey(spec.label) === key) ?? null;
}

export function baseModelLabel(model: string | null | undefined): string {
  const spec = findBaseModel(model);
  return spec ? spec.label : (model ?? '—');
}

/* ================================ API対応状況の判定 ================================ */

export type Rtr500ApiStatus =
  | 'tr7'
  | 'supported'
  | 'supported_unverified'
  | 'ftp'
  | 'base_bc'
  | 'base_old'
  | 'base_missing'
  | 'base_unregistered'
  | 'unsupported_other';

export interface RouteJudgement {
  status: Rtr500ApiStatus;
  /** 画面表示用の短いラベル */
  label: string;
  /** 非対応・要確認の理由（対応時は空） */
  reason: string;
  /** 専用API（または既存のTR7 API）で取得を試せるか */
  canFetch: boolean;
}

export interface RouteInput {
  /** 子機の型式（機種カタログの型番） */
  childModel?: string | null;
  /** 関連付けた親機のシリアル番号 */
  baseSerial?: string | null;
  /** 登録済み親機の型式 */
  baseModel?: string | null;
  /** 登録済み親機の通信方式 */
  method?: Rtr500Method | null;
  /** 親機管理に登録されているか（未指定は true 扱い） */
  baseRegistered?: boolean;
}

/**
 * 子機と親機の組み合わせから、観測データの取得経路を判定する。
 *  - TR7シリーズ: 既存の /v1/devices/data
 *  - RTR500B（HTTPS）／旧RTR-500シリーズの子機 + RTR500BW・RTR500BM（HTTPSまたは未確認）: /v1/devices/data-rtr500
 *  - FTP送信・RTR500BC・旧RTR-500シリーズの親機: 専用APIでは取得できない
 */
export function judgeRtr500Route(input: RouteInput): RouteJudgement {
  const childModel = input.childModel ?? null;
  if (isDataSupported(childModel)) {
    return { status: 'tr7', label: 'TR7シリーズ（既存API）', reason: '', canFetch: true };
  }

  const baseSerial = (input.baseSerial ?? '').trim().toUpperCase();
  const baseSpec = findBaseModel(input.baseModel);
  const baseModel = baseSpec?.id ?? (input.baseModel ?? '').trim();
  const method = normaliseMethod(input.method);

  if (!baseSerial) {
    return {
      status: 'base_missing',
      label: '親機未設定',
      reason: '親機が設定されていません。「機器一覧」で子機を編集し、「親機管理」に登録した親機を選んでください。',
      canFetch: false,
    };
  }
  if (input.baseRegistered === false) {
    return {
      status: 'base_unregistered',
      label: '親機が未登録',
      reason: `親機（${baseSerial}）が「親機管理」に登録されていません。親機を登録してから取得診断を実行してください。`,
      canFetch: false,
    };
  }
  if (!baseModel) {
    return {
      status: 'base_unregistered',
      label: '親機型式が未登録',
      reason: `親機（${baseSerial}）の型式が登録されていません。`,
      canFetch: false,
    };
  }
  if (baseSpec && !baseSpec.api) {
    if (baseSpec.id === 'RTR500BC') {
      return {
        status: 'base_bc',
        label: '非対応（RTR500BC）',
        reason: 'RTR500BC を親機とする構成は、専用APIで過去データを取得できません。',
        canFetch: false,
      };
    }
    return {
      status: 'base_old',
      label: '非対応（旧RTR-500シリーズ親機）',
      reason: '旧RTR-500シリーズの親機は専用APIの対象外です。RTR500BW／RTR500BM（HTTPS送信）が対象です。',
      canFetch: false,
    };
  }
  if (!baseSpec) {
    return {
      status: 'unsupported_other',
      label: '非対応（親機型式が対象外）',
      reason: `親機型式「${baseModel}」は専用APIの対象（RTR500BW／RTR500BM）ではありません。`,
      canFetch: false,
    };
  }

  // ここからは RTR500BW / RTR500BM が親機
  if (method === 'ftp') {
    return {
      status: 'ftp',
      label: '非対応（FTP送信）',
      reason: 'FTP送信のRTR500Bシリーズは専用APIで過去データを取得できません。HTTPS送信の設定が必要です。',
      canFetch: false,
    };
  }
  if (method === 'https') {
    return { status: 'supported', label: '専用API対応（HTTPS）', reason: '', canFetch: true };
  }
  return {
    status: 'supported_unverified',
    label: '要確認（通信方式が未確認）',
    reason: '通信方式が未確認です。HTTPSなら専用APIで取得できます。取得診断でAPI応答を確認してください。',
    canFetch: true,
  };
}

/* ================================ 保存データの形 ================================ */

export interface Rtr500BaseView {
  id: string;
  name: string;
  model: string;
  serial: string;
  method: Rtr500Method;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export interface Rtr500LinkHistoryView {
  baseSerial: string;
  baseModel: string;
  method: Rtr500Method;
  linkedAt: number;
  /** null = 現在もこの親機に紐付いている */
  unlinkedAt: number | null;
}

export interface Rtr500LinkView {
  serial: string;
  baseSerial: string;
  method: Rtr500Method;
  childModel: string;
  linkedAt: number;
  updatedAt: number;
  /** 親機の付け替え履歴（古い順） */
  history: Rtr500LinkHistoryView[];
}

export interface Rtr500UnitsResponse {
  bases: Rtr500BaseView[];
  links: Rtr500LinkView[];
  updatedAt: number;
}

/* ================================ 取得診断 ================================ */

export type Rtr500ZeroReason =
  | 'no_data_in_period'
  | 'api_unsupported'
  | 'auth_error'
  | 'base_missing'
  | 'parse_failed'
  | 'network_error'
  | 'unknown';

export const ZERO_REASON_LABEL: Record<Rtr500ZeroReason, string> = {
  no_data_in_period: '対象期間にデータなし',
  api_unsupported: 'API非対応',
  auth_error: '認証エラー',
  base_missing: '親機情報不足',
  parse_failed: 'データ解析失敗',
  network_error: '通信エラー',
  unknown: '原因未特定',
};

export interface Rtr500DiagnosisResponse {
  serial: string;
  checkedAt: number;
  from: string;
  to: string;
  /** 1. 親機情報の登録状態 */
  base: {
    registered: boolean;
    serial: string | null;
    model: string | null;
    name: string | null;
    method: Rtr500Method;
  };
  /** 2. 子機情報の登録状態 */
  child: {
    registered: boolean;
    model: string | null;
    name: string | null;
  };
  /** 3. API対応状況 */
  api: {
    status: Rtr500ApiStatus;
    label: string;
    reason: string;
    canFetch: boolean;
    endpoint: string | null;
  };
  /** 4. API接続結果 */
  connection: {
    attempted: boolean;
    ok: boolean;
    httpStatus: number | null;
    apiCode: number | string | null;
    message: string | null;
  };
  /** 5. API応答件数 */
  rawCount: number;
  /** 6. データ解析後の件数 */
  parsedCount: number;
  /** 7. 最新観測日時（UNIX秒） */
  latestAt: number | null;
  earliestAt: number | null;
  channels: string[];
  /** 8. エラー内容 */
  error: string | null;
  /** 取得件数が0件のときの分類 */
  zeroReason: Rtr500ZeroReason | null;
  zeroReasonLabel: string | null;
  ok: boolean;
  message: string;
}

/* ================================ CSV 一括登録 ================================ */

export interface Rtr500ImportRow {
  baseModel: string;
  baseSerial: string;
  childModel: string;
  childSerial: string;
  groupName: string;
  deviceName: string;
  method: Rtr500Method;
}

export interface ParsedCsvRow {
  line: number;
  row: Rtr500ImportRow;
}

export interface CsvParseResult {
  ok: boolean;
  message: string;
  rows: ParsedCsvRow[];
  warnings: string[];
}

const CSV_COLUMNS: Array<{ keys: string[]; field: keyof Rtr500ImportRow }> = [
  { keys: ['親機型式', 'basemodel', 'base_model'], field: 'baseModel' },
  { keys: ['親機シリアル番号', '親機シリアル', 'baseserial', 'base_serial'], field: 'baseSerial' },
  { keys: ['子機型式', 'childmodel', 'child_model'], field: 'childModel' },
  { keys: ['子機シリアル番号', '子機シリアル', 'childserial', 'child_serial'], field: 'childSerial' },
  { keys: ['グループ名', 'groupname', 'group_name', 'group'], field: 'groupName' },
  { keys: ['機器名', 'devicename', 'device_name', 'name'], field: 'deviceName' },
  { keys: ['通信方式', 'method'], field: 'method' },
];

/** 1行をセルへ（ダブルクォートと "" のエスケープに対応） */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === ',') {
      cells.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

export const RTR500_CSV_TEMPLATE = [
  '親機型式,親機シリアル番号,子機型式,子機シリアル番号,グループ名,機器名,通信方式',
  'RTR500BW,58580001,RTR502B,52BA0001,神山,給液タンクA,HTTPS',
  'RTR500BM,58580002,RTR503B,52BA0002,木沢,外気,不明',
  '',
].join('\r\n');

/** CSVテキストを解析する（ヘッダ行の列名で対応付け。列の順番は自由） */
export function parseRtr500Csv(input: string): CsvParseResult {
  const text = input.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  const warnings: string[] = [];

  let headerIndex = -1;
  let header: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === '') continue;
    header = splitCsvLine(lines[i]);
    headerIndex = i;
    break;
  }
  if (headerIndex < 0) return { ok: false, message: 'CSVに内容がありません。', rows: [], warnings };

  const columnIndex: Partial<Record<keyof Rtr500ImportRow, number>> = {};
  header.forEach((cell, index) => {
    const key = baseKey(cell);
    if (!key) return;
    for (const column of CSV_COLUMNS) {
      if (column.keys.some((name) => baseKey(name) === key) && columnIndex[column.field] === undefined) {
        columnIndex[column.field] = index;
      }
    }
  });

  const required: Array<{ field: keyof Rtr500ImportRow; label: string }> = [
    { field: 'baseModel', label: '親機型式' },
    { field: 'baseSerial', label: '親機シリアル番号' },
    { field: 'childModel', label: '子機型式' },
    { field: 'childSerial', label: '子機シリアル番号' },
  ];
  const missing = required.filter((item) => columnIndex[item.field] === undefined).map((item) => item.label);
  if (missing.length > 0) {
    return {
      ok: false,
      message: `CSVの見出し行に次の列がありません: ${missing.join('、')}。見出し行を含むCSVを読み込んでください（テンプレートを利用できます）。`,
      rows: [],
      warnings,
    };
  }

  const rows: ParsedCsvRow[] = [];
  const cellAt = (cells: string[], field: keyof Rtr500ImportRow): string => {
    const index = columnIndex[field];
    return index === undefined ? '' : (cells[index] ?? '').trim();
  };

  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '') continue;
    const cells = splitCsvLine(lines[i]);
    const methodRaw = cellAt(cells, 'method');
    const methodKey = methodRaw.toUpperCase();
    const method: Rtr500Method = methodKey === 'HTTPS' ? 'https' : methodKey === 'FTP' ? 'ftp' : 'unknown';
    if (methodRaw !== '' && method !== 'https' && method !== 'ftp') {
      warnings.push(`${i + 1}行目: 通信方式「${methodRaw}」は不明として扱います。`);
    }
    rows.push({
      line: i + 1,
      row: {
        baseModel: cellAt(cells, 'baseModel'),
        baseSerial: cellAt(cells, 'baseSerial').toUpperCase(),
        childModel: cellAt(cells, 'childModel').toUpperCase(),
        childSerial: cellAt(cells, 'childSerial').toUpperCase(),
        groupName: cellAt(cells, 'groupName'),
        deviceName: cellAt(cells, 'deviceName'),
        method,
      },
    });
  }

  if (rows.length === 0) return { ok: false, message: '見出し行の下に登録する行がありません。', rows: [], warnings };
  if (rows.length > 200) return { ok: false, message: '一度に取り込めるのは200行までです。分けて取り込んでください。', rows: [], warnings };
  return { ok: true, message: `${rows.length}行を読み込みました。`, rows, warnings };
}

export interface ImportPreviewItem {
  line: number;
  row: Rtr500ImportRow;
  /** 取り込めるか（false = 取り込み不可） */
  ok: boolean;
  problems: string[];
  base: { serial: string; exists: boolean; modelConflict: string | null };
  child: {
    serial: string;
    exists: boolean;
    /** このブラウザの機器一覧に無く、新規に追加する必要があるか */
    newDevice: boolean;
    modelConflict: string | null;
    linkedBaseSerial: string | null;
    linkedToSameBase: boolean;
  };
  /** 既存の情報と統合する候補か */
  merge: boolean;
}

export interface MiniDevice {
  serialNumber: string;
  model: string;
}

/**
 * 取り込み前の確認用。既存の機器（ブラウザの機器一覧・親機管理・関連付け）と突き合わせる。
 * 同じシリアル番号は新規登録せず、統合候補として表示する。
 */
export function buildImportPreview(
  rows: ParsedCsvRow[],
  devices: MiniDevice[],
  units: Rtr500UnitsResponse | null,
): ImportPreviewItem[] {
  const bases = units?.bases ?? [];
  const links = units?.links ?? [];
  const seenChild = new Set<string>();
  const seenBase = new Set<string>();
  return rows.map(({ line, row }) => {
    const problems: string[] = [];
    const serialPattern = /^[0-9A-Z]{8}$/;

    if (!serialPattern.test(row.baseSerial)) problems.push('親機シリアル番号は8文字の英数字で入力してください。');
    if (!serialPattern.test(row.childSerial)) problems.push('子機シリアル番号は8文字の英数字で入力してください。');
    if (row.baseSerial && row.baseSerial === row.childSerial) problems.push('親機と子機に同じシリアル番号は指定できません。');
    const baseSpec = findBaseModel(row.baseModel);
    if (!baseSpec) problems.push(`親機型式「${row.baseModel || '未入力'}」は対象機種ではありません（RTR500BW／RTR500BM／RTR500BC／RTR-500シリーズ）。`);
    const childSpec = row.childModel ? findModel(row.childModel) : null;
    if (!row.childModel) problems.push('子機型式が未入力です。');
    else if (!childSpec) problems.push(`子機型式「${row.childModel}」は機種カタログにありません。`);
    if (row.childModel && row.baseSerial && row.childModel === row.baseSerial) problems.push('子機型式にシリアル番号が入っていませんか。');
    if (seenChild.has(row.childSerial) && row.childSerial) problems.push('同じCSV内に同じ子機シリアル番号が複数あります。');
    if (row.childSerial) seenChild.add(row.childSerial);

    const base = bases.find((item) => item.serial === row.baseSerial);
    const device = devices.find((item) => item.serialNumber === row.childSerial);
    const link = links.find((item) => item.serial === row.childSerial);
    const baseConflict = base && baseSpec && base.model !== baseSpec.id ? `${base.model}` : null;
    const childConflict = device && childSpec && device.model !== childSpec.id ? device.model : null;
    if (baseConflict) problems.push(`親機 ${row.baseSerial} は既に ${baseConflict} として登録済みです（型式は変更しません）。`);
    if (childConflict) problems.push(`子機 ${row.childSerial} は既に ${childConflict} として登録済みです（型式は変更しません）。`);

    if (seenBase.has(row.baseSerial)) {
      // 同じ親機が複数行に出るのは通常（子機が複数）なので問題にしない
    }
    if (row.baseSerial) seenBase.add(row.baseSerial);

    const merge = Boolean(base) || Boolean(device) || Boolean(link);
    return {
      line,
      row,
      ok: problems.length === 0,
      problems,
      base: { serial: row.baseSerial, exists: Boolean(base), modelConflict: baseConflict },
      child: {
        serial: row.childSerial,
        exists: Boolean(device) || Boolean(link),
        newDevice: !device && !link,
        modelConflict: childConflict,
        linkedBaseSerial: link?.baseSerial ?? null,
        linkedToSameBase: Boolean(link && link.baseSerial === row.baseSerial),
      },
      merge,
    };
  });
}

export interface Rtr500ImportResultRow {
  line: number;
  childSerial: string;
  baseSerial: string;
  action: 'created' | 'merged' | 'kept' | 'error';
  message: string;
}

export interface Rtr500ImportResponse {
  rows: Rtr500ImportResultRow[];
  units: Rtr500UnitsResponse;
}

/** CSVの1行から子機の機器種別（models.ts の型番）を得る */
export function childModelId(model: string): string {
  return findModel(model)?.id ?? model.trim().toUpperCase();
}

/** 子機の系列（rtr500b / rtr500 / tr7 / other） */
export function childSeriesLabel(model: string | null | undefined): string {
  const series = seriesOf(model);
  if (series === 'tr7') return 'TR7シリーズ';
  if (series === 'rtr500b') return 'RTR500Bシリーズ';
  if (series === 'rtr500') return 'RTR-500シリーズ';
  return 'その他';
}

/** 画面とAPIで共有する型定義 */

import type { DeviceRole, SeriesId } from './lib/models';

export interface EnvStatus {
  apiKey: boolean;
  loginId: boolean;
  loginPass: boolean;
}

export interface SessionSetup {
  supabase: boolean;
  supabaseMissing: string[];
  cron: boolean;
}

export interface SessionInfo {
  authenticated: boolean;
  configured: boolean;
  env: EnvStatus;
  /** 未設定・形式違いの説明（値は含まれない） */
  envProblems?: string[];
  setup?: SessionSetup;
}

export interface SessionResponse extends SessionInfo {
  /** ログイン後にサーバーが返す認証済みセッションの有効期限（UNIX秒） */
  expiresAt?: number;
}

export type StepStatus = 'ok' | 'fail' | 'skip';

export interface CheckStep {
  id: string;
  label: string;
  status: StepStatus;
  httpStatus?: number;
  apiCode?: number | string;
  message: string;
}

export interface DeviceChannel {
  num: string;
  name: string;
  unit: string;
  value?: string;
}

export interface DeviceInfo {
  serial: string;
  model: string;
  name: string;
  unixtime?: number;
  battery?: string;
  rssi?: string;
  channels: DeviceChannel[];
}

export interface LatestInfo {
  count: number;
  firstUnixtime?: number;
  lastUnixtime?: number;
}

export interface TestResult {
  ok: boolean;
  steps: CheckStep[];
  device?: DeviceInfo;
  latest?: LatestInfo;
  checkedAt: string;
}

export interface ChannelMeta {
  num: string;
  name: string;
  unit: string;
}

export interface ObservationRow {
  unixtime: number;
  dataId?: string;
  ch1?: string;
  ch2?: string;
}

export interface ObservationResult {
  serial: string;
  model: string;
  name: string;
  timeDiff: number;
  dstFlg: string;
  channels: ChannelMeta[];
  rows: ObservationRow[];
  request: {
    from: number;
    to: number;
    limit: number;
  };
  truncated: boolean;
  httpStatus: number;
}

export type ApiErrorKind =
  | 'session'
  | 'config'
  | 'validation'
  | 'auth'
  | 'permission'
  | 'device'
  | 'empty'
  | 'rate'
  | 'upstream'
  | 'network';

export interface ApiErrorPayload {
  kind: ApiErrorKind;
  message: string;
  httpStatus?: number;
  apiCode?: number | string;
  hint?: string;
}

export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiErrorPayload };

export type AppStatus =
  | 'idle'
  | 'testing'
  | 'test_success'
  | 'test_failed'
  | 'fetching'
  | 'fetch_success'
  | 'fetch_failed';

/* ===== v1.0.0: 月次アーカイブ ===== */

export interface DeviceView {
  id: string;
  serialNumber: string;
  deviceName: string;
  location: string;
  ch1Name: string;
  ch2Name: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type DeviceJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
export type ArchiveJobStatus = 'pending' | 'running' | 'completed' | 'partial' | 'failed';

export interface JobDeviceView {
  serialNumber: string;
  deviceName: string;
  status: DeviceJobStatus;
  fetchedCount: number;
  savedCount: number;
  errorMessage: string | null;
}

export interface JobView {
  id: string;
  year: number;
  month: number;
  trigger: string;
  status: ArchiveJobStatus;
  startedAt: string;
  finishedAt: string | null;
  totalRecords: number;
  savedRecords: number;
  errorMessage: string | null;
  devices: JobDeviceView[];
}

export interface JobSummary {
  job: JobView;
  hasPending: boolean;
  reused?: boolean;
}

export interface MonthSummary {
  year: number;
  month: number;
  deviceCount: number;
  enabledCount: number;
  totalRows: number;
  perDevice: Array<{
    deviceId: string;
    serialNumber: string;
    deviceName: string;
    enabled: boolean;
    count: number;
  }>;
}

export interface DashboardSummary {
  summary: MonthSummary;
  lastJob: JobView | null;
  nextRun: { iso: string; label: string };
  months: Array<{ year: number; month: number }>;
  cronConfigured: boolean;
  timeBudgetMs: number;
}

export interface MonthRow {
  observedAt: string;
  serialNumber: string;
  deviceName: string;
  ch1: number | null;
  ch2: number | null;
}

export interface RowsPage {
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  rows: MonthRow[];
}

/* ===== v1.1.0: 月次CSV出力（データベース不使用） ===== */

/** 表示名を編集できる測定チャンネル（番号・単位はAPI応答に従う） */
export interface DeviceChannelName {
  key: string;
  label: string;
  unit: string;
}

/** 子機と親機の関連付け（同じ子機に複数の親機を保持できる） */
export interface ParentLink {
  serial: string;
  model: string;
}

export interface MonthlyDevice {
  id: string;
  serialNumber: string;
  deviceName: string;
  /** 型番（API の model 表記） */
  model: string;
  /** 分類（機種カタログから決まる。保存値は信用しない） */
  series: SeriesId;
  /** base = 親機（計測チャンネルなし） */
  role: DeviceRole;
  /** 設置グループ（WebStorage のグループ名に相当） */
  location: string;
  /** 親機との関連付け（複数可。移設・親機変更に対応） */
  parents: ParentLink[];
  /** 測定チャンネル（既定は機種、API応答があればそれに合わせる） */
  channels: DeviceChannelName[];
  /** 記録間隔（分）。null = 未設定（欠測件数を確定値として扱わない） */
  intervalMinutes: number | null;
  enabled: boolean;
  /**
   * v1.1.4: 通常表示（true）/ 通常非表示（false）。
   * ホーム画面の初期表示に出すかどうかだけを決める。登録情報・診断履歴は削除しない。
   * 全機器一斉診断の対象からは除外しない。未設定の既存データは true として扱う。
   */
  visibleByDefault: boolean;
  /** 登録元: 初期候補 / 手動追加 / WebStorage から取得 */
  source: 'initial' | 'manual' | 'api';
  /** 最後に WebStorage の機器一覧へ反映した日時（未確認は null） */
  lastSyncAt: string | null;
  updatedAt: string;
  /** 補足（別名・注意事項） */
  note: string;
}

/* ===== v1.1.1: WebStorage 登録機器と稼働状態 ===== */

export interface RegisteredDevice {
  serial: string;
  model: string;
  name: string;
  groupName: string;
  /** 現在値の最終測定時刻（UNIX秒） */
  unixtime: number | null;
  battery: string | null;
  rssi: string | null;
  channels: Array<{ num: string; name: string; unit: string }>;
  /** 親機情報（API の baseunit）。同じ子機が複数の親機配下にある場合は複数 */
  parents: ParentLink[];
}

export interface RegisteredDevicesResponse {
  devices: RegisteredDevice[];
  fetchedAt: number;
  total: number;
}

export interface DeviceStatusItem {
  serial: string;
  /** WebStorage に登録が見つかったか */
  found: boolean;
  apiModel: string | null;
  apiName: string | null;
  groupName: string | null;
  /** 現在値の最終測定時刻（UNIX秒） */
  currentAt: number | null;
  /** 記録データの最終日時（UNIX秒） */
  recordAt: number | null;
  /** 直近データの件数（最大300件） */
  recordCount: number | null;
  /** 直近データの間隔から推定した記録間隔（秒） */
  estimatedIntervalSeconds: number | null;
  battery: string | null;
  /** 直近データの最後の測定値（チャンネル順。E0〜E3 は通信エラー扱い） */
  lastValues: Array<string | null>;
  /** false = この機種は履歴データ（/devices/data）の対象外 */
  recordSupported: boolean;
  /** 個別の取得失敗理由（取得できた場合は null） */
  error: string | null;
}

export interface DeviceStatusResponse {
  checkedAt: number;
  items: DeviceStatusItem[];
}

export type DeviceHealth = 'normal' | 'delayed' | 'error' | 'stopped' | 'unknown';

export interface MonthlyPointDto {
  /** UNIX秒 */
  t: number;
  /** チャンネル順の測定値（APIの ch1..chN を配列化。E0〜E3 は null） */
  values: Array<string | null>;
}

export interface MonthlyChunkResponse {
  serial: string;
  from: number;
  to: number;
  rows: MonthlyPointDto[];
  count: number;
  /** サーバーが内部で何回APIを呼んだか */
  pages: number;
  /** false = API件数上限により取得が途中終了（欠測とは別物） */
  complete: boolean;
  firstAt: number | null;
  lastAt: number | null;
}

export type MonthlyStatus = 'ok' | 'partial' | 'failed';

/* ===== v1.1.3: 手動診断 ===== */

/** API接続状態（成功／失敗／未確認） */
export type DiagnosisApiState = 'ok' | 'fail' | 'unknown';

/** 観測データ取得可否 */
export type DiagnosisDataState = 'ok' | 'past' | 'none' | 'fail' | 'unsupported' | 'unknown';

/** 診断時にAPIから取得した内容（機密情報は含まない） */
export interface DiagnosisDetail {
  found: boolean;
  currentAt: number | null;
  recordAt: number | null;
  recordCount: number | null;
  battery: string | null;
  intervalSeconds: number | null;
  intervalBasis: 'setting' | 'estimated' | 'none';
  lastValues: Array<string | null>;
  recordSupported: boolean;
}

/** 1台分の診断結果（localStorage に保存する前回診断結果） */
export interface DiagnosisRecord {
  serial: string;
  /** 最終診断日時（UNIX秒） */
  lastDiagnosedAt: number;
  api: DiagnosisApiState;
  health: DeviceHealth;
  data: DiagnosisDataState;
  errorKind: string | null;
  errorMessage: string | null;
  healthReason: string;
  dataMessage: string;
  detail: DiagnosisDetail | null;
}

export interface DeviceMonthResult {
  deviceId: string;
  serialNumber: string;
  deviceName: string;
  model: string;
  year: number;
  month: number;
  status: MonthlyStatus;
  message: string;
  chunks: number;
  truncatedChunks: number;
  records: number;
  duplicates: number;
  /** null = 記録間隔が未設定のため欠測を算定していない */
  missing: number | null;
  /** null = 記録間隔が未設定 */
  theoretical: number | null;
  /** null = 記録間隔が未設定 */
  gapCount: number | null;
  errorValues: number;
  firstAt: number | null;
  lastAt: number | null;
  fileName: string;
  /** 取得に失敗した場合は null（不完全なデータを完全版として扱わない） */
  csv: string | null;
}

/* ===== v1.2.0: Box 連携 ===== */

export type BoxConnectionState = 'connected' | 'disconnected' | 'expired' | 'error' | 'insufficient';

export interface BoxTestStepView {
  id: string;
  label: string;
  status: 'ok' | 'fail' | 'skip';
  message: string;
}

export interface BoxAccountView {
  id: string;
  name: string;
  login: string;
}

export interface BoxFolderRef {
  id: string;
  name: string;
}

export interface BoxBackupView {
  at: number;
  ok: boolean;
  kind: 'test';
  fileName: string;
  fileId: string | null;
  bytes: number;
  message: string;
}

export interface BoxTestView {
  at: number;
  ok: boolean;
  fileName: string;
  fileId: string | null;
  sha1: string | null;
  bytes: number | null;
  message: string;
  steps: BoxTestStepView[];
}

export interface BoxErrorView {
  code: string;
  message: string;
  at: number;
}

export interface BoxConnectionView {
  state: BoxConnectionState;
  account: BoxAccountView | null;
  connectedAt: number | null;
  lastAuthAt: number | null;
  lastCheckedAt: number | null;
  folder: BoxFolderRef | null;
  lastBackup: BoxBackupView | null;
  lastTest: BoxTestView | null;
  lastError: BoxErrorView | null;
}

export interface BoxStatusResponse {
  configured: boolean;
  missing: string[];
  problems: string[];
  storage: 'upstash' | 'file' | null;
  suggestedRedirectUri: string | null;
  connection: BoxConnectionView;
}

export interface BoxFolderInfoView {
  id: string;
  name: string;
  parentId: string | null;
  canUpload: boolean | null;
}

export interface BoxFoldersResponse {
  folder: BoxFolderInfoView;
  parentId: string | null;
  folders: BoxFolderRef[];
  fetchedAt: number;
}

export interface BoxSelectFolderResponse {
  folder: BoxFolderRef | null;
  canUpload: boolean | null;
  /** v1.6.1: 保存後に読み直して確認できたフォルダ（true のときだけ保存成功） */
  persisted?: boolean;
  /** v1.6.1: 変更前の保存先 */
  previousFolder?: BoxFolderRef | null;
}

export interface BoxTestUploadResponse {
  at: number;
  ok: boolean;
  message: string;
  fileName: string;
  fileId: string | null;
  sha1: string | null;
  bytes: number | null;
  steps: BoxTestStepView[];
}

export interface BoxCheckResponse {
  connection: BoxConnectionView;
}

/* ===== v1.3.0: 自動バックアップ（Supabaseを使わず Box へ直接保存） ===== */

export interface BackupTargetDeviceView {
  serial: string;
  name: string;
  groupName?: string;
  enabled: boolean;
  intervalHours: number | null;
}

export interface BackupFailureView {
  from: number;
  to: number;
  code: string;
  message: string;
  at: number;
  attempts: number;
}

export interface BackupDeviceStateView {
  serial: string;
  name: string;
  enabled: boolean;
  intervalHours: number;
  lastAttemptAt: number | null;
  lastFetchAt: number | null;
  lastBackupAt: number | null;
  coveredUntil: number | null;
  nextRunAt: number | null;
  savedRows: number;
  correctedRows: number;
  missingRows: number;
  daysWithoutData: number;
  lastError: { code: string; message: string; at: number; from?: number; to?: number } | null;
  failures: BackupFailureView[];
}

export interface BackupRecentFileView {
  serial: string;
  date: string;
  fileId: string;
  fileName: string;
  sha256: string;
  rows: number;
  bytes: number;
  firstAt: string | null;
  lastAt: string | null;
  verifiedAt: number;
}

export interface BackupRunFileView {
  serial: string;
  date: string;
  fileName: string;
  fileId: string;
  rows: number;
  verified: boolean;
  verifyError: string | null;
  verifiedAt: number | null;
}

export interface BackupRunHistoryDeviceView {
  serial: string;
  name: string;
  status: 'ok' | 'partial' | 'failed' | 'skipped';
  daysProcessed: number;
  rowsAdded: number;
  rowsCorrected: number;
  missingRows: number;
  message: string;
  files: BackupRunFileView[];
}

/** v1.3.0: バックアップ履歴の1回分（BOX画面「バックアップ履歴」で表示） */
export interface BackupRunHistoryView {
  at: number;
  finishedAt: number;
  trigger: 'cron' | 'manual' | 'retry';
  status: 'success' | 'partial' | 'failed' | 'skipped';
  message: string;
  devices: BackupRunHistoryDeviceView[];
}

export interface BackupSettingsView {
  enabled: boolean;
  intervalHours: number;
  overlapHours: number;
  initialLookbackHours: number;
  devices: BackupTargetDeviceView[];
  updatedAt: number;
}

export interface BackupStatusResponse {
  configured: boolean;
  missing: string[];
  problems: string[];
  storage: 'upstash' | 'file' | null;
  corrupt: boolean;
  box: { connected: boolean; folder: BoxFolderRef | null };
  cron: { secretConfigured: boolean; schedule: string; scheduleLabel: string; hobbyNote: string };
  settings: BackupSettingsView;
  nextRunAt: number | null;
  running: boolean;
  lastRunAt: number | null;
  lastRunStatus: 'success' | 'partial' | 'failed' | 'skipped' | null;
  lastRunMessage: string | null;
  lastFetchAt: number | null;
  lastBackupAt: number | null;
  lastError: { code: string; message: string; at: number } | null;
  totals: { savedRows: number; correctedRows: number; missingRows: number };
  devices: BackupDeviceStateView[];
  recentFiles: BackupRecentFileView[];
  runs: BackupRunHistoryView[];
}

export interface BackupSettingsSaveResponse {
  saved: boolean;
  settings: BackupSettingsView;
}

export interface BackupRunDeviceView {
  serial: string;
  name: string;
  status: 'ok' | 'partial' | 'failed' | 'skipped';
  daysProcessed: number;
  rowsAdded: number;
  rowsCorrected: number;
  missingRows: number;
  message: string;
  failures: Array<{ from: number; to: number; code: string; message: string }>;
}

export interface BackupRunResponse {
  status: 'success' | 'partial' | 'failed' | 'skipped' | 'busy';
  trigger: 'manual' | 'retry' | 'cron';
  startedAt: number;
  finishedAt: number;
  message: string;
  devices: BackupRunDeviceView[];
  needsResume: boolean;
  totals: { savedRows: number; correctedRows: number; missingRows: number };
  lastBackupAt: number | null;
  lastFetchAt: number | null;
  chained?: boolean;
  folder?: BoxFolderRef;
}

export interface BackupVerifyResultItem {
  serial: string;
  date: string;
  fileId: string | null;
  fileName: string;
  ok: boolean;
  checks: { checksum: boolean; rows: boolean; period: boolean } | null;
  rows?: number;
  expectedRows?: number;
  firstAt?: string | null;
  lastAt?: string | null;
  message: string;
}

export interface BackupVerifyResponse {
  checked: number;
  passed: number;
  failed: number;
  results: BackupVerifyResultItem[];
  message?: string;
}

/* ===== v1.4.0: 月次CSV・解析用Excel（Box に保存した日次CSVから生成） ===== */

export interface AnalysisMonthlyView {
  yyyymm: string;
  month: string;
  fileName: string;
  fileId: string;
  rows: number;
  bytes: number;
  channels: number;
  daysCovered: number;
  missingDays: string[];
  missingRows: number;
  verified: boolean;
  verifyError: string | null;
  generatedAt: number;
  verifiedAt: number | null;
  stale: boolean;
}

export interface AnalysisExcelSheetView {
  name: string;
  rows: number;
}

export interface AnalysisExcelPartView {
  fileName: string;
  fileId: string;
  sha1: string;
  sha256: string;
  bytes: number;
  rows: number;
  sheets: AnalysisExcelSheetView[];
  verified: boolean;
  verifyError: string | null;
  version: number;
}

export interface AnalysisExcelView {
  serial: string;
  year: number;
  fileName: string;
  folderId: string;
  folderName: string;
  parts: AnalysisExcelPartView[];
  rows: number;
  sheets: AnalysisExcelSheetView[];
  verified: boolean;
  generatedAt: number;
  savedAt: number;
  verifiedAt: number | null;
}

export interface AnalysisHistoryFileView {
  fileName: string;
  fileId: string;
  rows: number;
  verified: boolean;
}

export interface AnalysisHistoryView {
  at: number;
  kind: 'monthly' | 'excel_generate' | 'excel_save' | 'excel_update';
  serial: string;
  name: string;
  period: string;
  status: 'success' | 'partial' | 'failed';
  message: string;
  files: AnalysisHistoryFileView[];
}

export interface AnalysisStatusResponse {
  configured: boolean;
  missing: string[];
  problems: string[];
  storage: 'upstash' | 'file' | null;
  box: { connected: boolean; folder: BoxFolderRef | null; excelFolder: BoxFolderRef | null };
  excelUpdateEnabled: boolean;
  canEnableUpdate: boolean;
  devices: Array<{ serial: string; name: string; groupName: string }>;
  serial: string | null;
  year: number | null;
  monthly: AnalysisMonthlyView[];
  excel: AnalysisExcelView | null;
  history: AnalysisHistoryView[];
}

export interface AnalysisMonthlyResultView {
  yyyymm: string;
  month: string;
  status: 'ok' | 'unchanged' | 'skipped' | 'failed' | 'verify_failed';
  fileName: string;
  fileId: string;
  rows: number;
  bytes: number;
  missingDays: number;
  missingRows: number;
  verified: boolean;
  message: string;
}

export interface AnalysisMonthlyResponse {
  serial: string;
  name: string;
  year: number;
  folder: BoxFolderRef;
  results: AnalysisMonthlyResultView[];
  generated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  message: string;
}

export interface AnalysisExcelGenerateResponse {
  serial: string;
  name: string;
  year: number;
  fileName: string;
  partCount: number;
  rows: number;
  channels: Array<{ name: string; unit: string; label: string }>;
  monthsUsed: string[];
  notGeneratedMonths: string[];
  files: Array<{ fileName: string; rows: number; bytes: number; sha256: string; sheets: AnalysisExcelSheetView[] }>;
  sheets: AnalysisExcelSheetView[];
  warnings: string[];
  message: string;
  generatedAt: number;
}

export interface AnalysisExcelSaveResponse {
  saved: boolean;
  updated: boolean;
  unchanged: boolean;
  verified: boolean;
  folder: BoxFolderRef;
  parts: Array<{ fileName: string; fileId: string; rows: number; verified: boolean; verifyError?: string | null }>;
  rows: number;
  sheets: AnalysisExcelSheetView[];
  message: string;
}


/* ===== v1.5.0: ホーム「月次バックアップ」・保存データ ===== */

export type MonthlyStage = 'fetch' | 'generate' | 'save' | 'verify' | 'done';

export interface MonthlyBackupDeviceView {
  serial: string;
  fileBase: string;
  name: string;
  groupName: string;
  phase: 'days' | 'monthly' | 'done';
  stage: MonthlyStage;
  startDate: string;
  endDate: string;
  nextDate: string | null;
  /** v1.6.0: この実行で月次CSVへ取り込む日（未取得の日。今月は今日を含む） */
  dates?: string[];
  dayCursor?: number;
  daysTotal: number;
  daysDone: number;
  daysFailed: number;
  fetchedRows: number;
  rowsAdded: number;
  rowsCorrected: number;
  missingRows: number;
  filesSaved: number;
  filesVerified: number;
  fetchOk: boolean;
  saveOk: boolean;
  monthly: {
    status: string;
    fileName: string;
    fileId: string;
    rows: number;
    verified: boolean;
    missingDays: number;
    missingRows: number;
    message: string;
  } | null;
  /** v1.7.0: 取得経路（tr7 = 既存API / rtr500 = RTR500B専用API / unsupported = 取得できない） */
  apiRoute?: 'tr7' | 'rtr500' | 'unsupported';
  baseSerial?: string | null;
  childModel?: string | null;
  apiLabel?: string;
  apiReason?: string;
  status: 'running' | 'ok' | 'partial' | 'failed' | 'skipped';
  message: string;
  errors: string[];
  startedAt: number;
  finishedAt: number | null;
}

export interface MonthlyBackupJobView {
  jobId: string;
  trigger: 'manual' | 'retry';
  retryOf: string | null;
  year: number;
  month: number;
  yyyymm: string;
  status: 'running' | 'completed' | 'partial' | 'failed';
  startedAt: number;
  finishedAt: number | null;
  updatedAt: number;
  folder: BoxFolderRef | null;
  devices: MonthlyBackupDeviceView[];
  message: string;
}

export interface MonthlyBackupStatusResponse {
  configured: boolean;
  missing: string[];
  problems: string[];
  box: { connected: boolean; folder: BoxFolderRef | null };
  running: boolean;
  job: MonthlyBackupJobView | null;
  history: MonthlyBackupJobView[];
}

export interface DataDailyFileView {
  serial: string;
  name: string;
  groupName: string;
  date: string;
  fileName: string;
  fileId: string;
  rows: number;
  bytes: number;
  verified: boolean;
  verifiedAt: number | null;
  firstAt: string | null;
  lastAt: string | null;
}

export interface DataMonthlyFileView {
  serial: string;
  name: string;
  groupName: string;
  yyyymm: string;
  fileName: string;
  fileId: string;
  rows: number;
  bytes: number;
  verified: boolean;
  verifiedAt: number | null;
  generatedAt: number;
  daysCovered: number;
  missingDays: number;
  missingDayList?: string[];
  missingRows: number;
  verifyError: string | null;
  /** v1.6.0: 月次CSVへ継続統合した回数・訂正件数・訂正履歴の行数 */
  version?: number;
  corrections?: number;
  historyRows?: number;
  updatedAt?: number;
  schedule?: string;
}

export interface LegacyDailyMonthView {
  serial: string;
  name: string;
  groupName: string;
  yyyymm: string;
  files: number;
  rows: number;
}

export interface DataFilesResponse {
  box: { connected: boolean; folder: BoxFolderRef | null };
  devices: Array<{ serial: string; name: string; groupName: string }>;
  monthly: DataMonthlyFileView[];
  /** v1.6.0: 旧方式で保存済みの日次CSV（自動削除しない）。件数の概要だけを返す */
  legacyDaily: { count: number; rows: number; months: LegacyDailyMonthView[]; note: string };
}

export interface DataLegacyCheckResponse {
  serial: string;
  yyyymm: string;
  clean: boolean;
  legacy: {
    files: Array<{ fileName: string; fileId: string; date: string; rows: number; matched: number; valueDiff: number; onlyInLegacy: number }>;
    rows: number;
    truncated: boolean;
  };
  monthly: { fileName: string; fileId: string; rows: number };
  matched: number;
  onlyInLegacy: number;
  valueDiff: number;
  onlyInMonthly: number;
  samples: Array<{ observedAt: string; channel: string; kind: 'only_legacy' | 'value_diff'; legacyValue: string; monthlyValue: string }>;
  message: string;
}

export interface DataPreviewResponse {
  fileName: string;
  serial: string;
  kind: 'daily' | 'monthly';
  totalRows: number;
  bytes: number;
  header: string[];
  rows: string[][];
  shown: number;
}

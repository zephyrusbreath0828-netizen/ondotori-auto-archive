/** 画面とAPIで共有する型定義 */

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

export interface MonthlyDevice {
  id: string;
  serialNumber: string;
  deviceName: string;
  location: string;
  ch1Name: string;
  ch2Name: string;
  /** 記録間隔（分）。1分・30日なら理論値 43,200 件 */
  intervalMinutes: number;
  enabled: boolean;
  updatedAt: string;
}

export interface MonthlyPointDto {
  /** UNIX秒 */
  t: number;
  ch1: string | null;
  ch2: string | null;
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

export interface DeviceMonthResult {
  deviceId: string;
  serialNumber: string;
  deviceName: string;
  year: number;
  month: number;
  status: MonthlyStatus;
  message: string;
  chunks: number;
  truncatedChunks: number;
  records: number;
  duplicates: number;
  missing: number;
  theoretical: number;
  gapCount: number;
  errorValues: number;
  firstAt: number | null;
  lastAt: number | null;
  fileName: string;
  /** 取得に失敗した場合は null（不完全なデータを完全版として扱わない） */
  csv: string | null;
}

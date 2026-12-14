/** 画面とAPIで共有する型定義 */

export interface EnvStatus {
  apiKey: boolean;
  loginId: boolean;
  loginPass: boolean;
}

export interface SessionInfo {
  authenticated: boolean;
  configured: boolean;
  env: EnvStatus;
  /** 未設定・形式違いの説明（値は含まれない） */
  envProblems?: string[];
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

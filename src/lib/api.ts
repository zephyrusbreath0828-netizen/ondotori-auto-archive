import type { ApiErrorKind, ApiResponse } from '../types';

export class ApiClientError extends Error {
  readonly kind: ApiErrorKind;
  readonly httpStatus?: number;
  readonly apiCode?: number | string;
  readonly hint?: string;

  constructor(
    kind: ApiErrorKind,
    message: string,
    options: { httpStatus?: number; apiCode?: number | string; hint?: string } = {},
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.kind = kind;
    this.httpStatus = options.httpStatus;
    this.apiCode = options.apiCode;
    this.hint = options.hint;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiClientError(
      'network',
      'サーバーに接続できませんでした。通信環境を確認してください。',
    );
  }

  let payload: ApiResponse<T> | null = null;
  try {
    payload = (await response.json()) as ApiResponse<T>;
  } catch {
    payload = null;
  }

  if (!payload || typeof payload !== 'object' || !('ok' in payload)) {
    throw new ApiClientError(
      'upstream',
      `サーバーが想定外の応答を返しました（HTTP ${response.status}）。`,
    );
  }

  if (!payload.ok) {
    throw new ApiClientError(payload.error.kind, payload.error.message, {
      httpStatus: payload.error.httpStatus ?? response.status,
      apiCode: payload.error.apiCode,
      hint: payload.error.hint,
    });
  }

  return payload.data;
}

import type {
  AnalysisExcelGenerateResponse,
  AnalysisExcelSaveResponse,
  AnalysisMonthlyResponse,
  AnalysisStatusResponse,
  BackupRunResponse,
  BackupSettingsSaveResponse,
  BackupStatusResponse,
  BackupVerifyResponse,
  BoxCheckResponse,
  BoxFolderRef,
  BoxFoldersResponse,
  BoxSelectFolderResponse,
  BoxStatusResponse,
  BoxTestUploadResponse,
  DashboardSummary,
  DeviceStatusResponse,
  DeviceView,
  JobSummary,
  MonthRow,
  MonthlyChunkResponse,
  ObservationResult,
  RegisteredDevicesResponse,
  RowsPage,
  SessionInfo,
  TestResult,
  DataFilesResponse,
  DataLegacyCheckResponse,
  DataPreviewResponse,
  MonthlyBackupJobView,
  MonthlyBackupStatusResponse,
} from '../types';
import type {
  Rtr500ApiStatus,
  Rtr500DiagnosisResponse,
  Rtr500ImportResponse,
  Rtr500ImportRow,
  Rtr500Method,
  Rtr500UnitsResponse,
} from './rtr500';

export const api = {
  session: () => request<SessionInfo>('/api/session'),
  login: (password: string) =>
    request<{ authenticated: boolean }>('/api/session', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  logout: () =>
    request<{ authenticated: boolean }>('/api/session', { method: 'DELETE' }),
  testConnection: (serial: string) =>
    request<TestResult>('/api/test-connection', {
      method: 'POST',
      body: JSON.stringify({ serial }),
    }),
  observations: (input: { serial: string; from: number; to: number }) =>
    request<ObservationResult>('/api/observations', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  /* ===== v1.0.0 ===== */
  devices: () => request<{ devices: DeviceView[] }>('/api/devices'),
  createDevice: (input: {
    serialNumber: string;
    deviceName: string;
    location: string;
    ch1Name: string;
    ch2Name: string;
  }) => request<{ device: DeviceView }>('/api/devices', { method: 'POST', body: JSON.stringify(input) }),
  updateDevice: (input: {
    id: string;
    deviceName?: string;
    location?: string;
    ch1Name?: string;
    ch2Name?: string;
    enabled?: boolean;
    serialNumber?: string;
  }) => request<{ device: DeviceView }>('/api/devices', { method: 'PATCH', body: JSON.stringify(input) }),

  summary: (year: number, month: number) =>
    request<DashboardSummary>(`/api/archive?action=summary&year=${year}&month=${month}`),
  runArchive: (input: { year?: number; month?: number; deviceIds?: string[]; jobId?: string }) =>
    request<JobSummary>('/api/archive?action=run', { method: 'POST', body: JSON.stringify(input) }),
  retryArchive: (jobId: string) =>
    request<JobSummary>('/api/archive?action=retry', { method: 'POST', body: JSON.stringify({ jobId }) }),
  jobs: (limit = 20) =>
    request<{ jobs: import('../types').JobView[]; lastFinished: import('../types').JobView | null }>(
      `/api/archive?action=jobs&limit=${limit}`,
    ),
  /* ===== v1.1.0 ===== */
  monthlyChunk: (input: { serial: string; from: number; to: number }) =>
    request<MonthlyChunkResponse>('/api/monthly/chunk', { method: 'POST', body: JSON.stringify(input) }),

  /* ===== v1.1.1: WebStorage 登録機器・稼働状態 ===== */
  registeredDevices: () => request<RegisteredDevicesResponse>('/api/monthly/registered'),
  deviceStatus: (serials: string[]) =>
    request<DeviceStatusResponse>('/api/monthly/status', { method: 'POST', body: JSON.stringify({ serials }) }),

  rows: (input: { year: number; month: number; deviceId: string; offset?: number; limit?: number }) =>
    request<RowsPage>(
      `/api/archive?action=rows&year=${input.year}&month=${input.month}&deviceId=${encodeURIComponent(
        input.deviceId,
      )}&offset=${input.offset ?? 0}&limit=${input.limit ?? 2000}`,
    ),


  /* ===== v1.2.0: Box 連携（認証情報はサーバー側のみ。ブラウザは状態だけを受け取る） ===== */
  boxStatus: () => request<BoxStatusResponse>('/api/box/status'),
  boxConnect: () =>
    request<{ authorizeUrl: string }>('/api/box/connect', { method: 'POST', body: JSON.stringify({}) }),
  boxDisconnect: () =>
    request<{ disconnected: boolean; revoked: boolean }>('/api/box/disconnect', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  boxCheck: () =>
    request<BoxCheckResponse>('/api/box/check', { method: 'POST', body: JSON.stringify({}) }),
  boxFolders: (folderId: string) =>
    request<BoxFoldersResponse>(`/api/box/folders?folderId=${encodeURIComponent(folderId)}`),
  boxSelectFolder: (folderId: string) =>
    request<BoxSelectFolderResponse>('/api/box/folder', { method: 'POST', body: JSON.stringify({ folderId }) }),
  boxTestUpload: () =>
    request<BoxTestUploadResponse>('/api/box/test-upload', { method: 'POST', body: JSON.stringify({}) }),
  boxDeleteTestFile: (fileId: string) =>
    request<{ deleted: boolean; fileId: string }>('/api/box/test-file/delete', {
      method: 'POST',
      body: JSON.stringify({ fileId, confirm: true }),
    }),

  /* ===== v1.3.0: 自動バックアップ（Supabaseを使わず Box へ直接保存） ===== */
  backupStatus: () => request<BackupStatusResponse>('/api/backup/status'),
  backupSaveSettings: (input: {
    enabled?: boolean;
    intervalHours?: number;
    overlapHours?: number;
    initialLookbackHours?: number;
    devices?: Array<{ serial: string; name?: string; enabled?: boolean; intervalHours?: number | null }>;
  }) => request<BackupSettingsSaveResponse>('/api/backup/settings', { method: 'POST', body: JSON.stringify(input) }),
  backupRun: () => request<BackupRunResponse>('/api/backup/run', { method: 'POST', body: JSON.stringify({}) }),
  backupRetry: () => request<BackupRunResponse>('/api/backup/retry', { method: 'POST', body: JSON.stringify({}) }),
  backupVerify: (date?: string) =>
    request<BackupVerifyResponse>('/api/backup/verify', { method: 'POST', body: JSON.stringify(date ? { date } : {}) }),

  /* ===== v1.4.0: 月次CSV・解析用Excel ===== */
  analysisStatus: (input: { serial?: string | null; year?: number | null } = {}) => {
    const query = new URLSearchParams();
    if (input.serial) query.set('serial', input.serial);
    if (input.year) query.set('year', String(input.year));
    const qs = query.toString();
    return request<AnalysisStatusResponse>(`/api/analysis/status${qs ? `?${qs}` : ''}`);
  },
  analysisMonthly: (input: { serial: string; year: number; months?: number[] }) =>
    request<AnalysisMonthlyResponse>('/api/analysis/monthly', { method: 'POST', body: JSON.stringify(input) }),
  analysisExcelGenerate: (input: { serial: string; year: number }) =>
    request<AnalysisExcelGenerateResponse>('/api/analysis/excel', { method: 'POST', body: JSON.stringify(input) }),
  analysisExcelSave: (input: { serial: string; year: number; update?: boolean }) =>
    request<AnalysisExcelSaveResponse>('/api/analysis/excel/save', { method: 'POST', body: JSON.stringify(input) }),
  analysisExcelFolder: (folderId: string) =>
    request<{ excelFolder: BoxFolderRef | null; message: string }>('/api/analysis/excel/folder', {
      method: 'POST',
      body: JSON.stringify({ folderId }),
    }),
  analysisUpdatePolicy: (enabled: boolean) =>
    request<{ excelUpdateEnabled: boolean; verifiedCount: number; message: string }>('/api/analysis/update-policy', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),

  /* ===== v1.5.0: ホームの月次バックアップ・保存データ ===== */
  monthlyBackupStatus: () => request<MonthlyBackupStatusResponse>('/api/monthly-backup/status'),
  monthlyBackupRun: (input: { year?: number; month?: number; serials?: string[]; jobId?: string; retryOf?: string }) =>
    request<MonthlyBackupJobView>('/api/monthly-backup/run', { method: 'POST', body: JSON.stringify(input) }),
  dataFiles: () => request<DataFilesResponse>('/api/data/files'),
  dataPreview: (kind: 'daily' | 'monthly', fileId: string) =>
    request<DataPreviewResponse>(`/api/data/preview?kind=${kind}&fileId=${encodeURIComponent(fileId)}`),
  dataLegacyCheck: (input: { serial: string; yyyymm: string }) =>
    request<DataLegacyCheckResponse>('/api/data/legacy-check', { method: 'POST', body: JSON.stringify(input) }),
  /* ===== v1.7.0: RTR500B／RTR-500シリーズ対応 ===== */
  rtr500Units: () => request<Rtr500UnitsResponse>('/api/rtr500/units'),
  rtr500SaveBase: (input: {
    id?: string;
    name: string;
    model: string;
    serial: string;
    method: Rtr500Method;
    note: string;
  }) =>
    request<{ base: { id: string; name: string; model: string; serial: string; method: Rtr500Method; note: string }; units: Rtr500UnitsResponse }>(
      '/api/rtr500/units',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  rtr500DeleteBase: (id: string) =>
    request<{ removed: boolean; name: string; units: Rtr500UnitsResponse }>(
      `/api/rtr500/units?id=${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  rtr500SetLink: (input: { serial: string; baseSerial: string; childModel?: string; method?: Rtr500Method }) =>
    request<{ units: Rtr500UnitsResponse }>('/api/rtr500/links', { method: 'POST', body: JSON.stringify(input) }),
  rtr500Import: (rows: Array<Rtr500ImportRow & { line: number }>) =>
    request<Rtr500ImportResponse>('/api/rtr500/import', { method: 'POST', body: JSON.stringify({ rows }) }),
  rtr500Diagnose: (input: { serial: string; from?: string; to?: string; baseSerial?: string }) =>
    request<Rtr500DiagnosisResponse & { api: { status: Rtr500ApiStatus } }>('/api/rtr500/diagnose', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  dataFileUrl: (kind: 'daily' | 'monthly', fileId: string) =>
    `/api/data/file?kind=${kind}&fileId=${encodeURIComponent(fileId)}`,
};

export type { MonthRow };

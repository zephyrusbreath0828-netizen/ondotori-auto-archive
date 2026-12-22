import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, ok } from './lib/http.js';
import { createOrUpdateDevice, listDevices } from './routes/devices.js';
import { fetchObservations, testConnection } from './routes/webstorage.js';
import { archiveJobs, archiveRetry, archiveRows, archiveRun, archiveSummary } from './routes/archive.js';
import { cronMonthly, cronResume } from './routes/cron.js';
import { fetchMonthlyChunk } from './routes/monthly.js';
import { fetchDeviceStatus, listRegisteredDevices } from './routes/monthlyDevices.js';
import { boxCallback, boxCheck, boxConnect, boxDisconnect, boxFolders, boxSelectFolder, boxStatus, boxTestFileDelete, boxTestUpload } from './routes/box.js';
import { checkLoginRate, clearLoginFailures, clearSessionCookie, clientIp, isAccessControlConfigured, isAuthenticated, issueSession, recordLoginFailure, sessionExpiry, verifyPassword } from './lib/auth.js';
import { readCredentials } from './lib/webstorage.js';
import { isSupabaseConfigured, supabaseMissingVars } from './lib/supabase.js';
import { backupRetry, backupRun, backupSaveSettings, backupStatus, backupVerify, cronBackup } from './routes/backup.js';
import { analysisExcelDownload, analysisExcelFolder, analysisExcelGenerate, analysisExcelSave, analysisMonthly, analysisStatus, analysisUpdatePolicy } from './routes/analysis.js';
import { monthlyBackupRun, monthlyBackupStatus } from './routes/monthlyBackup.js';
import { dataFileDownload, dataFiles, dataLegacyCheck, dataPreview } from './routes/data.js';
import { rtr500Diagnose, rtr500Import, rtr500SetLink, rtr500Units } from './routes/rtr500.js';

/**
 * 内部ルーター。ファイル名ではなくこの表で振り分けるため、
 * Serverless Function は 1 個（api/index.ts）だけで済む。
 */

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<void> | void;

interface Route {
  methods: string[];
  run: Handler;
}

function segmentsOf(req: VercelRequest): string[] {
  const query = req.query as Record<string, unknown>;
  const raw = query.path ?? query['...path'];
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split('/') : [];

  if (list.length === 0) {
    // vercel.json の rewrite を通らない実行環境（ローカル検証など）向けの保険
    const url = typeof req.url === 'string' ? req.url : '';
    const pathname = url.split('?')[0] ?? '';
    const stripped = pathname.replace(/^\/api\/?/, '');
    return stripped
      .split('/')
      .map((part) => {
        try {
          return decodeURIComponent(part).trim();
        } catch {
          return part.trim();
        }
      })
      .filter(Boolean);
  }

  return list
    .map((part) => {
      try {
        return decodeURIComponent(part).trim();
      } catch {
        return part.trim();
      }
    })
    .filter(Boolean);
}

const deviceRoute: Handler = (req, res) =>
  req.method === 'GET' ? listDevices(req, res) : createOrUpdateDevice(req, res);

/**
 * 経路表。旧URL（v1.0.0 の /api/archive/run など）も受け付けるため、
 * フロントエンドの版に関わらず 404 にならない。
 */
const ROUTES: Record<string, Route> = {
  '/health': { methods: ['GET'], run: (_req, res) => ok(res, { status: 'ok', router: 'single-function' }) },

  '/session': { methods: ['GET', 'POST', 'DELETE'], run: sessionRouter },
  '/login': { methods: ['POST'], run: login },
  '/logout': { methods: ['POST', 'DELETE'], run: logout },

  '/test-connection': { methods: ['POST'], run: testConnection },
  '/observations': { methods: ['POST'], run: fetchObservations },

  '/devices': { methods: ['GET', 'POST', 'PATCH'], run: deviceRoute },

  '/archive': { methods: ['GET', 'POST'], run: archiveRouter },
  '/archive/summary': { methods: ['GET'], run: (req, res) => archiveSummary(req, res) },
  '/archive/jobs': { methods: ['GET'], run: (req, res) => archiveJobs(req, res) },
  '/archive/rows': { methods: ['GET'], run: (req, res) => archiveRows(req, res) },
  '/archive/run': { methods: ['POST'], run: (req, res) => archiveRun(req, res) },
  '/archive/retry': { methods: ['POST'], run: (req, res) => archiveRetry(req, res) },

  '/cron/monthly': { methods: ['GET'], run: cronMonthly },
  '/cron/resume': { methods: ['GET'], run: cronResume },

  // v1.3.0: 日次自動バックアップ（Supabaseを使わず Box へ直接保存）
  '/backup/status': { methods: ['GET'], run: backupStatus },
  '/backup/settings': { methods: ['POST'], run: backupSaveSettings },
  '/backup/run': { methods: ['POST'], run: backupRun },
  '/backup/retry': { methods: ['POST'], run: backupRetry },
  '/backup/verify': { methods: ['POST'], run: backupVerify },
  '/cron/backup': { methods: ['GET'], run: cronBackup },

  // v1.5.0: ホームの月次バックアップ（既存の取得・保存・検証処理を再利用）
  '/monthly-backup/status': { methods: ['GET'], run: monthlyBackupStatus },
  '/monthly-backup/run': { methods: ['POST'], run: monthlyBackupRun },
  // v1.6.0: 保存データ画面（読み取り専用。原本CSVを変更・削除しない）。保存は月次CSVへの継続統合方式
  '/data/files': { methods: ['GET'], run: dataFiles },
  '/data/file': { methods: ['GET'], run: dataFileDownload },
  '/data/preview': { methods: ['GET'], run: dataPreview },
  // v1.6.0: 旧日次CSV（Boxに残っているもの）と月次CSVの内容照合（削除しない）
  '/data/legacy-check': { methods: ['POST'], run: dataLegacyCheck },

  // v1.4.0: 月次CSV・解析用Excel（Box の日次CSVから生成。原本は削除しない）
  '/analysis/status': { methods: ['GET'], run: analysisStatus },
  '/analysis/monthly': { methods: ['POST'], run: analysisMonthly },
  '/analysis/excel': { methods: ['POST'], run: analysisExcelGenerate },
  '/analysis/excel/download': { methods: ['GET'], run: analysisExcelDownload },
  '/analysis/excel/save': { methods: ['POST'], run: analysisExcelSave },
  '/analysis/excel/folder': { methods: ['POST'], run: analysisExcelFolder },
  '/analysis/update-policy': { methods: ['POST'], run: analysisUpdatePolicy },

  // v1.1.0: 月次CSV出力（7日以内の区間を1回で取得）
  '/monthly/chunk': { methods: ['POST'], run: fetchMonthlyChunk },
  // v1.1.1: WebStorage 登録機器の一覧と稼働状態
  '/monthly/registered': { methods: ['GET'], run: listRegisteredDevices },
  '/monthly/status': { methods: ['POST'], run: fetchDeviceStatus },

  // v1.7.0: RTR500B／RTR-500シリーズ対応（親機・子機の管理、関連付け、CSV一括登録、取得診断）
  '/rtr500/units': { methods: ['GET', 'POST', 'DELETE'], run: rtr500Units },
  '/rtr500/links': { methods: ['POST'], run: rtr500SetLink },
  '/rtr500/import': { methods: ['POST'], run: rtr500Import },
  '/rtr500/diagnose': { methods: ['POST'], run: rtr500Diagnose },

  // v1.2.0: Box OAuth 2.0 連携（接続・状態・フォルダ選択・テストCSV保存）
  '/box/status': { methods: ['GET'], run: boxStatus },
  '/box/connect': { methods: ['POST'], run: boxConnect },
  // コールバックは Box からのトップレベル遷移。アプリのセッションCookie（SameSite=Strict）は付かないため、
  // state Cookie（SameSite=Lax）とサーバー側 state レコードで検証する。
  '/box/callback': { methods: ['GET'], run: boxCallback },
  '/box/disconnect': { methods: ['POST'], run: boxDisconnect },
  '/box/check': { methods: ['POST'], run: boxCheck },
  '/box/folders': { methods: ['GET'], run: boxFolders },
  '/box/folder': { methods: ['POST'], run: boxSelectFolder },
  '/box/test-upload': { methods: ['POST'], run: boxTestUpload },
  '/box/test-file/delete': { methods: ['POST'], run: boxTestFileDelete },
};

function sessionRouter(req: VercelRequest, res: VercelResponse): Promise<void> | void {
  if (req.method === 'GET') return sessionStatus(req, res);
  if (req.method === 'POST') return login(req, res);
  return logout(req, res);
}

function archiveRouter(req: VercelRequest, res: VercelResponse): Promise<void> | void {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const action =
    typeof body.action === 'string'
      ? body.action
      : typeof req.query.action === 'string'
        ? req.query.action
        : '';

  if (req.method === 'GET') {
    if (action === '' || action === 'summary') return archiveSummary(req, res);
    if (action === 'jobs') return archiveJobs(req, res);
    if (action === 'rows') return archiveRows(req, res);
    fail(res, 400, {
      kind: 'validation',
      message: '不明な操作です。action には summary / jobs / rows を指定してください。',
    });
    return;
  }

  if (action === '' || action === 'run') return archiveRun(req, res);
  if (action === 'retry') return archiveRetry(req, res);
  fail(res, 400, {
    kind: 'validation',
    message: '不明な操作です。action には run / retry を指定してください。',
  });
}

export async function handleApiRequest(req: VercelRequest, res: VercelResponse): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  const path = `/${segmentsOf(req).join('/')}`;
  const route = ROUTES[path];

  if (!route) {
    fail(res, 404, {
      kind: 'validation',
      message: 'APIのパスが見つかりません。',
      hint: '利用できるパスは /api/session, /api/devices, /api/observations, /api/test-connection, /api/archive, /api/monthly/chunk, /api/monthly/registered, /api/monthly/status, /api/cron/monthly, /api/cron/resume, /api/box/* です。',
    });
    return;
  }

  const allowed = method === 'HEAD' ? 'GET' : method;
  if (!route.methods.includes(allowed)) {
    res.setHeader('Allow', route.methods.join(', '));
    fail(res, 405, {
      kind: 'validation',
      message: 'このHTTPメソッドは許可されていません。',
      hint: `許可されているメソッド: ${route.methods.join(', ')}`,
    });
    return;
  }

  try {
    await route.run(req, res);
  } catch (error) {
    // 想定外の例外もJSONで返す（HTMLエラーページを返さない）
    if (!res.writableEnded) {
      fail(res, 500, {
        kind: 'upstream',
        message: 'サーバー内部でエラーが発生しました。',
        hint: error instanceof Error ? error.message : undefined,
      });
    }
  }
}

// ---- session.ts を統合（ファイル数削減・機能は同じ） ----
/** GET: セッション状態 / POST: ログイン / DELETE: ログアウト */
export function sessionStatus(req: VercelRequest, res: VercelResponse): void {
  const credentials = readCredentials();
  ok(res, {
    authenticated: isAuthenticated(req),
    configured: isAccessControlConfigured(),
    expiresAt: sessionExpiry(req),
    env: credentials.present,
    envProblems: credentials.problems.map((problem) => `${problem.name}: ${problem.reason}`),
    setup: {
      supabase: isSupabaseConfigured(),
      supabaseMissing: supabaseMissingVars(),
      cron: Boolean((process.env.CRON_SECRET ?? '').trim()),
    },
  });
}

export function login(req: VercelRequest, res: VercelResponse): void {
  if (!isAccessControlConfigured()) {
    fail(res, 500, {
      kind: 'config',
      message: 'サーバーのアクセス制御が未設定です。ログインできません。',
      hint: 'Vercelの環境変数 APP_LOGIN_PASSWORD と SESSION_SECRET を設定してください。',
    });
    return;
  }

  const ip = clientIp(req);
  const rate = checkLoginRate(ip);
  if (!rate.allowed) {
    fail(res, 429, {
      kind: 'rate',
      message: `ログイン試行回数の上限に達しました。約${rate.retryAfter}秒後に再試行してください。`,
    });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const password = typeof body.password === 'string' ? body.password : '';

  if (!password) {
    fail(res, 400, { kind: 'validation', message: 'パスワードを入力してください。' });
    return;
  }

  if (!verifyPassword(password)) {
    recordLoginFailure(ip);
    fail(res, 401, { kind: 'auth', message: 'パスワードが正しくありません。' });
    return;
  }

  clearLoginFailures(ip);
  const session = issueSession();
  res.setHeader('Set-Cookie', session.cookie);
  ok(res, { authenticated: true, expiresAt: session.expiresAt });
}

export function logout(_req: VercelRequest, res: VercelResponse): void {
  res.setHeader('Set-Cookie', clearSessionCookie());
  ok(res, { authenticated: false });
}

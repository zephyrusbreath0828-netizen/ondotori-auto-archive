/**
 * v1.6.0: 「保存データ」画面（バックアップCSVタブ）用の読み取り専用ルート
 *
 * 保存方式は「1機器・1か月につき1つの月次CSV（グループ名_機器名_yyyymm.csv）へ毎日統合」。
 * このルートは 月次CSVの一覧・ダウンロード・内容確認（先頭20行）と、
 * 旧方式で保存された日次CSV（Boxに残っているもの）との内容照合だけを提供する。
 * 原本CSVを変更・削除する操作は用意しない（読み取りのみ。旧日次CSVも自動削除しない）。
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, normaliseSerial, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { readCredentials } from '../lib/webstorage.js';
import { BoxApiError, downloadBoxFile } from '../lib/box/client.js';
import { readConnection } from '../lib/box/oauth.js';
import { loadIdentities, readAnalysisState, type MonthlyRef } from './analysis.js';
import { parseCsv, readSettings, readState, readyContext, readyFolder, type BackupContext } from './backup.js';
import { compareLegacyDaily, readMonthlyCsvState, type MonthlyCsvRef } from './monthlyCsv.js';

interface Label {
  name: string;
  groupName: string;
}

function escapeQuoted(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

async function locate(
  ctx: BackupContext,
  kind: string,
  fileId: string,
): Promise<{ fileName: string; serial: string; date: string | null } | null> {
  if (!fileId) return null;
  if (kind === 'monthly') {
    const analysis = await readAnalysisState(ctx);
    for (const [serial, byMonth] of Object.entries(analysis.monthly ?? {})) {
      for (const ref of Object.values(byMonth ?? {}) as MonthlyRef[]) {
        if (ref && ref.fileId === fileId) return { fileName: ref.fileName, serial, date: ref.yyyymm };
      }
    }
    return null;
  }
  // 旧方式の日次CSV（保存記録に残っているもの）だけを対象にする
  const state = await readState(ctx.env, ctx.store, ctx.key);
  const hit = state.recentFiles.find((f) => f.fileId === fileId);
  return hit ? { fileName: hit.fileName, serial: hit.serial, date: hit.date } : null;
}

/** GET /api/data/files — 保存済みの月次CSVの一覧と、旧日次CSV（保持中）の概要 */
export async function dataFiles(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  try {
    const { settings } = await readSettings(ctx.env, ctx.store, ctx.key);
    const state = await readState(ctx.env, ctx.store, ctx.key);
    const analysis = await readAnalysisState(ctx);
    const mcsv = await readMonthlyCsvState(ctx);
    let connected = false;
    let folder: { id: string; name: string } | null = null;
    try {
      const { record } = await readConnection(ctx.env, ctx.store);
      if (record?.tokens) {
        connected = record.status === 'connected' && record.tokens.refreshTokenExpiresAt > Date.now();
        folder = record.folder;
      }
    } catch {
      /* 未接続でも一覧は返す */
    }

    const names = new Map<string, Label>();
    for (const d of settings.devices) {
      names.set(d.serial, { name: d.name || d.serial, groupName: d.groupName ?? '' });
    }
    // 表示名は T&D WebStorage の登録情報（グループ名・機器名）を優先し、取れなければ自動バックアップの設定値を使う
    try {
      const credentials = readCredentials();
      if (credentials.values) {
        const identities = await loadIdentities(ctx, credentials.values);
        for (const ident of identities.list) {
          if (ident.serial && ident.name && ident.name !== ident.serial) {
            names.set(ident.serial, { name: ident.name, groupName: ident.groupName || '' });
          }
        }
      }
    } catch {
      /* 名前が取れない場合は保存済みの名前・シリアル番号で表示する */
    }
    const labelOf = (serial: string): Label => names.get(serial) ?? { name: serial, groupName: '' };

    const monthly: Array<Record<string, unknown>> = [];
    for (const [serial, byMonth] of Object.entries(analysis.monthly ?? {})) {
      for (const ref of Object.values(byMonth ?? {}) as MonthlyRef[]) {
        if (!ref || !ref.fileId) continue;
        const live: MonthlyCsvRef | null = mcsv.months[serial]?.[ref.yyyymm] ?? null;
        monthly.push({
          serial,
          ...labelOf(serial),
          yyyymm: ref.yyyymm,
          fileName: ref.fileName,
          fileId: ref.fileId,
          rows: ref.rows,
          bytes: ref.bytes,
          verified: ref.verified,
          verifiedAt: ref.verifiedAt,
          generatedAt: ref.generatedAt,
          daysCovered: ref.daysCovered,
          missingDays: Array.isArray(ref.missingDays) ? ref.missingDays.length : 0,
          missingDayList: Array.isArray(ref.missingDays) ? ref.missingDays.slice(0, 5) : [],
          missingRows: ref.missingRows,
          verifyError: ref.verifyError,
          version: live?.version ?? ref.version,
          corrections: live?.corrections ?? 0,
          historyRows: live?.historyRows ?? 0,
          updatedAt: live?.updatedAt ?? ref.generatedAt,
          schedule: '月次CSVへ継続統合（日次CSVは作りません）',
        });
      }
    }
    monthly.sort((a, b) => String(b.yyyymm).localeCompare(String(a.yyyymm)) || String(a.serial).localeCompare(String(b.serial)));

    // 旧方式の日次CSV（Boxに残っているもの）。削除はしないので、件数だけを月ごとにまとめて返す
    const legacyMap = new Map<string, { serial: string; name: string; groupName: string; yyyymm: string; files: number; rows: number }>();
    for (const f of state.recentFiles) {
      const yyyymm = `${f.date.slice(0, 4)}${f.date.slice(5, 7)}`;
      const key = `${f.serial}|${yyyymm}`;
      const cur = legacyMap.get(key) ?? { serial: f.serial, ...labelOf(f.serial), yyyymm, files: 0, rows: 0 };
      cur.files += 1;
      cur.rows += f.rows;
      legacyMap.set(key, cur);
    }
    const legacyMonths = [...legacyMap.values()].sort((a, b) => b.yyyymm.localeCompare(a.yyyymm) || a.serial.localeCompare(b.serial));

    ok(res, {
      box: { connected, folder },
      devices: [...names.entries()].map(([serial, l]) => ({ serial, ...l })),
      monthly,
      legacyDaily: {
        count: legacyMonths.reduce((sum, m) => sum + m.files, 0),
        rows: legacyMonths.reduce((sum, m) => sum + m.rows, 0),
        months: legacyMonths,
        note: '旧方式の日次CSVは自動削除しません。月次CSVと照合して内容が月次CSVに含まれていることを確認してから、必要に応じてBoxで削除してください。',
      },
    });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '保存データの一覧を取得できませんでした。' });
  }
}

/** POST /api/data/legacy-check — 旧日次CSV（Boxに残っているもの）と月次CSVの内容照合（読み取りのみ・削除しない） */
export async function dataLegacyCheck(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const serialResult = normaliseSerial(body.serial);
  if (!serialResult.ok) {
    fail(res, 400, { kind: 'validation', message: serialResult.message });
    return;
  }
  const yyyymm = String(body.yyyymm ?? '').trim();
  if (!/^\d{6}$/.test(yyyymm) || Number(yyyymm.slice(4, 6)) < 1 || Number(yyyymm.slice(4, 6)) > 12) {
    fail(res, 400, { kind: 'validation', message: '対象年月は yyyymm（例: 202611）で指定してください。' });
    return;
  }
  const folder = await readyFolder(res, ctx);
  if (!folder) return;
  try {
    const result = await compareLegacyDaily(ctx, folder.id, serialResult.serial, yyyymm, { files: null });
    ok(res, result);
  } catch (error) {
    if (error instanceof BoxApiError && error.status === 404) {
      fail(res, 404, { kind: 'validation', message: '月次CSVまたは照合対象のファイルがBox上に見つかりませんでした。' });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '旧日次CSVとの照合ができませんでした。' });
  }
}

/** GET /api/data/file?kind=monthly|daily&fileId=… — 保存済みCSVのダウンロード（読み取りのみ） */
export async function dataFileDownload(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const kind = req.query.kind === 'daily' ? 'daily' : 'monthly';
  const fileId = typeof req.query.fileId === 'string' ? req.query.fileId.trim() : '';
  try {
    const found = await locate(ctx, kind, fileId);
    if (!found) {
      fail(res, 404, { kind: 'validation', message: 'このファイルは保存記録に見つかりませんでした。一覧を更新してからもう一度お試しください。' });
      return;
    }
    const downloaded = await downloadBoxFile(ctx.env, ctx.store, fileId);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${escapeQuoted(found.fileName)}"; filename*=UTF-8''${escapeQuoted(found.fileName)}`);
    res.setHeader('Content-Length', String(downloaded.bytes.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(downloaded.bytes);
  } catch (error) {
    if (error instanceof BoxApiError && error.status === 404) {
      fail(res, 404, { kind: 'validation', message: 'Box上にファイルが見つかりませんでした（削除された可能性があります）。' });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : 'ファイルを取得できませんでした。' });
  }
}

/** GET /api/data/preview?kind=monthly|daily&fileId=… — 保存済みCSVの内容確認（先頭20行だけ） */
export async function dataPreview(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const kind = req.query.kind === 'daily' ? 'daily' : 'monthly';
  const fileId = typeof req.query.fileId === 'string' ? req.query.fileId.trim() : '';
  try {
    const found = await locate(ctx, kind, fileId);
    if (!found) {
      fail(res, 404, { kind: 'validation', message: 'このファイルは保存記録に見つかりませんでした。' });
      return;
    }
    const downloaded = await downloadBoxFile(ctx.env, ctx.store, fileId);
    const parsed = parseCsv(downloaded.bytes.toString('utf8'));
    const header = parsed[0] ?? [];
    const body = parsed.slice(1).filter((r) => r.length > 0 && r.some((c) => c !== ''));
    ok(res, {
      fileName: found.fileName,
      serial: found.serial,
      kind,
      totalRows: body.length,
      bytes: downloaded.bytes.length,
      header,
      rows: body.slice(0, 20),
      shown: Math.min(20, body.length),
    });
  } catch (error) {
    if (error instanceof BoxApiError && error.status === 404) {
      fail(res, 404, { kind: 'validation', message: 'Box上にファイルが見つかりませんでした（削除された可能性があります）。' });
      return;
    }
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : 'ファイルの内容を取得できませんでした。' });
  }
}

/**
 * v1.5.0: 「保存データ」画面（バックアップCSVタブ）用の読み取り専用ルート
 *
 * バックアップ状態（Upstash）に記録された日次原本CSV・月次CSVの一覧、ダウンロード、内容確認（先頭20行）だけを提供する。
 * 原本CSVを変更・削除する操作は用意しない（読み取りのみ）。
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { fail, ok } from '../lib/http.js';
import { requireSession } from '../lib/auth.js';
import { readCredentials } from '../lib/webstorage.js';
import { BoxApiError, downloadBoxFile } from '../lib/box/client.js';
import { readConnection } from '../lib/box/oauth.js';
import { loadIdentities, readAnalysisState, type MonthlyRef } from './analysis.js';
import { parseCsv, readSettings, readState, readyContext, type BackupContext } from './backup.js';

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
  const state = await readState(ctx.env, ctx.store, ctx.key);
  const hit = state.recentFiles.find((f) => f.fileId === fileId);
  return hit ? { fileName: hit.fileName, serial: hit.serial, date: hit.date } : null;
}

/** GET /api/data/files — 保存済みの日次原本CSV・月次CSVの一覧（状態に記録があるものだけ） */
export async function dataFiles(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  try {
    const { settings } = await readSettings(ctx.env, ctx.store, ctx.key);
    const state = await readState(ctx.env, ctx.store, ctx.key);
    const analysis = await readAnalysisState(ctx);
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

    const daily = [...state.recentFiles]
      .sort((a, b) => b.date.localeCompare(a.date) || a.serial.localeCompare(b.serial))
      .map((f) => ({
        serial: f.serial,
        ...labelOf(f.serial),
        date: f.date,
        fileName: f.fileName,
        fileId: f.fileId,
        rows: f.rows,
        bytes: f.bytes,
        verified: Boolean(f.verifiedAt),
        verifiedAt: f.verifiedAt,
        firstAt: f.firstAt,
        lastAt: f.lastAt,
      }));

    const monthly: Array<Record<string, unknown>> = [];
    for (const [serial, byMonth] of Object.entries(analysis.monthly ?? {})) {
      for (const ref of Object.values(byMonth ?? {}) as MonthlyRef[]) {
        if (!ref) continue;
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
          missingRows: ref.missingRows,
          verifyError: ref.verifyError,
        });
      }
    }
    monthly.sort((a, b) => String(b.yyyymm).localeCompare(String(a.yyyymm)));

    ok(res, {
      box: { connected, folder },
      devices: [...names.entries()].map(([serial, l]) => ({ serial, ...l })),
      daily,
      monthly,
    });
  } catch (error) {
    fail(res, 500, { kind: 'upstream', message: error instanceof Error ? error.message : '保存データの一覧を取得できませんでした。' });
  }
}

/** GET /api/data/file?kind=daily|monthly&fileId=… — 保存済みCSVのダウンロード（読み取りのみ） */
export async function dataFileDownload(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const kind = req.query.kind === 'monthly' ? 'monthly' : 'daily';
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

/** GET /api/data/preview?kind=daily|monthly&fileId=… — 保存済みCSVの内容確認（先頭20行だけ） */
export async function dataPreview(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (!requireSession(req, res)) return;
  const ctx = readyContext(res);
  if (!ctx) return;
  const kind = req.query.kind === 'monthly' ? 'monthly' : 'daily';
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

/** Vercel Cron の認証と、処理継続のための自己呼び出し */

import type { VercelRequest } from '@vercel/node';

export function cronSecretMissing(): boolean {
  return !(process.env.CRON_SECRET ?? '').trim();
}

/**
 * Vercel Cron は CRON_SECRET を設定すると
 * `Authorization: Bearer <CRON_SECRET>` を付けて関数を呼び出す。
 * クエリ文字列でのシークレット受け取りは行わない（URLログへの漏洩防止）。
 */
export function cronAuthorized(req: VercelRequest): boolean {
  const secret = (process.env.CRON_SECRET ?? '').trim();
  if (!secret) return false;
  const header = req.headers.authorization ?? '';
  return header === `Bearer ${secret}`;
}

/**
 * 時間予算内に終わらなかった処理を次の呼び出しへ引き継ぐ（ベストエフォート）。
 * 応答を待たずに2秒で打ち切るため、呼び出し元の実行時間を圧迫しない。
 */
export async function chainSelf(req: VercelRequest, path: string, params: Record<string, string>): Promise<boolean> {
  const secret = (process.env.CRON_SECRET ?? '').trim();
  const host = req.headers.host;
  if (!secret || !host) return false;
  const query = new URLSearchParams(params).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_000);
  try {
    await fetch(`https://${host}${path}?${query}`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

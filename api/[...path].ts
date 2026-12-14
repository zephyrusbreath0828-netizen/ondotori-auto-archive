import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleApiRequest } from '../src/server/router.js';

/**
 * 唯一の Serverless Function（Vercel Hobby の 12 個制限対策）。
 * /api/* のすべてのリクエストをこの関数が受け、src/server/router.ts が内部で振り分ける。
 * URL は従来と完全に同じ（/api/session, /api/archive, /api/cron/monthly ...）。
 */
export default function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  return handleApiRequest(req, res);
}

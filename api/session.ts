import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, ok } from './_lib/http.js';
import {
  isAccessControlConfigured,
  isAuthenticated,
  sessionExpiry,
} from './_lib/auth.js';
import { readCredentials } from './_lib/webstorage.js';

/**
 * セッション状態と「環境変数が設定済みか」だけを返す。
 * 値そのもの（APIキー等）は絶対に返さない。
 */
export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (!allowMethods(res, req.method, ['GET'])) return;

  const credentials = readCredentials();
  const env = {
    apiKey: Boolean(credentials.values?.apiKey),
    loginId: Boolean(credentials.values?.loginId),
    loginPass: Boolean(credentials.values?.loginPass),
  };

  ok(res, {
    authenticated: isAuthenticated(req),
    configured: isAccessControlConfigured(),
    expiresAt: sessionExpiry(req),
    env,
  });
}

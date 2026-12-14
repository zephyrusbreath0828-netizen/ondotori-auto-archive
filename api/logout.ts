import type { VercelRequest, VercelResponse } from '@vercel/node';
import { allowMethods, ok } from './_lib/http.js';
import { clearSessionCookie } from './_lib/auth.js';

export default function handler(req: VercelRequest, res: VercelResponse): void {
  if (!allowMethods(res, req.method, ['POST'])) return;
  res.setHeader('Set-Cookie', clearSessionCookie());
  ok(res, { authenticated: false });
}

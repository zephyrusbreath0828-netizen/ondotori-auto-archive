import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Box のトークン類を保存前に暗号化する（AES-256-GCM）。
 * 鍵は環境変数 BOX_TOKEN_ENCRYPTION_KEY からのみ読み込む。
 * 保存フォーマット: v1.<iv base64url>.<tag base64url>.<ciphertext base64url>
 * AAD（付加認証データ）で用途を分離し、別用途の暗号文を流用できないようにする。
 */

export const AAD_CONNECTION = 'ondotori-box-connection-v1';
export const AAD_OAUTH_STATE = 'ondotori-box-oauth-state-v1';

export function parseEncryptionKey(raw: string): Buffer | null {
  const value = raw.trim();
  if (!value) return null;

  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, 'hex');

  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null;
  const buffer = Buffer.from(normalized, 'base64');
  return buffer.length === 32 ? buffer : null;
}

export function encryptString(plain: string, key: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptString(payload: string, key: Buffer, aad: string): string {
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('box_crypto_format');
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ciphertext = Buffer.from(parts[3], 'base64url');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('box_crypto_format');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('box_crypto_decrypt');
  }
}

export function encryptJson(value: unknown, key: Buffer, aad: string): string {
  return encryptString(JSON.stringify(value), key, aad);
}

export function decryptJson<T>(payload: string, key: Buffer, aad: string): T {
  const text = decryptString(payload, key, aad);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('box_crypto_json');
  }
}

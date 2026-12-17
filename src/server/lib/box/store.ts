import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Box のトークン（暗号文）と OAuth state を保存する小さなキー・バリューストア。
 *
 * - 本番（Vercel）: Upstash Redis の REST API を使う（無料枠 500K コマンド/月・250MB）。
 *   Vercel の環境変数は「更新されるリフレッシュトークンの保存先」には使えないため、
 *   書き換え可能な外部ストアとして Upstash を採用している。
 *   SDK は追加せず fetch のみ（依存を増やさない）。
 * - Vercel 上で Upstash 未設定の場合: 保存先なし（null）を返し、Box 接続機能は無効のままにする。
 *   ローカルのファイル書き込みは Vercel の関数では永続しないので使わない。
 * - ローカル開発時のみ: 暗号文をファイルに保存（.box-store/、git 管理外）。
 *
 * 保存するのは「暗号化済みの文字列」だけ。ここに平文のトークンは渡さない。
 */

export class StoreError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

export interface TokenStore {
  readonly kind: 'upstash' | 'file';
  get(key: string): Promise<string | null>;
  /** ttlSeconds を指定すると自動で消える（OAuth state 用） */
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  /** 取得と削除を1コマンドで行う（OAuth state の一度きり消費） */
  take(key: string): Promise<string | null>;
  /** 取得成功でロックトークン、取得できなければ null */
  acquireLock(name: string, ttlMs: number): Promise<string | null>;
  releaseLock(name: string, token: string): Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class UpstashStore implements TokenStore {
  readonly kind = 'upstash' as const;

  constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  private async command(args: string[]): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(args),
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new StoreError('store_network', 'トークンの保存先（Upstash Redis）に接続できませんでした。');
    }
    let payload: { result?: unknown; error?: unknown } | null = null;
    try {
      payload = (await response.json()) as { result?: unknown; error?: unknown };
    } catch {
      payload = null;
    }
    if (!response.ok || !payload || payload.error) {
      const detail = payload && typeof payload.error === 'string' ? payload.error : `HTTP ${response.status}`;
      throw new StoreError('store_upstream', `トークンの保存先でエラーが発生しました（${detail}）。`);
    }
    return payload.result;
  }

  async get(key: string): Promise<string | null> {
    const result = await this.command(['GET', key]);
    return typeof result === 'string' ? result : null;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds && ttlSeconds > 0) {
      await this.command(['SET', key, value, 'EX', String(Math.floor(ttlSeconds))]);
    } else {
      await this.command(['SET', key, value]);
    }
  }

  async del(key: string): Promise<void> {
    await this.command(['DEL', key]);
  }

  async take(key: string): Promise<string | null> {
    // GETDEL は Redis 6.2 以降。Upstash は対応済み。
    const result = await this.command(['GETDEL', key]);
    return typeof result === 'string' ? result : null;
  }

  async acquireLock(name: string, ttlMs: number): Promise<string | null> {
    const token = randomBytes(16).toString('base64url');
    const result = await this.command(['SET', name, token, 'NX', 'PX', String(Math.max(1000, Math.floor(ttlMs)))]);
    return result === 'OK' ? token : null;
  }

  async releaseLock(name: string, token: string): Promise<void> {
    const script =
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
    await this.command(['EVAL', script, '1', name, token]);
  }
}

/** ローカル開発専用（Vercel では使わない） */
class FileStore implements TokenStore {
  readonly kind = 'file' as const;

  constructor(private readonly dir: string) {}

  private fileFor(key: string): string {
    return path.join(this.dir, `${createHash('sha256').update(key).digest('hex')}.json`);
  }

  async get(key: string): Promise<string | null> {
    try {
      const raw = await fs.readFile(this.fileFor(key), 'utf8');
      const parsed = JSON.parse(raw) as { value?: unknown; expiresAt?: unknown };
      const expiresAt = typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0;
      if (expiresAt > 0 && expiresAt < Date.now()) {
        await fs.rm(this.fileFor(key), { force: true });
        return null;
      }
      return typeof parsed.value === 'string' ? parsed.value : null;
    } catch {
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const target = this.fileFor(key);
    const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    const record = { value, expiresAt: ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0 };
    await fs.writeFile(temp, JSON.stringify(record), { mode: 0o600 });
    await fs.rename(temp, target);
  }

  async del(key: string): Promise<void> {
    await fs.rm(this.fileFor(key), { force: true });
  }

  async take(key: string): Promise<string | null> {
    const value = await this.get(key);
    if (value !== null) await this.del(key);
    return value;
  }

  async acquireLock(name: string, ttlMs: number): Promise<string | null> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const lockPath = path.join(this.dir, `lock-${createHash('sha256').update(name).digest('hex')}`);
    const token = randomBytes(16).toString('base64url');
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600);
      try {
        await handle.writeFile(`${token}:${Date.now()}`);
      } finally {
        await handle.close();
      }
      return token;
    } catch {
      // すでにロックがある。古すぎる（ttl の2倍）場合は持ち主が落ちたとみなして外す。
      try {
        const stat = await fs.stat(lockPath);
        if (Date.now() - stat.mtimeMs > ttlMs * 2) {
          await fs.rm(lockPath, { force: true });
        }
      } catch {
        /* すでに消えている */
      }
      return null;
    }
  }

  async releaseLock(name: string, token: string): Promise<void> {
    const lockPath = path.join(this.dir, `lock-${createHash('sha256').update(name).digest('hex')}`);
    try {
      const raw = await fs.readFile(lockPath, 'utf8');
      if (raw.startsWith(`${token}:`)) await fs.rm(lockPath, { force: true });
    } catch {
      /* すでに無い */
    }
  }
}

export interface TokenStoreResolution {
  store: TokenStore | null;
  /** 保存先がローカル開発用ファイルかどうか（画面の注意表示に使う） */
  localFile: boolean;
}

export function resolveTokenStore(): TokenStoreResolution {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? '').trim().replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? '').trim();
  if (url && token) return { store: new UpstashStore(url, token), localFile: false };
  if (process.env.VERCEL) return { store: null, localFile: false };
  const dir = (process.env.BOX_TOKEN_STORE_DIR ?? path.join(process.cwd(), '.box-store')).trim();
  return { store: new FileStore(dir), localFile: true };
}

export interface LockOptions {
  ttlMs?: number;
  waitMs?: number;
}

/** 同じ名前のロックを取ってから fn を実行する（トークン更新の競合防止） */
export async function withLock<T>(
  store: TokenStore,
  name: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const ttlMs = options.ttlMs ?? 20000;
  const waitMs = options.waitMs ?? 6000;
  const deadline = Date.now() + waitMs;
  let lockToken: string | null = null;
  while (!lockToken) {
    lockToken = await store.acquireLock(name, ttlMs);
    if (lockToken) break;
    if (Date.now() > deadline) {
      throw new StoreError('lock_timeout', 'トークン更新の処理が混み合っています。少し待ってから再試行してください。');
    }
    await sleep(120 + Math.floor(Math.random() * 100));
  }
  try {
    return await fn();
  } finally {
    try {
      await store.releaseLock(name, lockToken);
    } catch {
      /* ロックは TTL で自動解放される */
    }
  }
}

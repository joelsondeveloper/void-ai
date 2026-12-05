import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { isIPv6 } from "node:net";
import type { Database, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";

/**
 * The login of the single user: a password kept only as a scrypt hash in the environment, a signed session cookie,
 * and, in the database, the failed attempts per address and the sessions signed out before their time.
 */
export interface AuthSettings {
  /** VOID_AUTH_PASSWORD_HASH, as `npm run auth:hash` prints it. */
  passwordHash?: string | undefined;
  /** VOID_SESSION_SECRET: signs the session cookie. */
  sessionSecret?: string | undefined;
}

export const sessionSeconds = 30 * 24 * 3600;
export const minSecretLength = 32;
export const minPasswordLength = 10;
export const maxPasswordLength = 512;
/** Attempts an address makes before it has to wait; the wait then doubles with each one, up to the maximum. */
export const attempts = { free: 5, waitMs: 30_000, maxWaitMs: 3_600_000, forgetMs: 24 * 3_600_000 } as const;

// No "$" in the format: .env loaders expand it.
const scheme = "scrypt";
const cost = { logN: 15, r: 8, p: 1, keyBytes: 32, saltBytes: 16 } as const;

interface PasswordHash { logN: number; r: number; p: number; salt: Buffer; key: Buffer }

function derive(password: string, hash: Omit<PasswordHash, "key">, length: number): Promise<Buffer> {
  const N = 2 ** hash.logN;
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), hash.salt, length, { N, r: hash.r, p: hash.p, maxmem: 256 * N * hash.r },
      (error, key) => { if (error) reject(error); else resolve(key); });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const hash = { logN: cost.logN, r: cost.r, p: cost.p, salt: randomBytes(cost.saltBytes) };
  const key = await derive(password, hash, cost.keyBytes);
  return [scheme, hash.logN, hash.r, hash.p, hash.salt.toString("base64url"), key.toString("base64url")].join(":");
}

export function parsePasswordHash(text: string): PasswordHash | undefined {
  const [name, logN, r, p, salt, key, ...extra] = text.split(":");
  if (name !== scheme || extra.length || !salt || !key || !/^[A-Za-z0-9_-]+$/.test(salt + key)) return;
  const parsed = { logN: Number(logN), r: Number(r), p: Number(p),
    salt: Buffer.from(salt, "base64url"), key: Buffer.from(key, "base64url") };
  const within = (value: number, low: number, high: number) => Number.isSafeInteger(value) && value >= low && value <= high;
  if (!within(parsed.logN, 14, 17) || !within(parsed.r, 8, 16) || !within(parsed.p, 1, 4) ||
      parsed.salt.length < 16 || parsed.key.length < 32) return;
  return parsed;
}

export async function verifyPassword(password: string, hash: PasswordHash): Promise<boolean> {
  return timingSafeEqual(await derive(password, hash, hash.key.length), hash.key);
}

export class SqlAuthStore {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;

  constructor(source: StorageSource, private readonly now: () => number = Date.now) {
    const { db, close } = openStore(source, (raw) => raw.exec(`
      CREATE TABLE IF NOT EXISTS web_auth_attempts (
        address TEXT PRIMARY KEY, failures INTEGER NOT NULL, blocked_until INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS web_auth_revoked (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;
    `));
    this.db = db;
    this.closeDatabase = close;
  }

  close(): Promise<void> { return this.closeDatabase(); }

  /**
   * Counts an attempt before the password is checked, so that parallel requests cannot all slip in. Returns how long
   * the address still has to wait (0: go ahead). A refused request is not counted.
   */
  reserveAttempt(address: string): Promise<number> {
    return this.db.transaction("auth:" + address, async (tx) => {
      const now = this.now();
      const row = await tx.get("SELECT * FROM web_auth_attempts WHERE address = ?", [address]);
      const blockedUntil = Number(row?.blocked_until ?? 0);
      if (blockedUntil > now) return blockedUntil - now;
      const fresh = !row || Number(row.updated_at) <= now - attempts.forgetMs;
      const failures = fresh ? 1 : Number(row.failures) + 1;
      const wait = failures < attempts.free ? 0 : Math.min(attempts.waitMs * 2 ** (failures - attempts.free), attempts.maxWaitMs);
      await tx.run(`INSERT INTO web_auth_attempts (address, failures, blocked_until, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (address) DO UPDATE SET failures = excluded.failures, blocked_until = excluded.blocked_until,
          updated_at = excluded.updated_at`, [address, failures, wait ? now + wait : 0, now]);
      return 0;
    });
  }

  async forgetAttempts(address: string): Promise<void> {
    await this.db.run("DELETE FROM web_auth_attempts WHERE address = ?", [address]);
  }

  async revoke(id: string, expiresAt: number): Promise<void> {
    await this.db.run("INSERT INTO web_auth_revoked (id, expires_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING", [id, expiresAt]);
  }

  async revoked(id: string): Promise<boolean> {
    return !!await this.db.get("SELECT id FROM web_auth_revoked WHERE id = ?", [id]);
  }

  async sweep(): Promise<number> {
    const now = this.now();
    const old = await this.db.run("DELETE FROM web_auth_attempts WHERE updated_at <= ? AND blocked_until <= ?",
      [now - attempts.forgetMs, now]);
    const expired = await this.db.run("DELETE FROM web_auth_revoked WHERE expires_at <= ?", [now]);
    return old.changes + expired.changes;
  }
}

/** The first four groups of an IPv6 address: one connection owns the whole /64. */
function network(address: string): string {
  if (!isIPv6(address) || address.includes(".")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const first = head ? head.split(":") : [];
  const last = tail ? tail.split(":") : [];
  const groups = tail === undefined ? first : [...first, ...Array<string>(8 - first.length - last.length).fill("0"), ...last];
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":");
}

/**
 * Who is trying to sign in, as stored: a digest of the address. On the host the platform writes these headers over
 * whatever the client sent; on this computer there is one address, and headers prove nothing.
 */
export function clientAddress(request: Request, hosted: boolean): string {
  const header = hosted
    ? request.headers.get("x-real-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]
    : undefined;
  return createHash("sha256").update(network(header?.trim() || "local")).digest("base64url");
}

export type LoginResult = { cookie: string } | { wait: number } | { wrong: true };

export function createAuth(settings: AuthSettings, store: SqlAuthStore, hosted: boolean, now: () => number = Date.now) {
  const hash = settings.passwordHash ? parsePasswordHash(settings.passwordHash) : undefined;
  const secret = settings.sessionSecret;
  // A new password signs every session out: it is part of the signing key.
  const key = hash && secret && secret.length >= minSecretLength
    ? createHmac("sha256", secret).update("void-session:" + settings.passwordHash).digest()
    : undefined;
  // __Host- ties the cookie to this exact host over https; browsers refuse it on http://127.0.0.1.
  const name = hosted ? "__Host-void_session" : "void_session";
  const attributes = "; Path=/; HttpOnly; Secure; SameSite=Strict";
  const sign = (value: string) => createHmac("sha256", key!).update(value).digest("base64url");

  /** The session of a request, if its cookie is one this server signed and it has not expired. */
  function read(request: Request): { id: string; expiresAt: number } | undefined {
    if (!key) return;
    for (const part of (request.headers.get("cookie") ?? "").split(";")) {
      const [cookie, value] = part.trim().split("=");
      if (cookie !== name || !value) continue;
      const [version, expires, id, signature, ...extra] = value.split(".");
      if (version !== "v1" || !expires || !id || !signature || extra.length) continue;
      const expected = Buffer.from(sign(`v1.${expires}.${id}`)), given = Buffer.from(signature);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) continue;
      const expiresAt = Number(expires) * 1000;
      if (expiresAt > now()) return { id, expiresAt };
    }
  }

  return {
    /** False when the password hash or the secret is missing or malformed: nobody can be let in. */
    configured: !!key,

    async authenticated(request: Request): Promise<boolean> {
      const session = read(request);
      return !!session && !await store.revoked(session.id);
    },

    async login(password: string, address: string): Promise<LoginResult> {
      if (!key || !hash) throw new Error("Login sem configuração.");
      const wait = await store.reserveAttempt(address);
      if (wait) return { wait };
      if (!await verifyPassword(password, hash)) return { wrong: true };
      await store.forgetAttempts(address);
      const body = `v1.${Math.floor(now() / 1000) + sessionSeconds}.${randomBytes(18).toString("base64url")}`;
      return { cookie: `${name}=${body}.${sign(body)}${attributes}; Max-Age=${sessionSeconds}` };
    },

    /** Ends the session of this request, also for a copy of its cookie. Returns the cookie that erases it. */
    async logout(request: Request): Promise<string> {
      const session = read(request);
      if (session) await store.revoke(session.id, session.expiresAt);
      return `${name}=${attributes}; Max-Age=0`;
    },
  };
}

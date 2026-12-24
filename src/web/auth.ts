import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { isIPv6 } from "node:net";
import type { Database, Queryable, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";

/**
 * The login of the single user: a password kept only as a scrypt hash in the environment, a signed session cookie,
 * and, in the database, the failed attempts per address, the open sessions, the passkeys (passkeys.ts) and the log.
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

/** What signs in, in a few fixed words: nothing of the browser's own text is kept. */
export function deviceLabel(request: Request): string {
  const agent = request.headers.get("user-agent") ?? "";
  const first = (names: readonly (readonly [RegExp, string])[]) => names.find(([pattern]) => pattern.test(agent))?.[1];
  const system = first([[/Android/, "Android"], [/iPhone|iPad/, "iOS"], [/Windows/, "Windows"], [/Mac OS X/, "macOS"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]]);
  const program = first([[/VoidApp/, "App do VOID"], [/Edg/, "Edge"], [/OPR\//, "Opera"], [/SamsungBrowser/, "Samsung Internet"],
    [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]]) ?? "Navegador";
  return system ? `${program} no ${system}` : program;
}

export type LoginResult = { cookie: string } | { wait: number } | { wrong: true };
/** Who asks, besides the password: for the list of sessions and the log. */
export interface Visitor { address: string; device: string }
/** The session of a request. `legacy`: a cookie from before the sessions were listed (until 0.4.33). */
export interface Session { id: string; expiresAt: number; legacy: boolean }

export type AuthEvent = "signed_in" | "refused" | "blocked" | "signed_out" | "passkey_added" | "passkey_removed" | "session_ended" | "others_ended";
export type AuthMethod = "password" | "passkey";

export interface Passkey {
  id: string; publicKey: string; counter: number; transports: string[]; name: string; synced: boolean;
  createdAt: number; lastUsedAt: number | null;
}
export interface OpenSession {
  id: string; method: AuthMethod; passkeyId: string | null; device: string; createdAt: number; lastSeenAt: number; expiresAt: number;
}
export interface LogEntry { at: number; event: AuthEvent; method: AuthMethod | null; passkey: string | null; device: string; network: string }
type NewSession = Pick<OpenSession, "id" | "method" | "device" | "expiresAt">;

/** A challenge is good for `challengeMs`; its row stays `windowMs`, to count how many an address asked for. */
export const challenges = { challengeMs: 5 * 60_000, windowMs: 10 * 60_000, perWindow: 30 } as const;
export const logDays = 90;
/** How stale "last seen" may get, so that not every request writes. */
const seenMs = 5 * 60_000;
/** The row of web_auth_revoked that ends every cookie from before the sessions were listed. */
const legacyCut = "v1";

export class SqlAuthStore {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;

  constructor(source: StorageSource, private readonly now: () => number = Date.now) {
    const { db, close } = openStore(source, (raw) => raw.exec(`
      CREATE TABLE IF NOT EXISTS web_auth_attempts (
        address TEXT PRIMARY KEY, failures INTEGER NOT NULL, blocked_until INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS web_auth_revoked (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS web_auth_passkeys (
        id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, name TEXT NOT NULL,
        synced INTEGER NOT NULL, password_tag TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS web_auth_challenges (
        hash TEXT PRIMARY KEY, purpose TEXT NOT NULL, session_id TEXT, address TEXT NOT NULL, created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS web_auth_challenges_created ON web_auth_challenges (created_at);
      CREATE TABLE IF NOT EXISTS web_auth_sessions (
        id TEXT PRIMARY KEY, method TEXT NOT NULL, passkey_id TEXT, device TEXT NOT NULL, password_tag TEXT NOT NULL,
        created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS web_auth_log (
        at INTEGER NOT NULL, event TEXT NOT NULL, method TEXT, passkey TEXT, device TEXT NOT NULL, network TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS web_auth_log_at ON web_auth_log (at);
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

  /** Whether the address is waiting now. Asked right after a refusal, it tells that this one started the wait. */
  async waiting(address: string): Promise<boolean> {
    return !!await this.db.get("SELECT address FROM web_auth_attempts WHERE address = ? AND blocked_until > ?", [address, this.now()]);
  }

  async revoke(id: string, expiresAt: number): Promise<void> {
    await this.db.run("INSERT INTO web_auth_revoked (id, expires_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING", [id, expiresAt]);
  }

  private async insertSession(tx: Queryable, session: NewSession, tag: string, passkeyId: string | null): Promise<void> {
    const now = this.now();
    await tx.run(`INSERT INTO web_auth_sessions (id, method, passkey_id, device, password_tag, created_at, last_seen_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [session.id, session.method, passkeyId, session.device, tag, now, now, session.expiresAt]);
  }

  openSession(session: NewSession, tag: string): Promise<void> { return this.insertSession(this.db, session, tag, null); }

  /** Whether the session is still open; notes that it was seen. */
  async sessionOpen(id: string): Promise<boolean> {
    const now = this.now();
    const row = await this.db.get("SELECT last_seen_at FROM web_auth_sessions WHERE id = ? AND expires_at > ?", [id, now]);
    if (!row) return false;
    if (Number(row.last_seen_at) <= now - seenMs) {
      await this.db.run("UPDATE web_auth_sessions SET last_seen_at = ? WHERE id = ? AND last_seen_at <= ?", [now, id, now - seenMs]);
    }
    return true;
  }

  async sessions(tag: string): Promise<OpenSession[]> {
    const rows = await this.db.all("SELECT * FROM web_auth_sessions WHERE password_tag = ? AND expires_at > ? ORDER BY last_seen_at DESC, rowid DESC",
      [tag, this.now()]);
    return rows.map((row) => ({ id: String(row.id), method: row.method as AuthMethod, passkeyId: row.passkey_id as string | null,
      device: String(row.device), createdAt: Number(row.created_at), lastSeenAt: Number(row.last_seen_at), expiresAt: Number(row.expires_at) }));
  }

  async endSession(id: string): Promise<boolean> {
    return (await this.db.run("DELETE FROM web_auth_sessions WHERE id = ?", [id])).changes > 0;
  }

  /** Ends every session but `keep`, also the cookies from before the sessions were listed. */
  async endOtherSessions(keep: string): Promise<number> {
    const now = this.now();
    // No older cookie lasts longer than this, and the row goes away with the last of them.
    await this.db.run("INSERT INTO web_auth_revoked (id, expires_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING",
      [legacyCut, now + sessionSeconds * 1000]);
    // Under the passkeys' lock: a passkey sign-in either came before, and ends here, or comes after.
    return this.db.transaction("auth:passkeys", async (tx) =>
      (await tx.run("DELETE FROM web_auth_sessions WHERE id <> ?", [keep])).changes);
  }

  async legacyEnded(id: string): Promise<boolean> {
    return !!await this.db.get("SELECT id FROM web_auth_revoked WHERE id IN (?, ?)", [id, legacyCut]);
  }

  /** Keeps a challenge given out. False: this address asked for too many. */
  addChallenge(hash: string, purpose: string, sessionId: string | null, address: string): Promise<boolean> {
    return this.db.transaction("auth:challenge:" + address, async (tx) => {
      const now = this.now();
      await tx.run("DELETE FROM web_auth_challenges WHERE created_at <= ?", [now - challenges.windowMs]);
      const asked = await tx.get("SELECT count(*) AS total FROM web_auth_challenges WHERE address = ?", [address]);
      if (Number(asked?.total) >= challenges.perWindow) return false;
      await tx.run("INSERT INTO web_auth_challenges (hash, purpose, session_id, address, created_at) VALUES (?, ?, ?, ?, ?)",
        [hash, purpose, sessionId, address, now]);
      return true;
    });
  }

  /** Takes the challenge: whatever comes of it, it is gone. True when it was given for this, to this session, just now. */
  takeChallenge(hash: string, purpose: string, sessionId: string | null): Promise<boolean> {
    return this.db.transaction("auth:take:" + hash, async (tx) => {
      const row = await tx.get("SELECT purpose, session_id, created_at FROM web_auth_challenges WHERE hash = ?", [hash]);
      if (!row || (await tx.run("DELETE FROM web_auth_challenges WHERE hash = ?", [hash])).changes !== 1) return false;
      return row.purpose === purpose && row.session_id === sessionId && Number(row.created_at) > this.now() - challenges.challengeMs;
    });
  }

  async passkeys(tag: string): Promise<Passkey[]> {
    return (await this.db.all("SELECT * FROM web_auth_passkeys WHERE password_tag = ? ORDER BY rowid", [tag])).map((row) => ({
      id: String(row.id), publicKey: String(row.public_key), counter: Number(row.counter), transports: JSON.parse(String(row.transports)) as string[],
      name: String(row.name), synced: Number(row.synced) === 1, createdAt: Number(row.created_at),
      lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at) }));
  }

  /** False when there is one with this id already, or `most` of them. Those of an older password go away. */
  addPasskey(passkey: Omit<Passkey, "createdAt" | "lastUsedAt">, tag: string, most: number): Promise<boolean> {
    return this.db.transaction("auth:passkeys", async (tx) => {
      await tx.run("DELETE FROM web_auth_passkeys WHERE password_tag <> ?", [tag]);
      if (Number((await tx.get("SELECT count(*) AS total FROM web_auth_passkeys"))?.total) >= most) return false;
      return (await tx.run(`INSERT INTO web_auth_passkeys (id, public_key, counter, transports, name, synced, password_tag, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`, [passkey.id, passkey.publicKey, passkey.counter,
        JSON.stringify(passkey.transports), passkey.name, passkey.synced ? 1 : 0, tag, this.now()])).changes === 1;
    });
  }

  /** Signs in with a passkey already checked. False if meanwhile it was removed or used with a later counter. */
  usePasskey(used: Pick<Passkey, "id" | "counter">, next: Pick<Passkey, "counter" | "synced">, session: NewSession, tag: string): Promise<boolean> {
    return this.db.transaction("auth:passkeys", async (tx) => {
      const { changes } = await tx.run(`UPDATE web_auth_passkeys SET counter = ?, synced = ?, last_used_at = ?
        WHERE id = ? AND counter = ? AND password_tag = ?`, [next.counter, next.synced ? 1 : 0, this.now(), used.id, used.counter, tag]);
      if (changes !== 1) return false;
      await this.insertSession(tx, session, tag, used.id);
      return true;
    });
  }

  /** Removes a passkey and ends the sessions it opened. Returns its name. */
  removePasskey(id: string): Promise<string | undefined> {
    return this.db.transaction("auth:passkeys", async (tx) => {
      const row = await tx.get("SELECT name FROM web_auth_passkeys WHERE id = ?", [id]);
      if (!row) return;
      await tx.run("DELETE FROM web_auth_passkeys WHERE id = ?", [id]);
      await tx.run("DELETE FROM web_auth_sessions WHERE passkey_id = ?", [id]);
      return String(row.name);
    });
  }

  async log(entry: Omit<LogEntry, "at">): Promise<void> {
    await this.db.run("INSERT INTO web_auth_log (at, event, method, passkey, device, network) VALUES (?, ?, ?, ?, ?, ?)",
      [this.now(), entry.event, entry.method, entry.passkey, entry.device, entry.network]);
  }

  async recentLog(limit: number): Promise<LogEntry[]> {
    return (await this.db.all("SELECT * FROM web_auth_log ORDER BY rowid DESC LIMIT ?", [limit])).map((row) => ({
      at: Number(row.at), event: row.event as AuthEvent, method: row.method as AuthMethod | null, passkey: row.passkey as string | null,
      device: String(row.device), network: String(row.network) }));
  }

  async sweep(): Promise<number> {
    const now = this.now();
    const old = await this.db.run("DELETE FROM web_auth_attempts WHERE updated_at <= ? AND blocked_until <= ?",
      [now - attempts.forgetMs, now]);
    const expired = await this.db.run("DELETE FROM web_auth_revoked WHERE expires_at <= ?", [now]);
    const asked = await this.db.run("DELETE FROM web_auth_challenges WHERE created_at <= ?", [now - challenges.windowMs]);
    const over = await this.db.run("DELETE FROM web_auth_sessions WHERE expires_at <= ?", [now]);
    const logged = await this.db.run("DELETE FROM web_auth_log WHERE at <= ?", [now - logDays * 24 * 3_600_000]);
    return old.changes + expired.changes + asked.changes + over.changes + logged.changes;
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

  // Not part of the session's key: names the password in the database without being of use to guess it.
  const tag = createHash("sha256").update("void-password:" + settings.passwordHash).digest("base64url");

  /** The session of a request, if its cookie is one this server signed and it has not expired. */
  function read(request: Request): Session | undefined {
    if (!key) return;
    for (const part of (request.headers.get("cookie") ?? "").split(";")) {
      const [cookie, value] = part.trim().split("=");
      if (cookie !== name || !value) continue;
      const [version, expires, id, signature, ...extra] = value.split(".");
      if ((version !== "v1" && version !== "v2") || !expires || !id || !signature || extra.length) continue;
      const expected = Buffer.from(sign(`${version}.${expires}.${id}`)), given = Buffer.from(signature);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) continue;
      const expiresAt = Number(expires) * 1000;
      if (expiresAt > now()) return { id, expiresAt, legacy: version === "v1" };
    }
  }

  /** A new session and its cookie. It only counts once its row is in the database. */
  function mint(method: AuthMethod, device: string): { session: NewSession; cookie: string } {
    const expires = Math.floor(now() / 1000) + sessionSeconds, id = randomBytes(18).toString("base64url");
    const body = `v2.${expires}.${id}`;
    return { session: { id, method, device, expiresAt: expires * 1000 },
      cookie: `${name}=${body}.${sign(body)}${attributes}; Max-Age=${sessionSeconds}` };
  }

  const network = (address: string) => createHmac("sha256", secret ?? "").update("void-log:" + address).digest("base64url").slice(0, 16);
  const log = (event: AuthEvent, visitor: Visitor, method: AuthMethod | null = null, passkey: string | null = null) =>
    store.log({ event, method, passkey, device: visitor.device, network: network(visitor.address) });

  /** A refusal, and the wait when this one started it: while it lasts nothing more is written. */
  async function refused(visitor: Visitor, method: AuthMethod, bucket: string) {
    await log("refused", visitor, method);
    if (await store.waiting(bucket)) await log("blocked", visitor, method);
  }

  /** Checks the password, counting the attempt. Undefined: it is the right one. */
  async function checkPassword(password: string, visitor: Visitor): Promise<{ wait: number } | { wrong: true } | undefined> {
    if (!key || !hash) throw new Error("Login sem configuração.");
    const wait = await store.reserveAttempt(visitor.address);
    if (wait) return { wait };
    if (!await verifyPassword(password, hash)) {
      await refused(visitor, "password", visitor.address);
      return { wrong: true };
    }
    await store.forgetAttempts(visitor.address);
  }

  return {
    /** False when the password hash or the secret is missing or malformed: nobody can be let in. */
    configured: !!key,
    /** Names the password in force (passkeys.ts). */
    tag, mint, log, refused, checkPassword,

    async session(request: Request): Promise<Session | undefined> {
      const session = read(request);
      if (!session) return;
      return (session.legacy ? !await store.legacyEnded(session.id) : await store.sessionOpen(session.id)) ? session : undefined;
    },

    async login(password: string, visitor: Visitor): Promise<LoginResult> {
      const failed = await checkPassword(password, visitor);
      if (failed) return failed;
      const { session, cookie } = mint("password", visitor.device);
      await store.openSession(session, tag);
      await log("signed_in", visitor, "password");
      return { cookie };
    },

    /** Ends the session of this request, also for a copy of its cookie. Returns the cookie that erases it. */
    async logout(request: Request, visitor: Visitor): Promise<string> {
      const session = read(request);
      if (session?.legacy) await store.revoke(session.id, session.expiresAt);
      else if (session) await store.endSession(session.id);
      if (session) await log("signed_out", visitor);
      return `${name}=${attributes}; Max-Age=0`;
    },

    /** The open sessions, the one asking marked. Those from before the list do not show; endOthers ends them too. */
    async sessions(current: Session) {
      return (await store.sessions(tag)).map((session) => ({ ...session, current: session.id === current.id }));
    },

    async endSession(id: string, visitor: Visitor): Promise<boolean> {
      const ended = await store.endSession(id);
      if (ended) await log("session_ended", visitor);
      return ended;
    },

    /** Ends all sessions but the one asking. One from before the list gets a new cookie, or it would end with them. */
    async endOthers(current: Session, visitor: Visitor): Promise<{ ended: number; cookie?: string }> {
      let keep = current.id, cookie: string | undefined;
      if (current.legacy) {
        const minted = mint("password", visitor.device);
        await store.openSession(minted.session, tag);
        keep = minted.session.id;
        cookie = minted.cookie;
      }
      const ended = await store.endOtherSessions(keep);
      await log("others_ended", visitor);
      return { ended, ...(cookie ? { cookie } : {}) };
    },

    /** The last accesses; `here`: from the same network as the one asking. */
    async recentLog(visitor: Visitor, limit = 50) {
      const mine = network(visitor.address);
      return (await store.recentLog(limit)).map(({ network: from, ...entry }) => ({ ...entry, here: from === mine }));
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;

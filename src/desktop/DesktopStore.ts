import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Database, Row, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import { type AliasBook, bareName, fold } from "./aliases.js";
import type { Risk } from "./catalog.js";

/**
 * Devices, pairing codes, the action queue, routines and the log of the DesktopAgent, on SQLite (this computer) or
 * Postgres (migrations/postgres/005_desktop.sql). Device tokens and pairing codes are kept only as SHA-256 digests.
 */
export const desktopLimits = {
  /** A pairing code lives this long and is used once. */
  pairingMs: 5 * 60_000,
  /** Failed pairing attempts before every open code is thrown away. */
  pairingFailures: 5,
  /** An action not claimed by the Link in this time expires and never runs. */
  queueMs: 30_000,
  /** The same action asked by another conversation within this time is one request heard by two open VOIDs. */
  repeatMs: 5_000,
  /** The PC took the action and is still at it (a first look at the installed apps takes 4 to 7 s): the turn waits this long. */
  claimedWaitMs: 14_000,
  /** Actions one device may receive per minute. */
  actionsPerMinute: 20,
  /** Requests one Link may make per minute (3 s polling is 20). */
  requestsPerMinute: 120,
  /** A "confirma" action waits this long for the user's "sim". */
  confirmMs: 60_000,
  /** A private result (clipboard) is only stored while the turn still waits for it. */
  privateMs: 8_000,
  /** A phone wakes the app by Firebase before it runs anything: the turn waits longer for it. */
  phoneWaitMs: 15_000,
  /** A routine read back to the user waits this long for "sim". */
  draftMs: 180_000,
  /** Routines one user may keep, and steps in each. */
  routines: 50, routineSteps: 10,
  /** Aliases one user may keep (and saved links). */
  aliases: 100,
  /** Longest result kept (lists, status); the log keeps less. */
  resultChars: 2_000,
  /** Log and finished actions are kept this long. */
  keepMs: 90 * 24 * 3_600_000,
} as const;

export type ActionStatus = "awaiting" | "queued" | "claimed" | "done" | "failed" | "expired" | "refused";
export type LinkMode = "push" | "poll";

export interface Device {
  id: string; name: string; platform: string; capabilities: string[]; channel: string; createdAt: number;
  lastSeenAt: number | null; mode: LinkMode | null; paused: boolean; linkPaused: boolean;
  /** An Android device whose app gave its Firebase token (the token itself never leaves the store). */
  pushReady: boolean;
}

export interface QueuedAction {
  id: string; deviceId: string; name: string; params: Record<string, unknown>; risk: Risk; status: ActionStatus;
  createdAt: number; expiresAt: number; result: { ok: boolean; detail: string } | null;
  sessionId: string | null; confirmUntil: number | null;
}

/** One step of a routine: an action of the catalog with its validated parameters. */
export interface RoutineStep { action: string; params: Record<string, unknown> }
export interface Routine { id: string; name: string; aliases: string[]; steps: RoutineStep[] }

/** A question of the host waiting for the user's "sim" that is not a queued action. */
export type Pending =
  | { kind: "save"; routine: { id?: string; name: string; steps: RoutineStep[] } }
  | { kind: "delete"; id: string; name: string }
  /** A routine stopped at a step that asks first; `failed` and `done` are what already happened. */
  | { kind: "run"; name: string; steps: RoutineStep[]; next: number; done: number; failed: string[] }
  /** The secretary's (src/secretary): one open question per session, whoever asked it. */
  | { kind: "secretary"; about: unknown };

export interface LogEntry { at: number; deviceId: string | null; actionId: string | null; event: string; name: string | null; detail: string | null }

export const tokenPrefix = "vdl_";
/** Six digits typed on the PC, or the 32 characters of a QR code. */
export const pairingCodePattern = /^(?:\d{6}|[A-Za-z0-9_-]{32})$/;
export const hashSecret = (value: string) => createHash("sha256").update(value).digest("hex");
const codeHash = (code: string) => hashSecret("void-pairing:" + code);

function parseJson<T>(text: unknown, fallback: T): T {
  try { return typeof text === "string" ? JSON.parse(text) as T : fallback; } catch { return fallback; }
}

function device(row: Row): Device {
  return {
    id: String(row.id), name: String(row.name), platform: String(row.platform),
    capabilities: parseJson<string[]>(row.capabilities, []), channel: String(row.channel), createdAt: Number(row.created_at),
    lastSeenAt: row.last_seen_at == null ? null : Number(row.last_seen_at),
    mode: row.mode === "push" || row.mode === "poll" ? row.mode : null,
    paused: Number(row.paused) === 1, linkPaused: Number(row.link_paused) === 1,
    pushReady: typeof row.fcm_token === "string" && row.fcm_token.length > 0,
  };
}

function action(row: Row): QueuedAction {
  return {
    id: String(row.id), deviceId: String(row.device_id), name: String(row.name),
    params: parseJson<Record<string, unknown>>(row.params, {}), risk: row.risk === "confirma" ? "confirma" : "livre",
    status: String(row.status) as ActionStatus, createdAt: Number(row.created_at), expiresAt: Number(row.expires_at),
    result: parseJson<{ ok: boolean; detail: string } | null>(row.result, null),
    sessionId: (row.session_id as string | null) ?? null, confirmUntil: row.confirm_until == null ? null : Number(row.confirm_until),
  };
}

export class DesktopStore {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;

  constructor(source: StorageSource, private readonly now: () => number = Date.now) {
    const { db, close } = openStore(source, (raw) => { raw.exec(`
      CREATE TABLE IF NOT EXISTS desktop_devices (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL, capabilities TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE, channel TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_seen_at INTEGER,
        mode TEXT, paused INTEGER NOT NULL DEFAULT 0, link_paused INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER,
        rate_window INTEGER NOT NULL DEFAULT 0, rate_count INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS desktop_pairing (
        code_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS desktop_actions (
        id TEXT PRIMARY KEY, device_id TEXT NOT NULL, name TEXT NOT NULL, params TEXT NOT NULL, risk TEXT NOT NULL,
        status TEXT NOT NULL, session_id TEXT, turn_id TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        claimed_at INTEGER, finished_at INTEGER, result TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS desktop_actions_queue ON desktop_actions (device_id, status);
      CREATE TABLE IF NOT EXISTS desktop_routines (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, aliases TEXT NOT NULL, steps TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS desktop_log (
        at INTEGER NOT NULL, device_id TEXT, action_id TEXT, event TEXT NOT NULL, name TEXT, detail TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS desktop_log_at ON desktop_log (at);
      CREATE TABLE IF NOT EXISTS desktop_aliases (alias TEXT PRIMARY KEY, target TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS desktop_folders (name TEXT PRIMARY KEY, device_id TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS desktop_links (name TEXT PRIMARY KEY, uri TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS desktop_pending (
        session_id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS desktop_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT;
    `);
      const columns = raw.prepare("PRAGMA table_info(desktop_actions)").all().map((column) => String(column.name));
      if (!columns.includes("confirm_until")) raw.exec("ALTER TABLE desktop_actions ADD COLUMN confirm_until INTEGER");
      const deviceColumns = raw.prepare("PRAGMA table_info(desktop_devices)").all().map((column) => String(column.name));
      if (!deviceColumns.includes("fcm_token")) raw.exec("ALTER TABLE desktop_devices ADD COLUMN fcm_token TEXT");
    });
    this.db = db;
    this.closeDatabase = close;
  }

  close(): Promise<void> { return this.closeDatabase(); }

  async log(event: string, entry: { deviceId?: string; actionId?: string; name?: string; detail?: string } = {}): Promise<void> {
    await this.db.run("INSERT INTO desktop_log (at, device_id, action_id, event, name, detail) VALUES (?, ?, ?, ?, ?, ?)",
      [this.now(), entry.deviceId ?? null, entry.actionId ?? null, event, entry.name ?? null, entry.detail?.slice(0, 300) ?? null]);
  }

  async recentLog(limit = 50): Promise<LogEntry[]> {
    const rows = await this.db.all("SELECT * FROM desktop_log ORDER BY rowid DESC LIMIT ?", [Math.min(Math.max(1, limit), 200)]);
    return rows.map((row) => ({ at: Number(row.at), deviceId: (row.device_id as string | null) ?? null,
      actionId: (row.action_id as string | null) ?? null, event: String(row.event), name: (row.name as string | null) ?? null,
      detail: (row.detail as string | null) ?? null }));
  }

  /**
   * A new code. Older open codes are dropped: only the latest one pairs. "digits": six digits, typed on the PC.
   * "qr": 32 random characters, read from a QR code by the Android app, never typed.
   */
  async createPairingCode(kind: "digits" | "qr" = "digits"): Promise<{ code: string; expiresAt: number }> {
    const code = kind === "qr" ? randomBytes(24).toString("base64url") : String(randomInt(0, 1_000_000)).padStart(6, "0");
    const now = this.now();
    const expiresAt = now + desktopLimits.pairingMs;
    await this.db.transaction("desktop:pairing", async (tx) => {
      await tx.run("DELETE FROM desktop_pairing");
      await tx.run("INSERT INTO desktop_pairing (code_hash, created_at, expires_at) VALUES (?, ?, ?)", [codeHash(code), now, expiresAt]);
    });
    await this.log("pairing_code");
    return { code, expiresAt };
  }

  /**
   * Trades a valid code for a device and its token, once. A wrong code counts a failure against the open code; after
   * a few, the code is gone and a new one has to be asked for in the VOID.
   */
  async pair(input: { code: string; name: string; platform: string; capabilities: string[] }):
    Promise<{ device: Device; token: string } | { error: "invalid" }> {
    const now = this.now();
    const result = await this.db.transaction("desktop:pairing", async (tx) => {
      await tx.run("DELETE FROM desktop_pairing WHERE expires_at <= ? OR failures >= ?", [now, desktopLimits.pairingFailures]);
      const found = pairingCodePattern.test(input.code)
        ? await tx.get("SELECT code_hash FROM desktop_pairing WHERE code_hash = ?", [codeHash(input.code)]) : undefined;
      if (!found) {
        await tx.run("UPDATE desktop_pairing SET failures = failures + 1");
        await tx.run("DELETE FROM desktop_pairing WHERE failures >= ?", [desktopLimits.pairingFailures]);
        return undefined;
      }
      await tx.run("DELETE FROM desktop_pairing WHERE code_hash = ?", [found.code_hash as string]);
      const id = randomUUID();
      const token = tokenPrefix + randomBytes(32).toString("base64url");
      const channel = "voidlink-" + randomBytes(16).toString("hex");
      await tx.run(`INSERT INTO desktop_devices (id, name, platform, capabilities, token_hash, channel, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, input.name, input.platform, JSON.stringify(input.capabilities), hashSecret(token), channel, now]);
      return { id, token };
    });
    if (!result) {
      await this.log("pairing_refused");
      return { error: "invalid" };
    }
    await this.log("paired", { deviceId: result.id, name: input.name });
    return { device: (await this.device(result.id))!, token: result.token };
  }

  async device(id: string): Promise<Device | undefined> {
    const row = await this.db.get("SELECT * FROM desktop_devices WHERE id = ? AND revoked_at IS NULL", [id]);
    return row ? device(row) : undefined;
  }

  async deviceByToken(token: string): Promise<Device | undefined> {
    if (!token.startsWith(tokenPrefix) || token.length > 100) return;
    const row = await this.db.get("SELECT * FROM desktop_devices WHERE token_hash = ? AND revoked_at IS NULL", [hashSecret(token)]);
    return row ? device(row) : undefined;
  }

  /** The Firebase token of an Android device, as its app reports it; undefined forgets it. Never logged. */
  async setFcmToken(id: string, token: string | undefined): Promise<void> {
    await this.db.run("UPDATE desktop_devices SET fcm_token = ? WHERE id = ? AND revoked_at IS NULL", [token ?? null, id]);
    await this.log(token ? "push_token" : "push_token_dropped", { deviceId: id });
  }

  async fcmToken(id: string): Promise<string | undefined> {
    const row = await this.db.get("SELECT fcm_token FROM desktop_devices WHERE id = ? AND revoked_at IS NULL", [id]);
    return typeof row?.fcm_token === "string" ? row.fcm_token : undefined;
  }

  async setCapabilities(id: string, capabilities: string[]): Promise<void> {
    await this.db.run("UPDATE desktop_devices SET capabilities = ? WHERE id = ?", [JSON.stringify(capabilities), id]);
  }

  async devices(): Promise<Device[]> {
    return (await this.db.all("SELECT * FROM desktop_devices WHERE revoked_at IS NULL ORDER BY rowid")).map(device);
  }

  /** The devices that run actions: every paired device but the reactor. */
  async linkDevices(): Promise<Device[]> {
    return (await this.devices()).filter((item) => item.platform !== "reactor");
  }

  async revoke(id: string): Promise<boolean> {
    const { changes } = await this.db.run("UPDATE desktop_devices SET revoked_at = ?, fcm_token = NULL WHERE id = ? AND revoked_at IS NULL", [this.now(), id]);
    if (changes) {
      await this.db.run("UPDATE desktop_actions SET status = 'refused', finished_at = ? WHERE device_id = ? AND status = 'queued'", [this.now(), id]);
      await this.log("revoked", { deviceId: id });
    }
    return changes > 0;
  }

  /** "pausar Link" by voice: every device refuses new actions until resumed. */
  async setPaused(paused: boolean): Promise<number> {
    const { changes } = await this.db.run("UPDATE desktop_devices SET paused = ? WHERE revoked_at IS NULL", [paused ? 1 : 0]);
    if (paused) await this.db.run("UPDATE desktop_actions SET status = 'refused', finished_at = ? WHERE status = 'queued'", [this.now()]);
    await this.log(paused ? "paused" : "resumed", { detail: "voz" });
    return changes;
  }

  /**
   * One request of the Link: counts it against the device's per-minute limit and records when it was last seen, in
   * which mode and whether it is paused on the PC. False past the limit.
   */
  async touch(id: string, state: { mode?: LinkMode | undefined; linkPaused?: boolean | undefined } = {}): Promise<boolean> {
    const now = this.now();
    const window = Math.floor(now / 60_000);
    return this.db.transaction("desktop:device:" + id, async (tx) => {
      const row = await tx.get("SELECT rate_window, rate_count, mode, link_paused FROM desktop_devices WHERE id = ?", [id]);
      if (!row) return false;
      const count = Number(row.rate_window) === window ? Number(row.rate_count) + 1 : 1;
      if (count > desktopLimits.requestsPerMinute) return false;
      await tx.run("UPDATE desktop_devices SET rate_window = ?, rate_count = ?, last_seen_at = ?, mode = ?, link_paused = ? WHERE id = ?",
        [window, count, now, state.mode ?? (row.mode as string | null) ?? null,
          state.linkPaused === undefined ? Number(row.link_paused) : state.linkPaused ? 1 : 0, id]);
      return true;
    });
  }

  /** Whether the device's Link is alive and working: it took an action a moment ago and has not answered it yet. */
  async busy(deviceId: string): Promise<boolean> {
    return !!await this.db.get("SELECT id FROM desktop_actions WHERE device_id = ? AND status = 'claimed' AND claimed_at > ? LIMIT 1",
      [deviceId, this.now() - desktopLimits.queueMs]);
  }

  /**
   * Queues a validated action. The same one, asked a moment ago by another conversation, is returned instead of being
   * queued again (never one that waits for "sim", nor one whose result is private). Refused when the device is paused or
   * past its per-minute limit.
   */
  async enqueue(input: { deviceId: string; name: string; params: Record<string, unknown>; risk: Risk; sessionId?: string; turnId?: string;
    /** Wait for the user's "sim" instead of going to the Link now. */ awaiting?: boolean;
    /** The result is read once, by the turn that asked. */ privateResult?: boolean }):
    Promise<QueuedAction | { refused: "paused" | "rate" | "unknown_device" }> {
    const now = this.now();
    const id = randomUUID();
    let repeated: string | undefined;
    const refused = await this.db.transaction("desktop:device:" + input.deviceId, async (tx) => {
      const row = await tx.get("SELECT paused FROM desktop_devices WHERE id = ? AND revoked_at IS NULL", [input.deviceId]);
      if (!row) return "unknown_device" as const;
      if (Number(row.paused) === 1) return "paused" as const;
      if (!input.awaiting && !input.privateResult && input.sessionId) {
        const same = await tx.get(`SELECT id FROM desktop_actions WHERE device_id = ? AND name = ? AND params = ? AND session_id <> ?
          AND status IN ('queued', 'claimed', 'done') AND confirm_until IS NULL AND created_at > ? ORDER BY rowid DESC LIMIT 1`,
          [input.deviceId, input.name, JSON.stringify(input.params), input.sessionId, now - desktopLimits.repeatMs]);
        if (same) { repeated = String(same.id); return undefined; }
      }
      const recent = await tx.get("SELECT COUNT(*) AS n FROM desktop_actions WHERE device_id = ? AND created_at > ?",
        [input.deviceId, now - 60_000]);
      if (Number(recent?.n ?? 0) >= desktopLimits.actionsPerMinute) return "rate" as const;
      const confirmUntil = input.awaiting ? now + desktopLimits.confirmMs : null;
      await tx.run(`INSERT INTO desktop_actions (id, device_id, name, params, risk, status, session_id, turn_id, created_at, expires_at, confirm_until)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, input.deviceId, input.name, JSON.stringify(input.params), input.risk,
        input.awaiting ? "awaiting" : "queued", input.sessionId ?? null, input.turnId ?? null, now,
        (confirmUntil ?? now) + desktopLimits.queueMs, confirmUntil]);
      return undefined;
    });
    if (refused) {
      await this.log("refused", { deviceId: input.deviceId, name: input.name, detail: refused });
      return { refused };
    }
    if (repeated) {
      await this.log("repeated", { deviceId: input.deviceId, actionId: repeated, name: input.name });
      return (await this.action(repeated))!;
    }
    await this.log(input.awaiting ? "awaiting_confirmation" : "requested", { deviceId: input.deviceId, actionId: id, name: input.name });
    return (await this.action(id))!;
  }

  async action(id: string): Promise<QueuedAction | undefined> {
    const row = await this.db.get("SELECT * FROM desktop_actions WHERE id = ?", [id]);
    return row ? action(row) : undefined;
  }

  /** Marks queued actions past their time as expired (they never run) and logs each. */
  async expire(): Promise<number> {
    const now = this.now();
    const rows = await this.db.all(`SELECT id, device_id, name, status FROM desktop_actions
      WHERE (status = 'queued' AND expires_at <= ?) OR (status = 'awaiting' AND confirm_until <= ?)`, [now, now]);
    for (const row of rows) {
      const { changes } = await this.db.run("UPDATE desktop_actions SET status = 'expired', finished_at = ? WHERE id = ? AND status = ?",
        [now, row.id as string, row.status as string]);
      if (changes) await this.log(row.status === "awaiting" ? "confirmation_expired" : "expired",
        { deviceId: String(row.device_id), actionId: String(row.id), name: String(row.name) });
    }
    return rows.length;
  }

  /** The device's oldest action still in time, now claimed so that no other request hands it out again. */
  async claimNext(deviceId: string): Promise<QueuedAction | undefined> {
    await this.expire();
    const now = this.now();
    const claimed = await this.db.transaction("desktop:device:" + deviceId, async (tx) => {
      const row = await tx.get(`SELECT id FROM desktop_actions WHERE device_id = ? AND status = 'queued' AND expires_at > ?
        ORDER BY rowid LIMIT 1`, [deviceId, now]);
      if (!row) return undefined;
      await tx.run("UPDATE desktop_actions SET status = 'claimed', claimed_at = ? WHERE id = ?", [now, row.id as string]);
      return String(row.id);
    });
    return claimed ? this.action(claimed) : undefined;
  }

  /** The Link's report on a claimed action of its own. */
  async finish(deviceId: string, actionId: string, ok: boolean, detail: string, privateResult = false): Promise<boolean> {
    const asked = privateResult ? await this.action(actionId) : undefined;
    const late = privateResult && (!asked || this.now() - asked.createdAt > desktopLimits.privateMs);
    const result = JSON.stringify({ ok, detail: late ? "(chegou tarde; conteúdo descartado)" : detail.slice(0, desktopLimits.resultChars) });
    const { changes } = await this.db.run(`UPDATE desktop_actions SET status = ?, finished_at = ?, result = ?
      WHERE id = ? AND device_id = ? AND status = 'claimed'`, [ok ? "done" : "failed", this.now(), result, actionId, deviceId]);
    if (changes) {
      const done = await this.action(actionId);
      // Private results (the clipboard) never reach the log.
      await this.log(ok ? "executed" : "failed", { deviceId, actionId, ...(done ? { name: done.name } : {}),
        detail: privateResult ? "(conteúdo omitido)" : detail });
      if (ok && done?.name === "folder.add" && typeof done.params.name === "string") {
        await this.db.run(`INSERT INTO desktop_folders (name, device_id, created_at) VALUES (?, ?, ?)
          ON CONFLICT (name) DO UPDATE SET device_id = excluded.device_id`, [fold(done.params.name), deviceId, this.now()]);
      }
    }
    return changes > 0;
  }

  /** The result of an action, read once by the turn; a private one is wiped right after. */
  async takeResult(actionId: string, privateResult: boolean): Promise<QueuedAction | undefined> {
    const found = await this.action(actionId);
    if (found && privateResult && found.result) {
      await this.db.run("UPDATE desktop_actions SET result = ? WHERE id = ?", [JSON.stringify({ ok: found.result.ok, detail: "(lido)" }), actionId]);
    }
    return found;
  }

  /** The newest action of this session still waiting for "sim". */
  async pendingConfirmation(sessionId: string): Promise<QueuedAction | undefined> {
    await this.expire();
    const row = await this.db.get(`SELECT * FROM desktop_actions WHERE session_id = ? AND status = 'awaiting' AND confirm_until > ?
      ORDER BY rowid DESC LIMIT 1`, [sessionId, this.now()]);
    return row ? action(row) : undefined;
  }

  /** "sim": the action goes to the queue, with its own 30 s from now. "não": refused. */
  async answer(actionId: string, yes: boolean): Promise<QueuedAction | undefined> {
    const now = this.now();
    const { changes } = await this.db.run(`UPDATE desktop_actions SET status = ?, expires_at = ?, finished_at = ?
      WHERE id = ? AND status = 'awaiting' AND confirm_until > ?`,
      [yes ? "queued" : "refused", now + desktopLimits.queueMs, yes ? null : now, actionId, now]);
    if (!changes) return undefined;
    const answered = await this.action(actionId);
    await this.log(yes ? "confirmed" : "declined", { actionId, ...(answered ? { deviceId: answered.deviceId, name: answered.name } : {}) });
    return answered;
  }

  /** Ids the Link returned in this session's recent file lists: the only ids file.open may use. */
  async listedFileIds(sessionId: string): Promise<Set<string>> {
    const rows = await this.db.all(`SELECT result FROM desktop_actions WHERE session_id = ? AND status = 'done'
      AND name IN ('file.find', 'downloads.recent') AND created_at > ?`, [sessionId, this.now() - 30 * 60_000]);
    const ids = new Set<string>();
    for (const row of rows) for (const match of String(row.result ?? "").matchAll(/\[([a-z0-9]{6})\]/g)) ids.add(match[1]!);
    return ids;
  }

  /** The user's own words: aliases, registered folders and routine names. */
  async aliasBook(): Promise<AliasBook> {
    const apps = Object.fromEntries((await this.db.all("SELECT alias, target FROM desktop_aliases ORDER BY created_at, alias"))
      .map((row) => [String(row.alias), String(row.target)]));
    const folders = (await this.db.all("SELECT name FROM desktop_folders ORDER BY created_at, name")).map((row) => String(row.name));
    const routines = (await this.db.all("SELECT name FROM desktop_routines ORDER BY rowid")).map((row) => String(row.name));
    const links = (await this.db.all("SELECT name FROM desktop_links ORDER BY created_at, name")).map((row) => String(row.name));
    return { apps, folders, routines, links };
  }

  // --- Saved links (the link itself is never logged)

  async setLink(name: string, uri: string): Promise<"saved" | "full"> {
    const key = bareName(name);
    const count = await this.db.get("SELECT COUNT(*) AS n FROM desktop_links WHERE name <> ?", [key]);
    if (Number(count?.n ?? 0) >= desktopLimits.aliases) return "full";
    await this.db.run(`INSERT INTO desktop_links (name, uri, created_at) VALUES (?, ?, ?)
      ON CONFLICT (name) DO UPDATE SET uri = excluded.uri`, [key, uri, this.now()]);
    await this.log("link_saved", { detail: key });
    return "saved";
  }

  async link(name: string): Promise<string | undefined> {
    const row = await this.db.get("SELECT uri FROM desktop_links WHERE name = ?", [bareName(name)]);
    return row ? String(row.uri) : undefined;
  }

  async removeLink(name: string): Promise<boolean> {
    const { changes } = await this.db.run("DELETE FROM desktop_links WHERE name = ?", [bareName(name)]);
    if (changes) await this.log("link_removed", { detail: bareName(name) });
    return changes > 0;
  }

  // --- Settings kept on the server (the Spotify switch, its sealed token, the open OAuth state)

  async setting(key: string): Promise<string | undefined> {
    const row = await this.db.get("SELECT value FROM desktop_settings WHERE key = ?", [key]);
    return row ? String(row.value) : undefined;
  }

  async setSetting(key: string, value: string | undefined): Promise<void> {
    if (value === undefined) await this.db.run("DELETE FROM desktop_settings WHERE key = ?", [key]);
    else await this.db.run(`INSERT INTO desktop_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [key, value, this.now()]);
  }

  /** Reads and deletes in one step: a one-time value (the OAuth state) cannot be used twice. */
  async takeSetting(key: string): Promise<string | undefined> {
    return this.db.transaction("desktop:setting:" + key, async (tx) => {
      const row = await tx.get("SELECT value FROM desktop_settings WHERE key = ?", [key]);
      if (row) await tx.run("DELETE FROM desktop_settings WHERE key = ?", [key]);
      return row ? String(row.value) : undefined;
    });
  }

  // --- Routines

  async routines(): Promise<Routine[]> {
    return (await this.db.all("SELECT id, name, aliases, steps FROM desktop_routines ORDER BY rowid")).map((row) => ({
      id: String(row.id), name: String(row.name), aliases: parseJson<string[]>(row.aliases, []), steps: parseJson<RoutineStep[]>(row.steps, []),
    }));
  }

  /** By its name or one of its aliases, however the user wrote it. */
  async routine(name: string): Promise<Routine | undefined> {
    const key = bareName(name);
    return (await this.routines()).find((routine) => [routine.name, ...routine.aliases].some((known) => bareName(known) === key));
  }

  /** Creates a routine, or replaces the steps of the one with this id. "taken": another one has the name. */
  async saveRoutine(input: { id?: string; name: string; steps: RoutineStep[] }): Promise<"saved" | "full" | "taken" | "gone"> {
    const now = this.now();
    const saved = await this.db.transaction("desktop:routines", async (tx) => {
      if (input.id) {
        const { changes } = await tx.run("UPDATE desktop_routines SET steps = ?, updated_at = ? WHERE id = ?", [JSON.stringify(input.steps), now, input.id]);
        return changes ? "saved" as const : "gone" as const;
      }
      const rows = await tx.all("SELECT name, aliases FROM desktop_routines");
      if (rows.length >= desktopLimits.routines) return "full" as const;
      const key = bareName(input.name);
      if (rows.some((row) => [String(row.name), ...parseJson<string[]>(row.aliases, [])].some((known) => bareName(known) === key))) return "taken" as const;
      await tx.run("INSERT INTO desktop_routines (id, name, aliases, steps, created_at, updated_at) VALUES (?, ?, '[]', ?, ?, ?)",
        [randomUUID(), input.name, JSON.stringify(input.steps), now, now]);
      return "saved" as const;
    });
    if (saved === "saved") await this.log("routine_saved", { name: input.name, detail: input.steps.map(({ action: step }) => step).join(", ") });
    return saved;
  }

  async renameRoutine(id: string, name: string): Promise<boolean> {
    const { changes } = await this.db.run("UPDATE desktop_routines SET name = ?, updated_at = ? WHERE id = ?", [name, this.now(), id]);
    if (changes) await this.log("routine_renamed", { name });
    return changes > 0;
  }

  async setRoutineAliases(id: string, aliases: string[]): Promise<void> {
    await this.db.run("UPDATE desktop_routines SET aliases = ?, updated_at = ? WHERE id = ?", [JSON.stringify(aliases), this.now(), id]);
  }

  async deleteRoutine(id: string, name: string): Promise<boolean> {
    const { changes } = await this.db.run("DELETE FROM desktop_routines WHERE id = ?", [id]);
    if (changes) await this.log("routine_deleted", { name });
    return changes > 0;
  }

  // --- The open question of a session: one at a time, so "sim" always answers the last thing asked

  async ask(sessionId: string, pending: Pending): Promise<void> {
    const now = this.now();
    await this.db.run("UPDATE desktop_actions SET status = 'refused', finished_at = ? WHERE session_id = ? AND status = 'awaiting'", [now, sessionId]);
    await this.db.run(`INSERT INTO desktop_pending (session_id, kind, payload, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (session_id) DO UPDATE SET kind = excluded.kind, payload = excluded.payload, created_at = excluded.created_at, expires_at = excluded.expires_at`,
      [sessionId, pending.kind, JSON.stringify(pending), now, now + (pending.kind === "save" || pending.kind === "secretary" ? desktopLimits.draftMs : desktopLimits.confirmMs)]);
  }

  /** The session's open question, left open. */
  async question(sessionId: string): Promise<Pending | undefined> {
    const row = await this.db.get("SELECT payload FROM desktop_pending WHERE session_id = ? AND expires_at > ?", [sessionId, this.now()]);
    return row ? parseJson<Pending | undefined>(row.payload, undefined) : undefined;
  }

  async dropQuestion(sessionId: string): Promise<void> {
    await this.db.run("DELETE FROM desktop_pending WHERE session_id = ?", [sessionId]);
  }

  /** Whether "sim" would answer something now. Takes nothing. */
  async hasQuestion(sessionId: string): Promise<boolean> {
    return !!await this.db.get("SELECT 1 AS open FROM desktop_pending WHERE session_id = ? AND expires_at > ?", [sessionId, this.now()]) ||
      !!await this.pendingConfirmation(sessionId);
  }

  /** Takes the session's open question, once: a second "sim" finds nothing. */
  async takeQuestion(sessionId: string): Promise<Pending | undefined> {
    const row = await this.db.get("SELECT payload, created_at FROM desktop_pending WHERE session_id = ? AND expires_at > ?", [sessionId, this.now()]);
    if (!row) return undefined;
    const { changes } = await this.db.run("DELETE FROM desktop_pending WHERE session_id = ? AND payload = ?", [sessionId, String(row.payload)]);
    return changes ? parseJson<Pending | undefined>(row.payload, undefined) : undefined;
  }

  /** An action the Link never picked up is withdrawn, so it cannot run after the routine gave up. False: it was picked up. */
  async withdraw(actionId: string): Promise<boolean> {
    const { changes } = await this.db.run("UPDATE desktop_actions SET status = 'refused', finished_at = ? WHERE id = ? AND status = 'queued'", [this.now(), actionId]);
    if (changes) await this.log("withdrawn", { actionId });
    return changes > 0;
  }

  async setAlias(alias: string, target: string): Promise<"saved" | "full"> {
    const key = bareName(alias);
    const count = await this.db.get("SELECT COUNT(*) AS n FROM desktop_aliases WHERE alias <> ?", [key]);
    if (Number(count?.n ?? 0) >= desktopLimits.aliases) return "full";
    await this.db.run(`INSERT INTO desktop_aliases (alias, target, created_at) VALUES (?, ?, ?)
      ON CONFLICT (alias) DO UPDATE SET target = excluded.target`, [key, target, this.now()]);
    await this.log("alias_saved", { detail: `${key} → ${target}` });
    return "saved";
  }

  async removeAlias(alias: string): Promise<boolean> {
    const { changes } = await this.db.run("DELETE FROM desktop_aliases WHERE alias = ?", [bareName(alias)]);
    if (changes) await this.log("alias_removed", { detail: bareName(alias) });
    return changes > 0;
  }

  /** Daily cleanup: expired codes and actions, old log lines. */
  async sweep(): Promise<number> {
    const now = this.now();
    const expired = await this.expire();
    await this.db.run("DELETE FROM desktop_pending WHERE expires_at <= ?", [now]);
    const codes = await this.db.run("DELETE FROM desktop_pairing WHERE expires_at <= ?", [now]);
    const actions = await this.db.run("DELETE FROM desktop_actions WHERE created_at <= ?", [now - desktopLimits.keepMs]);
    const log = await this.db.run("DELETE FROM desktop_log WHERE at <= ?", [now - desktopLimits.keepMs]);
    return expired + codes.changes + actions.changes + log.changes;
  }
}

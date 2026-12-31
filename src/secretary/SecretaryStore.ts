import { randomBytes, randomUUID } from "node:crypto";
import type { Database, Queryable, Row, SqlValue, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import { emptySchedule, type Manner, mannerAt, nightAt, type Schedule, type Span } from "./schedule.js";
import { dayMs, defaultZone, type Day, hourMs, minuteMs, nextOccurrence, type Rule } from "./time.js";

/**
 * Reminders, tasks, hours and notices of the secretary, on SQLite or Postgres (migrations/postgres/014_secretary.sql).
 * A notice (delivery) is spoken once: devices know the next ones and, when the time comes, claim them here.
 *
 *   pending → claimed (45 s) → spoken → answered          also: skipped, cancelled ("missed" until 0.4.60)
 *
 * "spoken" is written before the sound. A device that dies in between leaves a silent notice, never a repeated one.
 */
export const secretaryLimits = {
  leaseMs: 45_000,
  /** Later than this, the notice says how much time has passed. */
  lateMs: 2 * minuteMs,
  /** What a device learns in advance. */
  horizonMs: 2 * dayMs,
  /** An important reminder without an answer comes back this often, this many times. */
  insistMs: 10 * minuteMs, insistTimes: 3,
  reminders: 200, tasks: 200, textChars: 200, claimed: 20, repeats: 200,
  keepMs: 90 * dayMs,
} as const;

export interface Reminder { id: string; text: string; at: number; rule: Rule | null; zone: string; important: boolean; createdAt: number }
export interface Task { id: string; title: string; dueDay: Day | null; priorityDay: Day | null }
export interface Notice {
  key: string; reminderId: string; text: string; important: boolean; repeats: boolean;
  /** When it was meant for, and when it is due (later, when snoozed or insisted on). */
  occurrence: number; dueAt: number; attempt: number; tries: number; status: string; spokenAt: number | null;
}
export interface Claim { token: string; manner: Manner; notices: Notice[]; more: boolean }
export type Answer = "done" | "snoozed" | "ignored";

/** A write refused because this deployment is a preview: its database is a copy of production's. */
export class SecretaryReadOnly extends Error {
  constructor() { super("The secretary does not write in a preview."); }
}

const json = <T>(text: unknown, fallback: T): T => { try { return typeof text === "string" ? JSON.parse(text) as T : fallback; } catch { return fallback; } };
const reminder = (row: Row): Reminder => ({ id: String(row.id), text: String(row.text), at: Number(row.at), rule: json<Rule | null>(row.rule, null),
  zone: String(row.zone), important: Number(row.important) === 1, createdAt: Number(row.created_at) });
const task = (row: Row): Task => ({ id: String(row.id), title: String(row.title), dueDay: row.due_day == null ? null : String(row.due_day),
  priorityDay: row.priority_day == null ? null : String(row.priority_day) });
const notice = (row: Row): Notice => ({ key: String(row.key), reminderId: String(row.subject_id), text: String(row.text), important: Number(row.important) === 1,
  repeats: row.rule != null, occurrence: Number(row.occurrence), dueAt: Number(row.due_at), attempt: Number(row.attempt), tries: Number(row.tries),
  status: String(row.status), spokenAt: row.spoken_at == null ? null : Number(row.spoken_at) });

const joined = `SELECT d.*, r.text, r.important, r.rule FROM secretary_deliveries d JOIN secretary_reminders r ON r.id = d.subject_id AND r.status = 'active'`;
/** Free to be claimed: never taken, or taken by a device that went away before speaking. */
const free = "(status = 'pending' OR (status = 'claimed' AND lease_until <= ?))";
const marks = (list: readonly unknown[]) => list.map(() => "?").join(", ");

export class SecretaryStore {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  readonly readOnly: boolean;

  constructor(source: StorageSource, private readonly now: () => number = Date.now, options: { readOnly?: boolean } = {}) {
    this.readOnly = options.readOnly === true;
    const { db, close } = openStore(source, (raw) => { raw.exec(`
      CREATE TABLE IF NOT EXISTS secretary_reminders (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL, rule TEXT, zone TEXT NOT NULL, important INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL, session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS secretary_reminders_status ON secretary_reminders (status);
      CREATE TABLE IF NOT EXISTS secretary_tasks (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, due_day TEXT, priority_day TEXT, status TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS secretary_schedule (
        kind TEXT NOT NULL, key TEXT NOT NULL, start_minute INTEGER, end_minute INTEGER, PRIMARY KEY (kind, key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS secretary_deliveries (
        key TEXT PRIMARY KEY, kind TEXT NOT NULL, subject_id TEXT NOT NULL, occurrence INTEGER NOT NULL, attempt INTEGER NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL, status TEXT NOT NULL, device_id TEXT, claim_token TEXT, lease_until INTEGER,
        manner TEXT, spoken_at INTEGER, answer TEXT, answered_at INTEGER, created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS secretary_deliveries_due ON secretary_deliveries (status, due_at);
      CREATE INDEX IF NOT EXISTS secretary_deliveries_token ON secretary_deliveries (claim_token);
      CREATE INDEX IF NOT EXISTS secretary_deliveries_subject ON secretary_deliveries (subject_id);
      CREATE TABLE IF NOT EXISTS secretary_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    `); });
    this.db = db;
    this.closeDatabase = close;
  }

  close(): Promise<void> { return this.closeDatabase(); }

  /** Called after each write, for the signal to the devices. */
  onWrite: (() => void) | undefined;

  /** Every write goes through here: one at a time, and the revision tells the devices that something changed. */
  private async write<T>(action: (tx: Queryable) => Promise<T>): Promise<T> {
    if (this.readOnly) throw new SecretaryReadOnly();
    const written = await this.db.transaction("secretary", async (tx) => {
      const result = await action(tx);
      await tx.run(`INSERT INTO secretary_settings (key, value) VALUES ('revision', '1')
        ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(secretary_settings.value AS BIGINT) + 1 AS TEXT)`);
      return result;
    });
    this.onWrite?.();
    return written;
  }

  /** What the devices were last told about, replaced (src/secretary/signal.ts). Not a write: the list did not change. */
  swapSignalled(marks: string[]): Promise<string[]> {
    return this.db.transaction("secretary", async (tx) => {
      const before = json<string[]>((await tx.get("SELECT value FROM secretary_settings WHERE key = 'signalled'"))?.value, []);
      await SecretaryStore.put(tx, "signalled", marks);
      return before;
    });
  }

  private static put(tx: Queryable, key: string, value: unknown) {
    return tx.run("INSERT INTO secretary_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, JSON.stringify(value)]);
  }

  // --- Hours -------------------------------------------------------------------------------------------------------

  schedule(): Promise<Schedule> { return this.readSchedule(this.db); }

  private async readSchedule(db: Queryable): Promise<Schedule> {
    const settings = new Map((await db.all("SELECT key, value FROM secretary_settings")).map((row) => [String(row.key), row.value]));
    const schedule = emptySchedule(json(settings.get("zone"), defaultZone));
    schedule.commute = json(settings.get("commute"), schedule.commute);
    schedule.sleep = json(settings.get("sleep"), schedule.sleep);
    schedule.early = json(settings.get("early"), schedule.early);
    schedule.evening = json(settings.get("evening"), schedule.evening);
    schedule.override = json(settings.get("override"), schedule.override);
    for (const row of await db.all("SELECT kind, key, start_minute, end_minute FROM secretary_schedule")) {
      const key = String(row.key), span: Span | null = row.start_minute == null ? null : { start: Number(row.start_minute), end: Number(row.end_minute) };
      if (row.kind === "day") schedule.days[key] = span;
      else if (!span) continue;
      else if (row.kind === "week") schedule.week[Number(key)] = span;
      else if (row.kind === "sleepweek") schedule.sleepWeek[Number(key)] = span;
      else if (row.kind === "sleepday") schedule.sleepDays[key] = span;
    }
    return schedule;
  }

  async revision(): Promise<number> {
    return Number((await this.db.get("SELECT value FROM secretary_settings WHERE key = 'revision'"))?.value ?? 0);
  }

  setSetting(key: "commute" | "sleep" | "early" | "evening" | "override", value: unknown): Promise<void> {
    return this.write(async (tx) => {
      await SecretaryStore.put(tx, key, value);
      // A new usual night replaces what had been moved around the old one.
      if (key === "sleep") await tx.run("DELETE FROM secretary_schedule WHERE kind IN ('sleepweek', 'sleepday')");
    });
  }

  /** The weekly pattern. `whole`: these are all the working days. Shifts set for dates ahead give way to it; days off stay. */
  setWeek(days: readonly number[], span: Span, options: { whole: boolean; from: Day }): Promise<void> {
    return this.write(async (tx) => {
      if (options.whole) await tx.run("DELETE FROM secretary_schedule WHERE kind IN ('week', 'sleepweek')");
      await tx.run("DELETE FROM secretary_schedule WHERE kind = 'day' AND start_minute IS NOT NULL AND key >= ?", [options.from]);
      await tx.run("DELETE FROM secretary_schedule WHERE kind = 'sleepday' AND key >= ?", [options.from]);
      for (const day of days) await SecretaryStore.putSpan(tx, "week", String(day), span);
    });
  }

  setDays(kind: "day" | "sleepday" | "sleepweek", spans: readonly { key: string; span: Span | null }[]): Promise<void> {
    return this.write(async (tx) => { for (const { key, span } of spans) await SecretaryStore.putSpan(tx, kind, key, span); });
  }

  private static putSpan(tx: Queryable, kind: string, key: string, span: Span | null) {
    return tx.run(`INSERT INTO secretary_schedule (kind, key, start_minute, end_minute) VALUES (?, ?, ?, ?)
      ON CONFLICT (kind, key) DO UPDATE SET start_minute = excluded.start_minute, end_minute = excluded.end_minute`, [kind, key, span?.start ?? null, span?.end ?? null]);
  }

  // --- Reminders ---------------------------------------------------------------------------------------------------

  async createReminder(input: { text: string; at: number; rule?: Rule | undefined; zone: string; important: boolean; sessionId?: string }): Promise<Reminder | "full"> {
    const now = this.now(), id = randomUUID();
    return this.write(async (tx) => {
      if (Number((await tx.get("SELECT count(*) AS n FROM secretary_reminders WHERE status = 'active'"))?.n ?? 0) >= secretaryLimits.reminders) return "full";
      await tx.run(`INSERT INTO secretary_reminders (id, text, at, rule, zone, important, status, session_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        [id, input.text, input.at, input.rule ? JSON.stringify(input.rule) : null, input.zone, input.important ? 1 : 0, input.sessionId ?? null, now, now]);
      await this.enqueue(tx, id, input.at, input.at);
      return { id, text: input.text, at: input.at, rule: input.rule ?? null, zone: input.zone, important: input.important, createdAt: now };
    });
  }

  /** Puts a notice on the list. The key makes a second one for the same occurrence and attempt impossible. */
  /** False: it was already there. */
  private async enqueue(tx: Queryable, id: string, occurrence: number, dueAt: number, attempt = 0, tries = 0): Promise<boolean> {
    const { changes } = await tx.run(`INSERT INTO secretary_deliveries (key, kind, subject_id, occurrence, attempt, tries, due_at, status, created_at)
      VALUES (?, 'reminder', ?, ?, ?, ?, ?, 'pending', ?) ON CONFLICT (key) DO NOTHING`,
      [`lembrete:${id}:${occurrence}:${attempt}`, id, occurrence, attempt, tries, dueAt, this.now()]);
    return changes > 0;
  }

  async reminders(): Promise<Reminder[]> {
    return (await this.db.all("SELECT * FROM secretary_reminders WHERE status = 'active' ORDER BY at")).map(reminder);
  }

  /** What is still to be said, soonest first. */
  async upcoming(until = Number.MAX_SAFE_INTEGER): Promise<Notice[]> {
    return (await this.db.all(`${joined} WHERE d.status IN ('pending', 'claimed') AND d.due_at <= ? ORDER BY d.due_at, d.key`, [until])).map(notice);
  }

  /** Said or missed, and still without an answer: what the list shows as open, for a week since it was said. */
  async unanswered(): Promise<Notice[]> {
    return (await this.db.all(`${joined} WHERE d.status IN ('spoken', 'missed') AND coalesce(d.spoken_at, d.due_at) > ? ORDER BY d.due_at DESC LIMIT 50`, [this.now() - 7 * dayMs])).map(notice);
  }

  cancelReminders(ids: readonly string[]): Promise<number> {
    if (!ids.length) return Promise.resolve(0);
    return this.write(async (tx) => {
      const { changes } = await tx.run(`UPDATE secretary_reminders SET status = 'cancelled', updated_at = ? WHERE status = 'active' AND id IN (${marks(ids)})`, [this.now(), ...ids]);
      await tx.run(`UPDATE secretary_deliveries SET status = 'cancelled' WHERE status IN ('pending', 'claimed') AND subject_id IN (${marks(ids)})`, [...ids]);
      return changes;
    });
  }

  /** Another time for a reminder. False: it was cancelled or finished meanwhile. */
  moveReminder(id: string, at: number, rule: Rule | null): Promise<boolean> {
    return this.write(async (tx) => {
      const { changes } = await tx.run("UPDATE secretary_reminders SET at = ?, rule = ?, updated_at = ? WHERE id = ? AND status = 'active'",
        [at, rule ? JSON.stringify(rule) : null, this.now(), id]);
      if (!changes) return false;
      await tx.run("UPDATE secretary_deliveries SET status = 'cancelled' WHERE subject_id = ? AND status IN ('pending', 'claimed')", [id]);
      const attempt = await this.nextAttempt(tx, id, at);
      await this.enqueue(tx, id, at, at, attempt);
      return true;
    });
  }

  private async nextAttempt(tx: Queryable, id: string, occurrence: number) {
    return Number((await tx.get("SELECT coalesce(max(attempt), -1) AS last FROM secretary_deliveries WHERE subject_id = ? AND occurrence = ?", [id, occurrence]))?.last ?? -1) + 1;
  }

  /** "É importante", said right after creating it. */
  async markImportant(sessionId: string, since: number): Promise<Reminder | undefined> {
    const row = await this.db.get("SELECT * FROM secretary_reminders WHERE session_id = ? AND status = 'active' AND created_at >= ? ORDER BY created_at DESC LIMIT 1", [sessionId, since]);
    if (!row) return undefined;
    await this.write((tx) => tx.run("UPDATE secretary_reminders SET important = 1, updated_at = ? WHERE id = ?", [this.now(), String(row.id)]));
    return { ...reminder(row), important: true };
  }

  // --- Notices: claim, speak, answer ---------------------------------------------------------------------------------

  /** The recurring notices nobody gave whose next time has passed too, with the last of those times. */
  private async overtaken(db: Queryable, now: number, schedule: Schedule): Promise<{ item: Notice; last: number }[]> {
    const rows = await db.all(`${joined} WHERE d.due_at <= ? AND ${free.replaceAll("status", "d.status").replaceAll("lease_until", "d.lease_until")} AND r.rule IS NOT NULL`, [now, now]);
    return rows.flatMap((row) => {
      const item = notice(row), last = this.lastTime(json<Rule | null>(row.rule, null), item.dueAt, now, schedule);
      return last ? [{ item, last }] : [];
    });
  }

  /** The last time of a rule after one instant and up to another, or 0. */
  private lastTime(rule: Rule | null, after: number, until: number, schedule: Schedule): number {
    let last = 0, at: number | undefined = after;
    for (let guard = 0; rule && guard < 5_000; guard++) {
      at = this.following(rule, at, schedule);
      if (at === undefined || at > until) break;
      last = at;
    }
    return last;
  }

  /**
   * The times of the recurring reminders after the one that waits in the table, which only gets the next when this one is
   * given. A device keeps them to ring without internet for more than one of them. A plain read; the keys are the ones
   * the table will use.
   */
  async repeats(until: number): Promise<Notice[]> {
    const now = this.now(), latest = new Map<string, Row>();
    if (this.readOnly) return [];
    for (const row of await this.db.all(`${joined} WHERE d.status IN ('pending', 'claimed') AND r.rule IS NOT NULL ORDER BY d.occurrence`)) latest.set(String(row.subject_id), row);
    if (!latest.size) return [];
    const schedule = await this.readSchedule(this.db), found: Notice[] = [];
    for (const row of latest.values()) {
      const item = notice(row), rule = json<Rule | null>(row.rule, null);
      let at: number | undefined = Math.max(now, item.occurrence);
      while (rule && found.length < 10 * secretaryLimits.repeats) {
        at = this.following(rule, at, schedule);
        if (at === undefined || at > until) break;
        found.push({ ...item, key: `lembrete:${item.reminderId}:${at}:0`, occurrence: at, dueAt: at, attempt: 0, tries: 0, status: "pending", spokenAt: null });
      }
    }
    return found.sort((a, b) => a.dueAt - b.dueAt).slice(0, secretaryLimits.repeats);
  }

  /** Of a recurring reminder missed several times only the last one counts. What nobody gave waits for the first device, however late. */
  private async settle(tx: Queryable, now: number, schedule: Schedule): Promise<void> {
    for (const { item, last } of await this.overtaken(tx, now, schedule)) {
      await tx.run("UPDATE secretary_deliveries SET status = 'skipped' WHERE key = ?", [item.key]);
      await this.enqueue(tx, item.reminderId, last, last);
    }
  }

  private following(rule: Rule, after: number, schedule: Schedule) {
    return nextOccurrence(rule, after, schedule.zone, (at) => nightAt(schedule, at));
  }

  private async scheduleNext(tx: Queryable, id: string, rule: Rule, after: number, schedule: Schedule) {
    const next = this.following(rule, after, schedule);
    if (next !== undefined) await this.enqueue(tx, id, next, next);
  }

  /** What a device should know: the late ones and those of the next 48 h. */
  async sync(): Promise<Notice[]> {
    const now = this.now();
    if (this.readOnly) return [];
    // Read first: a sync that changes nothing must not write, nor raise the revision that makes devices ask again.
    if ((await this.overtaken(this.db, now, await this.readSchedule(this.db))).length) await this.write(async (tx) => this.settle(tx, now, await this.readSchedule(tx)));
    return this.upcoming(now + secretaryLimits.horizonMs);
  }

  /**
   * One device takes everything that is due, together: five late reminders are one sentence. Undefined: nothing to say,
   * or another device has it. Each row changes only if it is still free, whatever the caller read before.
   * `can`: how this device is able to tell. It never takes what it would keep to itself.
   */
  async claim(deviceId: string, can: readonly Manner[] = ["speak", "notify"]): Promise<Claim | undefined> {
    const now = this.now();
    if (this.readOnly || !(await this.dueNow(this.db, now)).length) return undefined;
    return this.db.transaction("secretary", async (tx) => {
      const schedule = await this.readSchedule(tx);
      await this.settle(tx, now, schedule);
      const due = (await this.dueNow(tx, now)).map((item) => ({ item, manner: mannerAt(schedule, now, { kind: "reminder", important: item.important }).manner }));
      const manner = (["speak", "notify"] as const).find((wanted) => can.includes(wanted) && due.some((one) => one.manner === wanted));
      if (!manner) return undefined;
      const token = randomBytes(18).toString("base64url"), notices: Notice[] = [];
      const group = due.filter((one) => one.manner === manner);
      for (const { item } of group.slice(0, secretaryLimits.claimed)) {
        const { changes } = await tx.run(`UPDATE secretary_deliveries SET status = 'claimed', device_id = ?, claim_token = ?, lease_until = ?, manner = ?
          WHERE key = ? AND due_at <= ? AND ${free}`, [deviceId, token, now + secretaryLimits.leaseMs, manner, item.key, now, now]);
        if (changes === 1) notices.push(item);
      }
      const more = due.some((one) => one.manner !== "hold" && !notices.includes(one.item));
      return notices.length ? { token, manner, notices, more } : undefined;
    });
  }

  private async dueNow(db: Queryable, now: number): Promise<Notice[]> {
    return (await db.all(`${joined} WHERE d.due_at <= ? AND ${free.replaceAll("status", "d.status").replaceAll("lease_until", "d.lease_until")} ORDER BY d.due_at, d.key`, [now, now])).map(notice);
  }

  /**
   * "I am about to speak": from here on no other device may. What was cancelled since the claim is left out. The same
   * device asking again (its answer got lost) hears the same; an old token, whose notice someone else took, hears nothing.
   */
  async start(token: string, deviceId: string): Promise<Notice[]> {
    const now = this.now();
    return this.write(async (tx) => {
      const rows = await tx.all(`${joined} WHERE d.claim_token = ? AND d.device_id = ? AND (d.status = 'claimed' OR (d.status = 'spoken' AND d.spoken_at > ?)) ORDER BY d.due_at, d.key`,
        [token, deviceId, now - secretaryLimits.leaseMs]);
      const schedule = rows.length ? await this.readSchedule(tx) : undefined;
      const spoken: Notice[] = [];
      for (const row of rows) {
        const item = notice(row);
        spoken.push({ ...item, status: "spoken", spokenAt: item.spokenAt ?? now });
        if (item.status === "spoken") continue;
        await tx.run("UPDATE secretary_deliveries SET status = 'spoken', spoken_at = ?, lease_until = NULL WHERE key = ? AND claim_token = ?", [now, item.key, token]);
        await this.afterSpoken(tx, item, json<Rule | null>(row.rule, null), now, schedule!);
      }
      return spoken;
    });
  }

  /** The next time of a recurring reminder, and the return of an important one. */
  private async afterSpoken(tx: Queryable, item: Notice, rule: Rule | null, now: number, schedule: Schedule) {
    // Said to have been given long ago, without internet: a later time nobody gave is not lost, and it alone counts.
    const last = this.lastTime(rule, item.dueAt, now, schedule);
    if (last && await this.enqueue(tx, item.reminderId, last, last)) return;
    if (rule) await this.scheduleNext(tx, item.reminderId, rule, Math.max(now, item.occurrence), schedule);
    if (last) return;
    if (item.important && item.tries < secretaryLimits.insistTimes) {
      await this.enqueue(tx, item.reminderId, item.occurrence, now + secretaryLimits.insistMs, item.attempt + 1, item.tries + 1);
    }
  }

  /**
   * A device without internet already gave these, and says so when it is back. Only what nobody else gave changes, so
   * saying it twice is the same as once. How many changed.
   */
  told(keys: readonly string[], at: number, deviceId: string): Promise<number> {
    const now = this.now();
    return this.write(async (tx) => {
      await this.enqueueRepeats(tx, keys, now + minuteMs);
      const rows = await tx.all(`${joined} WHERE d.key IN (${marks(keys)}) AND d.due_at <= ?
        AND (d.status IN ('pending', 'missed') OR (d.status = 'claimed' AND (d.lease_until <= ? OR d.device_id = ?))) ORDER BY d.due_at`, [...keys, now + minuteMs, now, deviceId]);
      const schedule = rows.length ? await this.readSchedule(tx) : undefined, token = randomBytes(18).toString("base64url");
      for (const row of rows) {
        const item = notice(row);
        await tx.run("UPDATE secretary_deliveries SET status = 'spoken', spoken_at = ?, device_id = ?, claim_token = ?, lease_until = NULL WHERE key = ?",
          [Math.min(now, Math.max(at, item.dueAt)), deviceId, token, item.key]);
        await this.afterSpoken(tx, item, json<Rule | null>(row.rule, null), now, schedule!);
      }
      return rows.length;
    });
  }

  /** The ones of `repeats` a device gave before the table had them. Of a reminder cancelled meanwhile, nothing is kept. */
  private async enqueueRepeats(tx: Queryable, keys: readonly string[], until: number) {
    for (const key of keys) {
      const [, id, at, attempt] = key.split(":"), occurrence = Number(at);
      if (!id || attempt !== "0" || !(occurrence <= until)) continue;
      const row = await tx.get("SELECT created_at FROM secretary_reminders WHERE id = ? AND status = 'active' AND rule IS NOT NULL", [id]);
      if (row && occurrence > Number(row.created_at)) await this.enqueue(tx, id, occurrence, occurrence);
    }
  }

  /** What a device started a moment ago, for its audio. An old token, or another device's, has nothing to say. */
  async spokenBy(token: string, deviceId: string): Promise<Notice[]> {
    return (await this.db.all(`${joined} WHERE d.claim_token = ? AND d.device_id = ? AND d.status = 'spoken' AND d.spoken_at > ? ORDER BY d.due_at, d.key`,
      [token, deviceId, this.now() - 5 * minuteMs])).map(notice);
  }

  /** The last thing said aloud and still without an answer, with whatever was said together with it. */
  async lastSpoken(withinMs: number): Promise<{ token: string; notices: Notice[] } | undefined> {
    const last = await this.db.get("SELECT claim_token FROM secretary_deliveries WHERE status = 'spoken' AND spoken_at > ? ORDER BY spoken_at DESC LIMIT 1", [this.now() - withinMs]);
    if (!last) return undefined;
    const token = String(last.claim_token);
    const notices = (await this.db.all(`${joined} WHERE d.claim_token = ? AND d.status = 'spoken' ORDER BY d.due_at`, [token])).map(notice);
    return notices.length ? { token, notices } : undefined;
  }

  /** The user's answer to what was said under a token, or to one notice of it. `at`: when a snoozed one comes back. */
  answer(target: { token: string } | { key: string }, answer: Answer, at?: number): Promise<Notice[]> {
    const now = this.now();
    const [column, value] = "token" in target ? ["claim_token", target.token] : ["key", target.key];
    return this.write(async (tx) => {
      const items = (await tx.all(`${joined} WHERE d.${column} = ? AND d.status IN ('spoken', 'missed')`, [value as SqlValue])).map(notice);
      for (const item of items) {
        // An important one rang several times for the same occurrence: the answer is for all of them, and counts once.
        const { changes } = await tx.run("UPDATE secretary_deliveries SET status = 'answered', answer = ?, answered_at = ? WHERE subject_id = ? AND occurrence = ? AND status IN ('spoken', 'missed')",
          [answer, now, item.reminderId, item.occurrence]);
        if (!changes) continue;
        await tx.run("UPDATE secretary_deliveries SET status = 'cancelled' WHERE subject_id = ? AND occurrence = ? AND status IN ('pending', 'claimed')", [item.reminderId, item.occurrence]);
        if (answer === "snoozed" && at !== undefined) await this.enqueue(tx, item.reminderId, item.occurrence, at, await this.nextAttempt(tx, item.reminderId, item.occurrence));
        else if (!await tx.get("SELECT key FROM secretary_deliveries WHERE subject_id = ? AND status IN ('pending', 'claimed') LIMIT 1", [item.reminderId])) {
          await tx.run("UPDATE secretary_reminders SET status = 'done', updated_at = ? WHERE id = ?", [now, item.reminderId]);
        }
      }
      return items;
    });
  }

  // --- Tasks -------------------------------------------------------------------------------------------------------

  async tasks(): Promise<Task[]> {
    return (await this.db.all("SELECT * FROM secretary_tasks WHERE status = 'open' ORDER BY created_at, id")).map(task);
  }

  addTask(input: { title: string; dueDay?: Day | undefined; priorityDay?: Day | undefined }): Promise<Task | "full"> {
    const now = this.now(), id = randomUUID();
    return this.write(async (tx) => {
      if (Number((await tx.get("SELECT count(*) AS n FROM secretary_tasks WHERE status = 'open'"))?.n ?? 0) >= secretaryLimits.tasks) return "full";
      await tx.run("INSERT INTO secretary_tasks (id, title, due_day, priority_day, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'open', ?, ?)",
        [id, input.title, input.dueDay ?? null, input.priorityDay ?? null, now, now]);
      return { id, title: input.title, dueDay: input.dueDay ?? null, priorityDay: input.priorityDay ?? null };
    });
  }

  async updateTask(id: string, change: { status: "done" | "removed" } | { priorityDay: Day }): Promise<boolean> {
    const [column, value] = "status" in change ? ["status", change.status] : ["priority_day", change.priorityDay];
    return (await this.write((tx) => tx.run(`UPDATE secretary_tasks SET ${column} = ?, updated_at = ? WHERE id = ? AND status = 'open'`, [value as string, this.now(), id]))).changes > 0;
  }

  /** Daily cleanup (the cron route): what ended long ago, and exceptions of days that have passed. */
  async sweep(): Promise<number> {
    if (this.readOnly) return 0;
    const old = this.now() - secretaryLimits.keepMs;
    const past = new Date(this.now() - 7 * 24 * hourMs).toISOString().slice(0, 10);
    const gone = [
      await this.db.run("DELETE FROM secretary_deliveries WHERE status NOT IN ('pending', 'claimed') AND due_at <= ?", [old]),
      await this.db.run("DELETE FROM secretary_reminders WHERE status <> 'active' AND updated_at <= ?", [old]),
      await this.db.run("DELETE FROM secretary_tasks WHERE status <> 'open' AND updated_at <= ?", [old]),
      await this.db.run("DELETE FROM secretary_schedule WHERE kind IN ('day', 'sleepday') AND key < ?", [past]),
    ];
    return gone.reduce((sum, { changes }) => sum + changes, 0);
  }
}

import type { Database, Queryable, Row, StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import { inviteMs, type PrintPackage, type Sealed, type SyncCheck, type SyncDevice, type SyncStatus } from "./owner-sync.js";

/**
 * What the server keeps of the owner's voiceprint: a package it cannot open (owner-sync.ts), who holds a copy, and
 * whether it was erased. One person, one voiceprint. The generation only grows, also when it is erased.
 */
const lock = "voice:print";
const keptDevices = 30;

const device = (row: Row): SyncDevice => ({ id: String(row.id), label: String(row.label), seenAt: Number(row.seen_at) });
const packageOf = (row: Row): PrintPackage => ({ group: String(row.group_id), generation: Number(row.generation),
  format: String(row.format), iv: String(row.iv), data: String(row.data) });

export class SqlOwnerVault {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;

  constructor(source: StorageSource, private readonly now: () => number = Date.now) {
    const { db, close } = openStore(source, (raw) => raw.exec(`
      CREATE TABLE IF NOT EXISTS voice_print (
        id INTEGER PRIMARY KEY CHECK (id = 1), group_id TEXT NOT NULL, generation INTEGER NOT NULL, erased_generation INTEGER NOT NULL,
        format TEXT, iv TEXT, data TEXT, consent TEXT NOT NULL, consented_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS voice_print_invites (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL, iv TEXT NOT NULL, data TEXT NOT NULL, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS voice_print_devices (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL, label TEXT NOT NULL, generation INTEGER NOT NULL, seen_at INTEGER NOT NULL
      ) STRICT;
    `));
    this.db = db;
    this.closeDatabase = close;
  }

  close(): Promise<void> { return this.closeDatabase(); }

  private current(tx: Queryable = this.db) { return tx.get("SELECT * FROM voice_print WHERE id = 1"); }

  private async keepDevice(tx: Queryable, id: string, group: string, label: string, generation: number): Promise<void> {
    await tx.run(`INSERT INTO voice_print_devices (id, group_id, label, generation, seen_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET group_id = excluded.group_id, label = excluded.label, generation = excluded.generation,
        seen_at = excluded.seen_at`, [id, group, label, generation, this.now()]);
  }

  async status(): Promise<SyncStatus> {
    const row = await this.current();
    if (!row) return { state: "none", group: null, generation: 0, updatedAt: null, devices: [], erasing: [] };
    const active = row.data !== null;
    const rows = await this.db.all("SELECT * FROM voice_print_devices ORDER BY seen_at DESC");
    return { state: active ? "active" : "none", group: String(row.group_id), generation: Number(row.generation), updatedAt: Number(row.updated_at),
      devices: active ? rows.filter((item) => item.group_id === row.group_id).map(device) : [],
      erasing: rows.filter((item) => Number(item.generation) < Number(row.erased_generation)).map(device) };
  }

  /**
   * Keeps a package made for the next generation. False when it is not the next one, or another group is in use: the
   * device looked at an older state. A group that stopped or was erased never comes back.
   */
  save(print: PrintPackage, consent: string, by: { id: string; label: string }): Promise<boolean> {
    return this.db.transaction(lock, async (tx) => {
      const row = await this.current(tx), now = this.now();
      if (print.generation !== Number(row?.generation ?? 0) + 1) return false;
      if (row && (row.data !== null) !== (row.group_id === print.group)) return false;
      const erased = Number(row?.erased_generation ?? 0);
      await tx.run(`INSERT INTO voice_print (id, group_id, generation, erased_generation, format, iv, data, consent, consented_at, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET group_id = excluded.group_id, generation = excluded.generation, format = excluded.format,
          iv = excluded.iv, data = excluded.data, consent = excluded.consent, consented_at = excluded.consented_at, updated_at = excluded.updated_at`,
      [print.group, print.generation, erased, print.format, print.iv, print.data, consent, now, now]);
      // Those of an older group that owe nothing any more. One that did not confirm an erasure stays in sight.
      await tx.run("DELETE FROM voice_print_devices WHERE group_id <> ? AND generation >= ?", [print.group, erased]);
      await this.keepDevice(tx, by.id, print.group, by.label, print.generation);
      return true;
    });
  }

  /** One invite at a time: a new one takes the place of the last. */
  invite(id: string, group: string, sealed: Sealed): Promise<number | undefined> {
    return this.db.transaction(lock, async (tx) => {
      const row = await this.current(tx);
      if (!row || row.data === null || row.group_id !== group) return undefined;
      const expiresAt = this.now() + inviteMs;
      await tx.run("DELETE FROM voice_print_invites");
      await tx.run("INSERT INTO voice_print_invites (id, group_id, iv, data, expires_at) VALUES (?, ?, ?, ?, ?)",
        [id, group, sealed.iv, sealed.data, expiresAt]);
      return expiresAt;
    });
  }

  /** Takes the invite: it is gone, whatever comes of it. */
  join(id: string, by: { id: string; label: string }): Promise<{ key: Sealed; print: PrintPackage } | undefined> {
    return this.db.transaction(lock, async (tx) => {
      const invite = await tx.get("SELECT * FROM voice_print_invites WHERE id = ?", [id]);
      if (!invite) return undefined;
      await tx.run("DELETE FROM voice_print_invites WHERE id = ?", [id]);
      const row = await this.current(tx);
      if (Number(invite.expires_at) <= this.now() || !row || row.data === null || row.group_id !== invite.group_id) return undefined;
      const joined = await tx.get("SELECT count(*) AS total FROM voice_print_devices WHERE group_id = ? AND id <> ?", [String(row.group_id), by.id]);
      if (Number(joined?.total) >= keptDevices) return undefined;
      await this.keepDevice(tx, by.id, String(row.group_id), by.label, Number(row.generation));
      return { key: { iv: String(invite.iv), data: String(invite.data) }, print: packageOf(row) };
    });
  }

  /** What changed since `generation`, the last this device saw. */
  check(id: string, group: string, generation: number): Promise<SyncCheck> {
    return this.db.transaction(lock, async (tx) => {
      const row = await this.current(tx);
      if (!row) return { state: "stopped" };
      // Not confirmed here: the device says so (`confirm`) once its copy is gone.
      if (Number(row.erased_generation) > generation) return { state: "erased", generation: Number(row.erased_generation) };
      if (row.data === null || row.group_id !== group) {
        await tx.run("DELETE FROM voice_print_devices WHERE id = ?", [id]);
        return { state: "stopped" };
      }
      const now = Number(row.generation);
      await tx.run("UPDATE voice_print_devices SET seen_at = ?, generation = ? WHERE id = ? AND group_id = ?", [this.now(), now, id, group]);
      return { state: "active", generation: now, ...(now === generation ? {} : { print: packageOf(row) }) };
    });
  }

  /** The device's copy is gone: nothing more to know about it. */
  async confirm(id: string): Promise<void> {
    await this.db.transaction(lock, async (tx) => {
      const row = await this.current(tx);
      if (row) await tx.run("DELETE FROM voice_print_devices WHERE id = ? AND generation < ?", [id, Number(row.erased_generation)]);
    });
  }

  /**
   * Deletes the package and the invites. `erase` also tells every device to delete its copy; without it they keep it.
   * Only for the group named: a late request of an erased device does not reach the voiceprint made after it.
   */
  end(group: string, erase: boolean): Promise<boolean> {
    return this.db.transaction(lock, async (tx) => {
      const row = await this.current(tx);
      if (!row || row.group_id !== group) return false;
      const next = Number(row.generation) + 1;
      // Asked again after it was done (the answer got lost): nothing more to do.
      if (row.data === null && (!erase || Number(row.erased_generation) === Number(row.generation))) return true;
      await tx.run("UPDATE voice_print SET generation = ?, erased_generation = ?, format = NULL, iv = NULL, data = NULL, updated_at = ? WHERE id = 1",
        [next, erase ? next : Number(row.erased_generation), this.now()]);
      await tx.run("DELETE FROM voice_print_invites");
      return true;
    });
  }

  async sweep(): Promise<number> {
    return (await this.db.run("DELETE FROM voice_print_invites WHERE expires_at <= ?", [this.now()])).changes;
  }
}

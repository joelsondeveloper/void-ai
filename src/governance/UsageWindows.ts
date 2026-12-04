import { WriteTail, type Database, type StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import type { ModelUsage } from "../types/model.js";
import type { UsageWindow } from "../web/contracts.js";

const windows = [5, 7 * 24] as const;
const hour = 3_600_000;

export class UsageWindows {
  private readonly db: Database;
  private readonly writes = new WriteTail();
  private readonly closeDatabase: () => Promise<void>;

  constructor(source: StorageSource, private readonly now = Date.now) {
    const { db, close } = openStore(source, (raw) => raw.exec(`
      CREATE TABLE IF NOT EXISTS provider_usage (
        at INTEGER NOT NULL, failed INTEGER NOT NULL, input INTEGER, output INTEGER, reasoning INTEGER
      );
      CREATE INDEX IF NOT EXISTS provider_usage_at ON provider_usage(at);
    `));
    this.db = db;
    this.closeDatabase = close;
  }

  /** Called from the provider's synchronous callback: the write is queued, and reads wait for it. */
  record(usage: ModelUsage | undefined, failed: boolean): Promise<void> {
    const at = this.now();
    return this.writes.push(async () => {
      await this.db.run("INSERT INTO provider_usage (at, failed, input, output, reasoning) VALUES (?, ?, ?, ?, ?)",
        [at, Number(failed), usage?.inputTokens ?? null, usage?.outputTokens ?? null, usage?.reasoningTokens ?? null]);
      await this.db.run("DELETE FROM provider_usage WHERE at <= ?", [at - windows[1] * hour]);
    }, () => console.warn("VOID: falha ao gravar o uso de uma chamada."));
  }

  flush(): Promise<void> { return this.writes.settled(); }

  async snapshot(): Promise<UsageWindow[]> {
    await this.writes.settled();
    const at = this.now();
    const totals = `
      SELECT count(*) AS "attempts", coalesce(sum(failed), 0) AS "failed", count(*) - count(output) AS "unknownUsage",
        coalesce(sum(input), 0) AS "inputTokens", coalesce(sum(output), 0) AS "outputTokens",
        coalesce(sum(reasoning), 0) AS "reasoningTokens"
      FROM provider_usage WHERE at > ? AND at <= ?
    `;
    return Promise.all(windows.map(async (hours) => {
      const since = at - hours * hour;
      const row = await this.db.get(totals, [since, at]);
      return { hours, since: new Date(since).toISOString(), attempts: Number(row?.attempts),
        failed: Number(row?.failed), unknownUsage: Number(row?.unknownUsage),
        inputTokens: Number(row?.inputTokens), outputTokens: Number(row?.outputTokens),
        reasoningTokens: Number(row?.reasoningTokens) };
    }));
  }

  async close(): Promise<void> {
    await this.writes.settled();
    await this.closeDatabase();
  }
}

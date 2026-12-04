import type { OpenRouterDiagnostic } from "../models/providers/OpenRouterProvider.js";
import type { SearchCallEvent } from "../research/researchTools.js";
import { WriteTail, type Database, type Queryable, type Row, type StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";
import { quota, type LimitSignal, type ProviderId, type ProviderModel, type ProviderTotals } from "./provider-contracts.js";

const minute = 60_000, day = 86_400_000;
const retention = 7 * day;
const lease = 15_000;
/** The defaults. VOID_VOICE_RESPONSE_CHARS, VOID_VOICE_DAILY_CHARS and VOID_VOICE_MINUTE_REQUESTS change them (voiceCapsFrom). */
export const voiceCaps = Object.freeze({ perResponse: 2_000, daily: 6_000, minute: 6, concurrent: 1 });
export interface VoiceCaps { perResponse: number; daily: number; minute: number; concurrent: number }

const aggregate = `
  count(*) AS "attempts", count(CASE WHEN outcome = 'failed' THEN 1 END) AS "failed",
  count(CASE WHEN outcome = 'pending' THEN 1 END) AS "pending",
  sum(input) AS "inputTokens", sum(output) AS "outputTokens", count(output) AS "tokenReports",
  sum(characters) AS "characters", sum(credits) AS "credits", count(credits) AS "creditReports",
  sum(usd) AS "costUsd", count(usd) AS "costReports"
`;
const totals = (row: Row) => row as unknown as ProviderTotals;

export interface VoiceOutcome {
  failed: boolean;
  httpStatus: number | null;
  credits: number | null;
  limit: LimitSignal | null;
  retryAt: number | null;
}

export class ProviderUsage {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  private readonly writes = new WriteTail();

  constructor(source: StorageSource, private readonly now = Date.now, private readonly caps: VoiceCaps = voiceCaps) {
    const { db, close } = openStore(source, (raw) => {
      raw.exec(`
        CREATE TABLE IF NOT EXISTS provider_attempts (
          id INTEGER PRIMARY KEY, at INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
          outcome TEXT NOT NULL, http INTEGER, api_code INTEGER, input INTEGER, output INTEGER, characters INTEGER,
          credits REAL, usd REAL, limit_kind TEXT, retry_at INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS provider_attempts_provider_at ON provider_attempts(provider, at);
      `);
      raw.exec("BEGIN IMMEDIATE");
      try {
        const columns = raw.prepare("PRAGMA table_info(provider_attempts)").all();
        if (!columns.some(({ name }) => name === "limit_evidence")) {
          raw.exec("ALTER TABLE provider_attempts ADD COLUMN limit_evidence TEXT");
        }
        raw.exec("COMMIT");
      } catch (error) { raw.exec("ROLLBACK"); throw error; }
    });
    this.db = db;
    this.closeDatabase = close;
  }

  private async prune(db: Queryable, at: number): Promise<void> {
    await db.run("DELETE FROM provider_attempts WHERE at < ? AND coalesce(retry_at, 0) <= ?", [at - retention, at]);
  }

  /** Called from synchronous callbacks: the write is queued, and reads wait for it. */
  private queue(write: () => Promise<unknown>): Promise<void> {
    return this.writes.push(write, () => console.warn("VOID: falha ao gravar o uso de um provedor."));
  }

  flush(): Promise<void> { return this.writes.settled(); }

  openRouter(event: Readonly<OpenRouterDiagnostic>): Promise<void> {
    if (event.elapsedMs === undefined) return Promise.resolve();
    const at = this.now();
    const values = [at, event.returnedModel ?? event.requestedModel ?? "desconhecido", event.failure ? "failed" : "ok",
      event.httpStatus ?? null, event.apiCode ?? null, event.usage?.inputTokens ?? null, event.usage?.outputTokens ?? null,
      event.costUsd ?? null, event.failure === "rate_limited" ? "rate" : null, event.retryAt ?? null,
      event.limitEvidence ? JSON.stringify(event.limitEvidence) : null];
    return this.queue(async () => {
      await this.db.run(`
        INSERT INTO provider_attempts (at, provider, model, outcome, http, api_code, input, output, usd, limit_kind, retry_at, limit_evidence)
        VALUES (?, 'openrouter', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, values);
      await this.prune(this.db, at);
    });
  }

  /** One web search by the research agent. The model column holds the role ("research"); the query is never stored. */
  search(event: Readonly<SearchCallEvent>): Promise<void> {
    const at = this.now();
    const values = [at, event.provider, event.failed ? "failed" : "ok", event.httpStatus ?? null, event.rateLimited ? "rate" : null];
    return this.queue(async () => {
      await this.db.run(`
        INSERT INTO provider_attempts (at, provider, model, outcome, http, limit_kind)
        VALUES (?, ?, 'research', ?, ?, ?)
      `, values);
      await this.prune(this.db, at);
    });
  }

  /** Checks the caps and takes the voice slot in one locked step, so two instances cannot both speak. */
  async reserveVoice(model: string, characters: number) {
    await this.writes.settled();
    return this.db.transaction("voice", async (tx) => {
      const at = this.now();
      await tx.run("UPDATE provider_attempts SET outcome = 'unknown' WHERE provider = 'elevenlabs' AND outcome = 'pending' AND at <= ?",
        [at - lease]);
      const { daily, minute: calls, retryAt } = await this.limitsIn(tx, at);
      const busy = await tx.get("SELECT 1 FROM provider_attempts WHERE provider = 'elevenlabs' AND outcome = 'pending' LIMIT 1");
      let reservation;
      if (retryAt !== null) reservation = { state: "cooldown" } as const;
      else if (busy || calls.remaining === 0 || characters > (daily.remaining ?? 0)) {
        reservation = { state: "local_limit" } as const;
      } else {
        const row = await tx.get(`
          INSERT INTO provider_attempts (at, provider, model, outcome, characters)
          VALUES (?, 'elevenlabs', ?, 'pending', ?) RETURNING id
        `, [at, model, characters]);
        reservation = { state: "reserved", id: Number(row?.id) } as const;
      }
      await this.prune(tx, at);
      return reservation;
    });
  }

  async finishVoice(id: number, outcome: VoiceOutcome): Promise<void> {
    await this.db.run("UPDATE provider_attempts SET outcome = ?, http = ?, credits = ?, limit_kind = ?, retry_at = ? WHERE id = ?",
      [outcome.failed ? "failed" : "ok", outcome.httpStatus, outcome.credits, outcome.limit, outcome.retryAt, id]);
  }

  async voiceLimits(at = this.now()) {
    await this.writes.settled();
    return this.limitsIn(this.db, at);
  }

  private async limitsIn(db: Queryable, at: number) {
    const dayStart = Math.floor(at / day) * day, minuteStart = Math.floor(at / minute) * minute;
    const usage = await db.get(`
      SELECT coalesce(sum(characters), 0) AS characters, count(CASE WHEN at >= ? THEN 1 END) AS calls
      FROM provider_attempts WHERE provider = 'elevenlabs' AND at >= ?
    `, [minuteStart, dayStart]);
    const chars = Number(usage?.characters), calls = Number(usage?.calls);
    const latest = await db.get(`
      SELECT max(retry_at) AS "retryAt" FROM provider_attempts WHERE provider = 'elevenlabs' AND retry_at > ?
    `, [at]);
    return {
      daily: quota(chars, this.caps.daily, Math.max(0, this.caps.daily - chars), "daily", dayStart + day),
      minute: quota(calls, this.caps.minute, Math.max(0, this.caps.minute - calls), "minute", minuteStart + minute),
      perResponse: this.caps.perResponse, concurrent: this.caps.concurrent,
      retryAt: (latest?.retryAt as number | null) ?? null,
    };
  }

  since() { return this.now() - retention; }

  async report(provider: ProviderId, configured: readonly string[], since = this.since()) {
    await this.writes.settled();
    const filter = "FROM provider_attempts WHERE provider = ? AND at >= ?";
    const aggregateRow = (await this.db.get("SELECT " + aggregate + filter, [provider, since]))!;
    const models = await this.db.all("SELECT model, " + aggregate + filter + " GROUP BY model ORDER BY model", [provider, since]);
    const latest = `
      SELECT limit_kind AS "kind", at AS "at", retry_at AS "retryAt", http AS "httpStatus", api_code AS "apiCode",
        limit_evidence AS "evidenceJson"
      FROM provider_attempts WHERE provider = ? AND model = ? AND at >= ? AND limit_kind IS NOT NULL
      ORDER BY at DESC, id DESC LIMIT 1
    `;
    const missing = { attempts: 0, failed: 0, pending: 0, inputTokens: null, outputTokens: null, tokenReports: 0,
      characters: null, credits: null, creditReports: 0, costUsd: null, costReports: 0 };
    const byModel = new Map(models.map((row) => [String(row.model), totals(row)]));
    const names = [...new Set([...configured, ...byModel.keys()])];
    return { totals: totals(aggregateRow), models: await Promise.all(names.map(async (model): Promise<ProviderModel> => {
      const row = await this.db.get(latest, [provider, model, since]) as
        (NonNullable<ProviderModel["limitEvent"]> & { evidenceJson: string | null }) | undefined;
      if (!row) return { ...(byModel.get(model) ?? missing), model, limitEvent: null };
      const { evidenceJson, ...event } = row;
      if (evidenceJson) event.evidence = JSON.parse(evidenceJson);
      return { ...(byModel.get(model) ?? missing), model, limitEvent: event };
    })) };
  }

  async close(): Promise<void> {
    await this.writes.settled();
    await this.closeDatabase();
  }
}

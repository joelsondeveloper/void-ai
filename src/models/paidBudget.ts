import { WriteTail, type Database, type Queryable, type StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";

/**
 * The paid-model budget: what the OpenRouter key may still spend, split into a moving week and 5-hour sessions.
 *
 * - Week: starts with the first paid call after the previous week expired and lasts 7 days. Its budget is the key's
 *   remaining credit divided by the weeks left until the key's limit renews (GET /api/v1/key: limit, limit_remaining,
 *   limit_reset). A key without a limit uses VOID_MONTHLY_CREDIT_USD as a monthly ceiling, minus what was recorded.
 * - Session: starts with the first paid call after the previous session expired and lasts 5 hours. Its budget is
 *   what is left of the week times VOID_SESSION_SHARE.
 * - A recharge (limit or limit_remaining going up) recomputes both on the spot.
 * - Past either budget, the caller uses the free models and tells the user once per window. It never stops answering.
 *
 * Costs are the real ones (usage.cost of each paid call), kept in the host's database. Windows are read and changed
 * under one lock, so several instances see the same budget. Never a management key.
 */

export const hourMs = 3_600_000;
export const sessionMs = 5 * hourMs;
export const weekMs = 7 * 24 * hourMs;
const keyCacheMs = 5 * 60_000;

export type LimitReset = "daily" | "weekly" | "monthly" | null;

/** What GET /api/v1/key says about the key's credit. Never the key itself. */
export interface KeyCredit {
  limit: number | null;
  remaining: number | null;
  reset: LimitReset;
}

export interface PaidBudgetOptions {
  storage: StorageSource;
  /** Reads the key's credit (GET /api/v1/key with the normal key). Cached here for 5 minutes. */
  readKey: () => Promise<KeyCredit>;
  now?: () => number;
  /** Monthly ceiling when the key has no limit (VOID_MONTHLY_CREDIT_USD, default 10). */
  monthlyCreditUsd?: number;
  /** Share of the week's remaining budget a session gets (VOID_SESSION_SHARE, default 1/6). */
  sessionShare?: number;
  /** Time zone of the "renova às HH:MM" notice (tests). Defaults to the host's. */
  timeZone?: string;
}

/** narration: the spoken answer to a Void Link, routine or Spotify action (src/desktop/narration.ts), on the orchestrator's model. */
export type PaidRole = "orchestrator" | "research" | "memory" | "summary" | "dev" | "renderer" | "author" | "narration";

export interface WindowStatus {
  startedAt: number;
  endsAt: number;
  budgetUsd: number;
  spentUsd: number;
}

export interface PaidStatus {
  /** null while no paid call opened the window. */
  session: WindowStatus | null;
  week: WindowStatus | null;
  /** The key's credit this month: from /key, or from VOID_MONTHLY_CREDIT_USD minus what was recorded. */
  month: { limitUsd: number; remainingUsd: number; resetsAt: number; source: "key" | "fallback" } | null;
  /** Average cost per paid turn and per role, over the recorded calls of the current week (or the last 7 days). */
  perTurnUsd: number | null;
  perRole: Partial<Record<PaidRole, { calls: number; costUsd: number; averageUsd: number }>>;
  inputTokensPerTurn: number | null;
  cachedTokens: number;
}

export type PaidDecision =
  | { allowed: true }
  | { allowed: false; reason: "session" | "week" | "credit"; renewsAt: number; notice?: string };

interface WindowRow { kind: string; started_at: number; budget_usd: number; basis_limit: number | null; basis_remaining: number | null; notified: number }

/** Start of the next UTC month, day or week (OpenRouter renews key limits at 00:00 UTC; weeks start on Monday). */
export function nextReset(reset: LimitReset, at: number): number {
  const date = new Date(at);
  if (reset === "daily") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  if (reset === "weekly") {
    const daysToMonday = (8 - date.getUTCDay()) % 7 || 7;
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + daysToMonday);
  }
  // Monthly, and a limit that never renews: the calendar month is the planning horizon.
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export class PaidBudget {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  private readonly writes = new WriteTail();
  private readonly now: () => number;
  private readonly monthly: number;
  private readonly share: number;
  private cached: { until: number; credit: KeyCredit | null } | undefined;
  private reading: Promise<KeyCredit | null> | undefined;

  constructor(private readonly options: PaidBudgetOptions) {
    this.now = options.now ?? Date.now;
    this.monthly = finite(options.monthlyCreditUsd) && options.monthlyCreditUsd > 0 ? options.monthlyCreditUsd : 10;
    this.share = finite(options.sessionShare) && options.sessionShare > 0 && options.sessionShare <= 1 ? options.sessionShare : 1 / 6;
    const { db, close } = openStore(options.storage, (raw) => raw.exec(`
      CREATE TABLE IF NOT EXISTS paid_calls (
        at INTEGER NOT NULL, turn_id TEXT, role TEXT NOT NULL, model TEXT NOT NULL, cost_usd REAL NOT NULL,
        input_tokens INTEGER, output_tokens INTEGER, cached_tokens INTEGER
      );
      CREATE INDEX IF NOT EXISTS paid_calls_at ON paid_calls(at);
      CREATE TABLE IF NOT EXISTS paid_windows (
        kind TEXT PRIMARY KEY, started_at INTEGER NOT NULL, budget_usd REAL NOT NULL,
        basis_limit REAL, basis_remaining REAL, notified INTEGER NOT NULL DEFAULT 0
      );
    `));
    this.db = db;
    this.closeDatabase = close;
  }

  /** The key's credit, at most one read every 5 minutes. A failed read keeps the last known one (or none). */
  private async credit(): Promise<KeyCredit | null> {
    const at = this.now();
    if (this.cached && this.cached.until > at) return this.cached.credit;
    this.reading ??= this.options.readKey().then((credit) => {
      const valid = credit && (credit.limit === null || finite(credit.limit)) && (credit.remaining === null || finite(credit.remaining));
      return valid ? credit : null;
    }).catch(() => null).then((credit) => {
      const kept = credit ?? this.cached?.credit ?? null;
      this.cached = { until: this.now() + keyCacheMs, credit: kept };
      return kept;
    }).finally(() => { this.reading = undefined; });
    return this.reading;
  }

  private async spent(db: Queryable, since: number, until = this.now()): Promise<number> {
    const row = await db.get("SELECT coalesce(sum(cost_usd), 0) AS total FROM paid_calls WHERE at >= ? AND at <= ?", [since, until]);
    return Number(row?.total);
  }

  /** Remaining credit and when it renews: from the key when it has a limit, else the monthly fallback. */
  private async month(db: Queryable, credit: KeyCredit | null, at: number): Promise<NonNullable<PaidStatus["month"]>> {
    if (credit && credit.limit !== null && credit.remaining !== null) {
      return { limitUsd: credit.limit, remainingUsd: Math.max(0, credit.remaining), resetsAt: nextReset(credit.reset, at), source: "key" };
    }
    const date = new Date(at);
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    return { limitUsd: this.monthly, remainingUsd: Math.max(0, this.monthly - await this.spent(db, start, at)),
      resetsAt: nextReset("monthly", at), source: "fallback" };
  }

  private async window(db: Queryable, kind: "week" | "session"): Promise<WindowRow | undefined> {
    return await db.get("SELECT * FROM paid_windows WHERE kind = ?", [kind]) as WindowRow | undefined;
  }

  private async save(db: Queryable, kind: "week" | "session", row: Omit<WindowRow, "kind">): Promise<void> {
    await db.run(`INSERT INTO paid_windows (kind, started_at, budget_usd, basis_limit, basis_remaining, notified) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind) DO UPDATE SET started_at = excluded.started_at, budget_usd = excluded.budget_usd,
        basis_limit = excluded.basis_limit, basis_remaining = excluded.basis_remaining, notified = excluded.notified`,
      [kind, row.started_at, row.budget_usd, row.basis_limit, row.basis_remaining, row.notified]);
  }

  /** Reads the key outside the lock (it is a network call), then runs `action` with the windows locked. */
  private async locked<T>(action: (tx: Queryable, credit: KeyCredit | null) => Promise<T>): Promise<T> {
    await this.writes.settled();
    const credit = await this.credit();
    return this.db.transaction("paid", (tx) => action(tx, credit));
  }

  private weekBudget(month: NonNullable<PaidStatus["month"]>, at: number, spentInWeek: number): number {
    const weeksLeft = Math.max(1, Math.ceil((month.resetsAt - at) / weekMs));
    return spentInWeek + month.remainingUsd / weeksLeft;
  }

  /**
   * The open windows, opening them when `open` is set (a paid call is about to happen) and recomputing them after a
   * recharge. Without `open`, expired windows read as null.
   */
  private async windows(db: Queryable, credit: KeyCredit | null, open: boolean):
    Promise<{ week: WindowRow | undefined; session: WindowRow | undefined; month: NonNullable<PaidStatus["month"]> }> {
    const at = this.now();
    const month = await this.month(db, credit, at);
    let week = await this.window(db, "week");
    let session = await this.window(db, "session");
    if (week && at >= week.started_at + weekMs) week = undefined;
    if (session && at >= session.started_at + sessionMs) session = undefined;
    const basis = { basis_limit: month.source === "key" ? month.limitUsd : null, basis_remaining: month.source === "key" ? month.remainingUsd : null };
    // A recharge: the limit or the remaining credit went up since the windows were computed.
    const recharged = (row: WindowRow | undefined) => !!row && basis.basis_limit !== null && basis.basis_remaining !== null &&
      ((row.basis_limit !== null && basis.basis_limit > row.basis_limit + 1e-9) ||
       (row.basis_remaining !== null && basis.basis_remaining > row.basis_remaining + 1e-9));
    if (week && recharged(week)) {
      week = { ...week, ...basis, budget_usd: this.weekBudget(month, at, await this.spent(db, week.started_at, at)), notified: 0 };
      await this.save(db, "week", week);
      if (session) {
        const left = Math.max(0, week.budget_usd - await this.spent(db, week.started_at, at));
        session = { ...session, ...basis, budget_usd: await this.spent(db, session.started_at, at) + left * this.share, notified: 0 };
        await this.save(db, "session", session);
      }
    }
    if (open && !week) {
      week = { kind: "week", started_at: at, budget_usd: this.weekBudget(month, at, 0), ...basis, notified: 0 };
      await this.save(db, "week", week);
      session = undefined;
    }
    if (open && week && !session) {
      const left = Math.max(0, week.budget_usd - await this.spent(db, week.started_at, at));
      session = { kind: "session", started_at: at, budget_usd: left * this.share, ...basis, notified: 0 };
      await this.save(db, "session", session);
    }
    return { week, session, month };
  }

  private clock(at: number): string {
    return new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", ...(this.options.timeZone ? { timeZone: this.options.timeZone } : {}) });
  }

  private day(at: number): string {
    return new Date(at).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", ...(this.options.timeZone ? { timeZone: this.options.timeZone } : {}) });
  }

  /**
   * Whether the next call may use a paid model. Opens the windows on the first paid call after they expired. A
   * `silent` caller (a role the user is not waiting on) never takes the once-per-window notice: a capture that runs
   * after the reply has no turn left to show it in.
   */
  allow(options: { silent?: boolean } = {}): Promise<PaidDecision> {
    return this.locked(async (tx, credit): Promise<PaidDecision> => {
      const at = this.now();
      const { week, session, month } = await this.windows(tx, credit, true);
      const deny = async (reason: "session" | "week" | "credit", renewsAt: number, row: WindowRow | undefined, notice: string): Promise<PaidDecision> => {
        // Told once per window: the flag lives with the window, so a new window (or a recharge) tells again.
        const first = row && !options.silent && (await tx.run("UPDATE paid_windows SET notified = 1 WHERE kind = ? AND notified = 0", [row.kind])).changes === 1;
        return { allowed: false, reason, renewsAt, ...(first ? { notice } : {}) };
      };
      if (month.remainingUsd <= 0) {
        return deny("credit", month.resetsAt, week, `Crédito pago do mês esgotado; renova em ${this.day(month.resetsAt)}. Usando modelos gratuitos.`);
      }
      if (week && await this.spent(tx, week.started_at, at) >= week.budget_usd) {
        const renewsAt = week.started_at + weekMs;
        return deny("week", renewsAt, week, `Cota paga da semana esgotada; renova em ${this.day(renewsAt)} às ${this.clock(renewsAt)}. Usando modelos gratuitos.`);
      }
      if (session && await this.spent(tx, session.started_at, at) >= session.budget_usd) {
        const renewsAt = session.started_at + sessionMs;
        return deny("session", renewsAt, session, `Cota paga da sessão esgotada; renova às ${this.clock(renewsAt)}. Usando modelos gratuitos.`);
      }
      return { allowed: true };
    });
  }

  /**
   * Records the real cost of one paid call (usage.cost). Failed calls that were billed count too. Called from the
   * provider's synchronous callback: the write is queued, and `allow` and `status` wait for it.
   */
  record(call: { role: PaidRole; model: string; costUsd: number; turnId?: string; inputTokens?: number; outputTokens?: number; cachedTokens?: number }): Promise<void> {
    if (!finite(call.costUsd) || call.costUsd < 0) return Promise.resolve();
    const at = this.now();
    return this.writes.push(() => this.db.run(
      "INSERT INTO paid_calls (at, turn_id, role, model, cost_usd, input_tokens, output_tokens, cached_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [at, call.turnId ?? null, call.role, call.model, call.costUsd, call.inputTokens ?? null, call.outputTokens ?? null, call.cachedTokens ?? null],
    ), () => console.warn("VOID: falha ao gravar o custo de uma chamada paga."));
  }

  flush(): Promise<void> { return this.writes.settled(); }

  /** For the Usage panel. Reads /key through the same 5-minute cache; opens nothing. */
  status(): Promise<PaidStatus> {
    return this.locked(async (tx, credit): Promise<PaidStatus> => {
      const at = this.now();
      const { week, session, month } = await this.windows(tx, credit, false);
      const view = async (row: WindowRow | undefined, length: number): Promise<WindowStatus | null> => row
        ? { startedAt: row.started_at, endsAt: row.started_at + length, budgetUsd: row.budget_usd, spentUsd: await this.spent(tx, row.started_at, at) } : null;
      const since = week?.started_at ?? at - weekMs;
      const turns = await tx.get(`SELECT count(*) AS turns, sum(cost) AS cost, avg(input) AS input FROM (
          SELECT coalesce(turn_id, CAST(rowid AS TEXT)) AS turn, sum(cost_usd) AS cost, sum(input_tokens) AS input
          FROM paid_calls WHERE at >= ? GROUP BY coalesce(turn_id, CAST(rowid AS TEXT))) AS per_turn`, [since]) as
        { turns: number; cost: number | null; input: number | null };
      const roles = await tx.all("SELECT role, count(*) AS calls, sum(cost_usd) AS cost FROM paid_calls WHERE at >= ? GROUP BY role ORDER BY role",
        [since]) as unknown as { role: PaidRole; calls: number; cost: number }[];
      const cached = await tx.get("SELECT coalesce(sum(cached_tokens), 0) AS cached FROM paid_calls WHERE at >= ?", [since]);
      return {
        session: await view(session, sessionMs), week: await view(week, weekMs), month,
        perTurnUsd: turns.turns ? (turns.cost ?? 0) / turns.turns : null,
        perRole: Object.fromEntries(roles.map(({ role, calls, cost }) => [role, { calls, costUsd: cost, averageUsd: cost / calls }])),
        inputTokensPerTurn: turns.input === null ? null : Math.round(turns.input),
        cachedTokens: Number(cached?.cached),
      };
    });
  }

  async close(): Promise<void> {
    await this.writes.settled();
    await this.closeDatabase();
  }
}

/** Parses GET /api/v1/key (data.limit, data.limit_remaining, data.limit_reset). */
export function parseKeyCredit(body: unknown): KeyCredit {
  const data = body && typeof body === "object" ? (body as { data?: unknown }).data : undefined;
  const value = data && typeof data === "object" ? data as Record<string, unknown> : {};
  const reset = value.limit_reset;
  return {
    limit: finite(value.limit) && value.limit >= 0 ? value.limit : null,
    remaining: finite(value.limit_remaining) ? Math.max(0, value.limit_remaining) : null,
    reset: reset === "daily" || reset === "weekly" || reset === "monthly" ? reset : null,
  };
}

/** Reads the key's credit with the normal key. The key goes only in the Authorization header; never printed. */
export function keyCreditReader(key: string, send: typeof fetch = fetch): () => Promise<KeyCredit> {
  return async () => {
    const response = await send("https://openrouter.ai/api/v1/key", { method: "GET", redirect: "error",
      headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new Error("OpenRouter /key HTTP " + response.status); }
    return parseKeyCredit(await response.json());
  };
}

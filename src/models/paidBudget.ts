import { WriteTail, type Database, type Queryable, type StorageSource } from "../storage/database.js";
import { openStore } from "../storage/sqlite.js";

/**
 * The paid-model quotas, like a subscription plan: a spending cap per 5-hour window and one per week.
 *
 * - Window: starts with the first paid call after the previous window expired and lasts 5 hours.
 * - Week: starts on Monday at 00:00 in Recife, whenever the first call comes.
 * - Both caps are settings (the panel saves them; VOID_PAID_SESSION_USD and VOID_PAID_WEEK_USD are the defaults).
 * - Past either cap, every role uses the free models until the window and the week that ran out have renewed; the next
 *   call after that is paid again by itself. VOID never stops answering.
 * - OpenRouter balance: what the key and the account may still spend. Under lowBalanceUsd both caps are halved until
 *   the recharge; at zero nothing is paid.
 * - The user is told once per window at 80%, at the switch to the free models, and once when the balance gets low.
 *
 * Costs are the real ones (usage.cost of each paid call), kept in the host's database and only known when a call
 * ends: the call that crosses a cap may pass it by its own cost, and the next one is already free. Windows are read
 * and changed under one lock, so several instances see the same quota. Never a management key.
 */

export const hourMs = 3_600_000;
export const sessionMs = 5 * hourMs;
export const weekMs = 7 * 24 * hourMs;
export const lowBalanceUsd = 2;
export const warnShare = 0.8;
export const defaultCaps = Object.freeze({ sessionUsd: 0.6, weekUsd: 2.25 });
/** The most the panel may set for either cap: a typo never opens the whole account. */
export const maxCapUsd = 50;
const keyCacheMs = 5 * 60_000;
const timeZone = "America/Recife";
/** Recife is UTC-3 all year (no daylight saving time). */
const recifeOffsetMs = 3 * hourMs;
// 1970-01-05 was a Monday.
const firstMondayMs = 4 * 24 * hourMs + recifeOffsetMs;

/** Monday 00:00 in Recife of the week `at` is in. */
export function weekStart(at: number): number {
  return Math.floor((at - firstMondayMs) / weekMs) * weekMs + firstMondayMs;
}

export type LimitReset = "daily" | "weekly" | "monthly" | null;

/** What GET /api/v1/key says about the key's credit, and the account's balance. Never the key itself. */
export interface KeyCredit {
  limit: number | null;
  remaining: number | null;
  reset: LimitReset;
  /** What is left of the account's purchased credits (GET /api/v1/credits), when it answers. */
  account?: number | null;
}

export interface PaidSettings {
  /** false: every role uses the free models. */
  enabled: boolean;
  sessionUsd: number;
  weekUsd: number;
  /** true: the free conversation uses the stronger model (PaidModelConfig.strong), inside the same caps. */
  strong: boolean;
}

export interface PaidBudgetOptions {
  storage: StorageSource;
  /** Reads the key's credit (GET /api/v1/key with the normal key). Cached here for 5 minutes. */
  readKey: () => Promise<KeyCredit>;
  now?: () => number;
  /** Monthly ceiling when the key has no limit (VOID_MONTHLY_CREDIT_USD, default 10). */
  monthlyCreditUsd?: number;
  /** The caps while the panel has saved none. */
  sessionUsd?: number;
  weekUsd?: number;
}

/**
 * conversation: a turn of free conversation. orchestrator: a turn that asks for something (an action, a quick fact).
 * narration: the spoken answer to a Void Link, routine or Spotify action (src/desktop/narration.ts).
 */
export type PaidRole = "conversation" | "orchestrator" | "research" | "memory" | "summary" | "dev" | "renderer" | "author" | "narration";

export interface WindowStatus {
  startedAt: number;
  endsAt: number;
  /** The cap in force: halved while the balance is low. */
  budgetUsd: number;
  spentUsd: number;
}

export type EconomyReason = "session" | "week" | "credit" | "off";
interface CostGroup { calls: number; costUsd: number; averageUsd: number }

export interface PaidStatus {
  settings: PaidSettings;
  /** null while no paid call opened the window. */
  session: WindowStatus | null;
  week: WindowStatus;
  /** Set while every role uses the free models: why, and when the paid ones come back (null: not by themselves). */
  economy: { reason: EconomyReason; until: number | null } | null;
  /** What OpenRouter still lets this key spend (the smaller of the key's and the account's), or null when unknown. */
  balance: { usd: number | null; low: boolean };
  /** The key's credit this month: from /key, or from VOID_MONTHLY_CREDIT_USD minus what was recorded. */
  month: { limitUsd: number; remainingUsd: number; resetsAt: number; source: "key" | "fallback" };
  /** Over the paid calls of the current week. */
  perTurnUsd: number | null;
  perRole: Partial<Record<PaidRole, CostGroup>>;
  perModel: Record<string, CostGroup>;
  inputTokensPerTurn: number | null;
  cachedTokens: number;
}

export type PaidDecision =
  | { allowed: true; strong: boolean }
  | { allowed: false; reason: EconomyReason; renewsAt: number | null };

/** What was already told about a window. */
const told = { nothing: 0, near: 1, economy: 2 } as const;
/** What was already told about the balance. */
const toldBalance = { nothing: 0, low: 1, out: 2 } as const;
type Kind = "session" | "week" | "balance";
interface WindowRow { started_at: number; notified: number }
interface WindowView { startedAt: number; endsAt: number; capUsd: number; spentUsd: number; notified: number }
interface State { settings: PaidSettings; month: PaidStatus["month"]; balance: PaidStatus["balance"]; session: WindowView | null; week: WindowView;
  economy: PaidStatus["economy"] }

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
const cap = (value: unknown): value is number => finite(value) && value > 0 && value <= maxCapUsd;

/** The settings of a request body, or undefined when any of them is missing or out of range. */
export function parsePaidSettings(value: unknown): PaidSettings | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { enabled, sessionUsd, weekUsd, strong, ...others } = value as Record<string, unknown>;
  if (typeof enabled !== "boolean" || typeof strong !== "boolean" || !cap(sessionUsd) || !cap(weekUsd) || Object.keys(others).length) return undefined;
  return { enabled, sessionUsd, weekUsd, strong };
}

const usd = (value: number) => "US$ " + value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "14:30" today, "segunda-feira, 28/12, às 00:00" on another day. In Recife, like the week. */
function moment(at: number, now: number): string {
  const format = (value: number, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-BR", { timeZone, ...options }).format(value);
  const time = format(at, { hour: "2-digit", minute: "2-digit" });
  const day = (value: number) => format(value, { day: "2-digit", month: "2-digit" });
  return day(at) === day(now) ? time : `${format(at, { weekday: "long" })}, ${day(at)}, às ${time}`;
}

export class PaidBudget {
  private readonly db: Database;
  private readonly closeDatabase: () => Promise<void>;
  private readonly writes = new WriteTail();
  private readonly now: () => number;
  private readonly monthly: number;
  private readonly defaults: PaidSettings;
  private cached: { until: number; credit: KeyCredit | null } | undefined;
  private reading: Promise<KeyCredit | null> | undefined;

  constructor(private readonly options: PaidBudgetOptions) {
    this.now = options.now ?? Date.now;
    this.monthly = finite(options.monthlyCreditUsd) && options.monthlyCreditUsd > 0 ? options.monthlyCreditUsd : 10;
    this.defaults = { enabled: true, sessionUsd: cap(options.sessionUsd) ? options.sessionUsd : defaultCaps.sessionUsd,
      weekUsd: cap(options.weekUsd) ? options.weekUsd : defaultCaps.weekUsd, strong: false };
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
      CREATE TABLE IF NOT EXISTS paid_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, session_usd REAL NOT NULL, week_usd REAL NOT NULL,
        updated_at INTEGER NOT NULL, strong INTEGER NOT NULL DEFAULT 0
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
      // The key answered and the account's balance did not: the last known balance stays.
      return valid ? { ...credit, account: finite(credit.account) ? credit.account : this.cached?.credit?.account ?? null } : null;
    }).catch(() => null).then((credit) => {
      const kept = credit ?? this.cached?.credit ?? null;
      this.cached = { until: this.now() + keyCacheMs, credit: kept };
      return kept;
    }).finally(() => { this.reading = undefined; });
    return this.reading;
  }

  private async spent(db: Queryable, since: number, until: number): Promise<number> {
    const row = await db.get("SELECT coalesce(sum(cost_usd), 0) AS total FROM paid_calls WHERE at >= ? AND at <= ?", [since, until]);
    return Number(row?.total);
  }

  /** Remaining credit and when it renews: from the key when it has a limit, else the monthly fallback. */
  private async month(db: Queryable, credit: KeyCredit | null, at: number): Promise<PaidStatus["month"]> {
    if (credit && credit.limit !== null && credit.remaining !== null) {
      return { limitUsd: credit.limit, remainingUsd: Math.max(0, credit.remaining), resetsAt: nextReset(credit.reset, at), source: "key" };
    }
    const date = new Date(at);
    const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    return { limitUsd: this.monthly, remainingUsd: Math.max(0, this.monthly - await this.spent(db, start, at)),
      resetsAt: nextReset("monthly", at), source: "fallback" };
  }

  private async row(db: Queryable, kind: Kind): Promise<WindowRow | undefined> {
    return await db.get("SELECT started_at, notified FROM paid_windows WHERE kind = ?", [kind]) as WindowRow | undefined;
  }

  private async save(db: Queryable, kind: Kind, startedAt: number, notified: number, capUsd = 0): Promise<void> {
    await db.run(`INSERT INTO paid_windows (kind, started_at, budget_usd, notified) VALUES (?, ?, ?, ?)
      ON CONFLICT(kind) DO UPDATE SET started_at = excluded.started_at, budget_usd = excluded.budget_usd, notified = excluded.notified`,
      [kind, startedAt, capUsd, notified]);
  }

  private async settings(db: Queryable): Promise<PaidSettings> {
    const row = await db.get("SELECT enabled, session_usd, week_usd, strong FROM paid_settings WHERE id = 1") as
      { enabled: number; session_usd: number; week_usd: number; strong: number } | undefined;
    return row ? { enabled: Number(row.enabled) === 1, sessionUsd: row.session_usd, weekUsd: row.week_usd, strong: Number(row.strong) === 1 } : { ...this.defaults };
  }

  /** Reads the key outside the lock (it is a network call), then runs `action` with the windows locked. */
  private async locked<T>(action: (tx: Queryable, state: State, at: number) => Promise<T>): Promise<T> {
    await this.writes.settled();
    const credit = await this.credit();
    return this.db.transaction("paid", async (tx) => {
      const at = this.now();
      return action(tx, await this.state(tx, credit, at), at);
    });
  }

  private async state(db: Queryable, credit: KeyCredit | null, at: number): Promise<State> {
    const settings = await this.settings(db);
    const month = await this.month(db, credit, at);
    const known = [month.source === "key" ? month.remainingUsd : null, credit?.account ?? null].filter(finite);
    const usdLeft = known.length ? Math.max(0, Math.min(...known)) : null;
    const balance = { usd: usdLeft, low: usdLeft !== null && usdLeft < lowBalanceUsd };
    const factor = balance.low ? 0.5 : 1;
    const [sessionRow, weekRow] = [await this.row(db, "session"), await this.row(db, "week")];
    const monday = weekStart(at);
    const week: WindowView = { startedAt: monday, endsAt: monday + weekMs, capUsd: settings.weekUsd * factor,
      spentUsd: await this.spent(db, monday, at), notified: weekRow?.started_at === monday ? weekRow.notified : told.nothing };
    const session: WindowView | null = sessionRow && at < sessionRow.started_at + sessionMs
      ? { startedAt: sessionRow.started_at, endsAt: sessionRow.started_at + sessionMs, capUsd: settings.sessionUsd * factor,
        spentUsd: await this.spent(db, sessionRow.started_at, at), notified: sessionRow.notified } : null;
    return { settings, month, balance, session, week, economy: this.economy({ settings, month, balance, session, week }) };
  }

  /** Why nothing is paid now, and until when: the later of the window and the week when both ran out. */
  private economy({ settings, month, balance, session, week }: Omit<State, "economy">): State["economy"] {
    if (!settings.enabled) return { reason: "off", until: null };
    // The key's own limit renews by itself; an empty account only comes back with a recharge.
    if (month.remainingUsd <= 0) return { reason: "credit", until: month.resetsAt };
    if (balance.usd !== null && balance.usd <= 0) return { reason: "credit", until: null };
    const out = (window: WindowView | null): window is WindowView => !!window && window.spentUsd >= window.capUsd;
    if (out(week)) return { reason: "week", until: Math.max(week.endsAt, out(session) ? session.endsAt : 0) };
    return out(session) ? { reason: "session", until: session.endsAt } : null;
  }

  /** Whether the next call may use a paid model. The first allowed call after a window expired opens the next one. */
  allow(): Promise<PaidDecision> {
    return this.locked(async (tx, { settings, session, economy }, at): Promise<PaidDecision> => {
      if (economy) return { allowed: false, reason: economy.reason, renewsAt: economy.until };
      if (!session) await this.save(tx, "session", at, told.nothing, settings.sessionUsd);
      return { allowed: true, strong: settings.strong };
    });
  }

  /**
   * What the user has not been told yet, for the end of a turn they will see: 80% of a window, the switch to the free
   * models, a low balance. Each is told once per window; only one instance gets it.
   */
  notice(): Promise<string | undefined> {
    return this.locked(async (tx, { settings, session, week, balance, economy }, at) => {
      if (!settings.enabled) return undefined;
      const parts: string[] = [];
      const balanceLevel = economy?.reason === "credit" ? toldBalance.out : balance.low ? toldBalance.low : toldBalance.nothing;
      const balanceTold = (await this.row(tx, "balance"))?.notified ?? toldBalance.nothing;
      // Going back down (a recharge) is saved too, so the next low balance is told again.
      if (balanceLevel !== balanceTold) await this.save(tx, "balance", at, balanceLevel);
      const windows = ([["session", session], ["week", week]] as const).flatMap(([kind, window]) => window ? [{ kind, ...window }] : []);
      const level = (window: WindowView) => window.spentUsd >= window.capUsd ? told.economy
        : window.spentUsd >= window.capUsd * warnShare ? told.near : told.nothing;
      const fresh = windows.filter((window) => level(window) > window.notified);
      for (const window of fresh) await this.save(tx, window.kind, window.startedAt, level(window), window.capUsd);
      if (economy && economy.reason !== "credit" && fresh.some((window) => level(window) === told.economy)) {
        const quota = economy.reason === "week" ? "a cota paga da semana acabou" : "a cota paga das 5 horas acabou";
        parts.push(`Modo econômico até ${moment(economy.until ?? at, at)}: ${quota}, sigo nos modelos grátis.`);
      } else if (!economy) {
        for (const window of fresh) {
          const percent = Math.floor(window.spentUsd / window.capUsd * 100);
          parts.push(`Já foram ${percent}% da cota paga ${window.kind === "week" ? "da semana" : "das 5 horas"}; ela renova ${
            window.kind === "week" ? "" : "às "}${moment(window.endsAt, at)}.`);
        }
      }
      if (balanceLevel > balanceTold) {
        parts.push(economy?.reason === "credit"
          ? `Modo econômico até ${economy.until === null ? "a recarga" : moment(economy.until, at)}: o crédito do OpenRouter acabou, sigo nos modelos grátis.`
          : `Saldo do OpenRouter em ${usd(balance.usd ?? 0)}: reduzi os tetos pela metade até a recarga.`);
      }
      return parts.length ? parts.join(" ") : undefined;
    });
  }

  /** Saves the caps and the switch. The user just saw the bars, so what they were told starts over with the new caps. */
  configure(settings: PaidSettings): Promise<PaidSettings> {
    const valid = parsePaidSettings(settings);
    if (!valid) return Promise.reject(new Error("Invalid paid settings."));
    return this.db.transaction("paid", async (tx) => {
      await tx.run(`INSERT INTO paid_settings (id, enabled, session_usd, week_usd, updated_at, strong) VALUES (1, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, session_usd = excluded.session_usd, week_usd = excluded.week_usd,
          updated_at = excluded.updated_at, strong = excluded.strong`,
        [valid.enabled ? 1 : 0, valid.sessionUsd, valid.weekUsd, this.now(), valid.strong ? 1 : 0]);
      await tx.run("UPDATE paid_windows SET notified = 0 WHERE kind IN ('session', 'week')");
      return valid;
    });
  }

  /**
   * Records the real cost of one paid call (usage.cost). Failed calls that were billed count too. Called from the
   * provider's synchronous callback: the write is queued, and `allow`, `notice` and `status` wait for it.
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

  /** For the Usage panel. Reads /key through the same 5-minute cache; opens nothing and tells nothing. */
  status(): Promise<PaidStatus> {
    return this.locked(async (tx, { settings, session, week, month, balance, economy }): Promise<PaidStatus> => {
      const view = ({ startedAt, endsAt, capUsd, spentUsd }: WindowView): WindowStatus => ({ startedAt, endsAt, budgetUsd: capUsd, spentUsd });
      const since = week.startedAt;
      const turns = await tx.get(`SELECT count(*) AS turns, sum(cost) AS cost, avg(input) AS input FROM (
          SELECT coalesce(turn_id, CAST(rowid AS TEXT)) AS turn, sum(cost_usd) AS cost, sum(input_tokens) AS input
          FROM paid_calls WHERE at >= ? GROUP BY coalesce(turn_id, CAST(rowid AS TEXT))) AS per_turn`, [since]) as
        { turns: number; cost: number | null; input: number | null };
      const groups = async (column: "role" | "model") => Object.fromEntries((await tx.all(
        `SELECT ${column} AS name, count(*) AS calls, sum(cost_usd) AS cost FROM paid_calls WHERE at >= ? GROUP BY ${column} ORDER BY sum(cost_usd) DESC, ${column}`,
        [since]) as unknown as { name: string; calls: number; cost: number }[])
        .map(({ name, calls, cost }) => [name, { calls: Number(calls), costUsd: cost, averageUsd: cost / Number(calls) }]));
      const cached = await tx.get("SELECT coalesce(sum(cached_tokens), 0) AS cached FROM paid_calls WHERE at >= ?", [since]);
      return {
        settings, session: session && view(session), week: view(week), economy, balance, month,
        perTurnUsd: turns.turns ? (turns.cost ?? 0) / turns.turns : null,
        perRole: await groups("role"), perModel: await groups("model"),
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

/** Parses GET /api/v1/credits (data.total_credits, data.total_usage): what is left of the purchased credits. */
export function parseAccountBalance(body: unknown): number | null {
  const data = body && typeof body === "object" ? (body as { data?: unknown }).data : undefined;
  const value = data && typeof data === "object" ? data as Record<string, unknown> : {};
  return finite(value.total_credits) && finite(value.total_usage) ? Math.max(0, value.total_credits - value.total_usage) : null;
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

/**
 * Reads the key's credit and the account's balance with the normal key: the key's own limit may be above what the
 * account still has. The key goes only in the Authorization header; never printed.
 */
export function keyCreditReader(key: string, send: typeof fetch = fetch): () => Promise<KeyCredit> {
  const read = async (path: string) => {
    const response = await send("https://openrouter.ai/api/v1/" + path, { method: "GET", redirect: "error",
      headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) { void response.body?.cancel().catch(() => {}); throw new Error(`OpenRouter /${path} HTTP ${response.status}`); }
    return await response.json() as unknown;
  };
  return async () => {
    const [credit, account] = await Promise.all([read("key"), read("credits").then(parseAccountBalance).catch(() => null)]);
    return { ...parseKeyCredit(credit), account };
  };
}

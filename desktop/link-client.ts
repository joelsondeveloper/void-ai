import { validateAction } from "../src/desktop/catalog.js";
import type { Executor } from "./executor.js";

/**
 * The Void Link's loop, apart from the terminal so that tests drive it with fakes.
 *
 * push: an SSE connection to Ably on the device's own channel, with a short-lived subscribe-only token the VOID signs.
 * Each event is only a wake signal; the actions themselves come from POST /api/desktop/link/next with the device token.
 * poll: when push is unavailable (no key on the server, token refused, connection lost), the Link asks the VOID itself
 * every 3 s, backing off to 30 s while the PC is idle and not at all while Windows is locked, and tries push again
 * every 2 minutes. The current mode goes with every request, so the VOID knows it too.
 */
export const ablyStream = "https://main.realtime.ably.net/event-stream";

export interface LinkTimings {
  pollMs: number; idlePollMs: number; idleAfterMs: number; lockedCheckMs: number;
  pushRetryMs: number; reconnectMs: number; renewBeforeMs: number;
}
export const linkTimings: LinkTimings = {
  pollMs: 3_000, idlePollMs: 30_000, idleAfterMs: 5 * 60_000, lockedCheckMs: 30_000,
  pushRetryMs: 2 * 60_000, reconnectMs: 15 * 60_000, renewBeforeMs: 30 * 60_000,
};

export interface SessionState { locked: boolean; idleMs: number }

export interface LinkDeps {
  fetch: typeof fetch;
  executor: Executor;
  log: (line: string) => void;
  /** Windows session: locked, and how long since the last input. Absent: always unlocked and active. */
  session?: () => Promise<SessionState>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  timings?: Partial<LinkTimings>;
  /** For the PC app's icon and status window: the mode changed, VOID answered or not, an action ended. */
  onMode?: (mode: Mode) => void;
  onReach?: (reached: boolean) => void;
  onAction?: (ok: boolean, text: string) => void;
  /** The secretary: its signal arrived, or VOID said the revision of its list. */
  onNotices?: (revision?: unknown) => void;
  /** This PC gives notices: a paused Link goes on asking whether the list changed. */
  givesNotices?: () => boolean;
}

export type Mode = "push" | "poll";

class LinkError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const defaultSleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) return resolve();
  const timer = setTimeout(done, ms);
  signal.addEventListener("abort", done, { once: true });
  function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
});

function signalName(data: string): unknown {
  try { return (JSON.parse(data) as { name?: unknown } | null)?.name; } catch { return undefined; }
}

export class LinkClient {
  /** null until the first connection: the first mode is always printed. */
  mode: Mode | null = null;
  paused = false;
  private readonly timings: LinkTimings;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private draining: Promise<void> | undefined;
  /** The VOID answered 401 to a fetch made while listening: the device was revoked. */
  private revoked = false;
  private again = false;
  private finishing = false;

  constructor(private readonly server: string, private readonly token: string, private readonly deps: LinkDeps) {
    this.timings = { ...linkTimings, ...deps.timings };
    this.sleep = deps.sleep ?? defaultSleep;
    this.now = deps.now ?? Date.now;
  }

  private setMode(mode: Mode, why?: string) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.deps.onMode?.(mode);
    this.deps.log(mode === "push" ? "Modo: push (Ably)." : `Modo: consulta${why ? ` (${why})` : ""}.`);
  }

  async call(operation: string, extra: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<Record<string, unknown>> {
    const response = await this.deps.fetch(new URL(`/api/desktop/link/${operation}`, this.server), {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...(this.mode ? { mode: this.mode } : {}), paused: this.paused, ...extra }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((error) => { if (operation !== "secretary") this.deps.onReach?.(false); throw error; });
    // 503 to "token" is VOID saying it has no push, not VOID being away: a paused Link asks nothing else that would correct it.
    // The same for the notices, which are apart from the Link: failing, they say nothing about it.
    const reached = response.status < 500 || (operation === "token" && response.status === 503);
    if (reached || operation !== "secretary") this.deps.onReach?.(reached);
    const data = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (!response.ok) {
      const error = data.error as { message?: string } | undefined;
      throw new LinkError(response.status, error?.message ?? `HTTP ${response.status}`);
    }
    return data;
  }

  /** Takes and runs every action waiting for this PC. Calls made while draining run one more round after it. */
  drain(): Promise<void> {
    if (this.draining) { this.again = true; return this.draining; }
    this.draining = (async () => {
      try {
        do {
          this.again = false;
          for (let round = 0; round < 10 && !this.paused && !this.finishing; round++) {
            const { action, secretary } = await this.call("next") as { action: { id: string; name: string; params: unknown; expiresInMs: number } | null; secretary?: number };
            if (secretary !== undefined) this.deps.onNotices?.(secretary);
            if (!action) break;
            await this.execute(action);
          }
        } while (this.again && !this.paused && !this.finishing);
      } finally { this.draining = undefined; }
    })();
    return this.draining;
  }

  /** Paused: VOID gives no action to who says so, only the revision of the notices. */
  private async lookAtNotices() {
    if (!this.deps.givesNotices?.()) return;
    const { secretary } = await this.call("next", { paused: true });
    if (secretary !== undefined) this.deps.onNotices?.(secretary);
  }

  /** Takes nothing more from the queue, and ends when the action that is running has answered VOID. */
  async finish(): Promise<void> {
    this.finishing = true;
    await this.draining?.catch(() => {});
  }

  private async execute(action: { id: string; name: string; params: unknown; expiresInMs: number }) {
    const checked = validateAction(action.name, action.params);
    let result: { ok: boolean; detail: string };
    if (!checked.ok) result = { ok: false, detail: "recusado pelo Link: " + checked.reason };
    else if (!(action.expiresInMs > 0)) result = { ok: false, detail: "pedido vencido" };
    else if (this.paused) result = { ok: false, detail: "Link pausado" };
    else result = await this.deps.executor.run(checked.spec.name, checked.params);
    const text = `${action.name}: ${checked.ok && checked.spec.privateResult && result.ok ? "(conteúdo omitido)" : result.detail}`;
    this.deps.log(`${result.ok ? "✓" : "✗"} ${text}`);
    this.deps.onAction?.(result.ok, text);
    await this.call("result", { actionId: action.id, ok: result.ok, detail: result.detail });
  }

  /** Push until it fails. Returns (instead of throwing) the reason to fall back to polling. */
  async runPush(signal: AbortSignal): Promise<string> {
    let minted: { token: string; expiresAt: number; channel: string };
    try { minted = await this.call("token") as typeof minted; }
    catch (error) {
      if (error instanceof LinkError && error.status === 401) throw error;
      return error instanceof LinkError && error.status === 503 ? "push sem configuração no servidor" : "token do push indisponível";
    }
    while (!signal.aborted) {
      if (minted.expiresAt - this.now() < this.timings.renewBeforeMs) {
        try { minted = await this.call("token") as typeof minted; }
        catch (error) { if (error instanceof LinkError && error.status === 401) throw error; return "falha ao renovar o token"; }
      }
      const reason = await this.listen(minted, signal);
      if (this.revoked) throw new LinkError(401, "Dispositivo revogado.");
      if (reason) return reason;
    }
    return "encerrado";
  }

  /** One SSE connection, closed after reconnectMs. Undefined: closed on schedule. A string: it failed. */
  private async listen(minted: { token: string; channel: string }, outer: AbortSignal): Promise<string | undefined> {
    const url = `${ablyStream}?channels=${encodeURIComponent(minted.channel)}&v=1.2&accessToken=${encodeURIComponent(minted.token)}`;
    const scheduled = AbortSignal.timeout(this.timings.reconnectMs);
    const local = new AbortController();
    const signal = AbortSignal.any([outer, scheduled, local.signal]);
    const fetchQueue = (failure: string) => void (this.paused ? this.lookAtNotices() : this.drain()).catch((error) => {
      if (error instanceof LinkError && error.status === 401) { this.revoked = true; local.abort(); }
      else this.deps.log(failure);
    });
    let response: Response;
    try { response = await this.deps.fetch(url, { headers: { Accept: "text/event-stream" }, signal }); }
    catch { return scheduled.aborted || outer.aborted ? undefined : "sem conexão com o Ably"; }
    if (!response.ok || !response.body) return `Ably respondeu ${response.status}`;
    // Connected (again): fetch the queue once, so a wake sent while the connection was being reopened is not lost.
    this.setMode("push");
    fetchQueue("Falha ao buscar a fila ao conectar; tento de novo no próximo sinal.");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "", event = "message";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return scheduled.aborted || outer.aborted ? undefined : "conexão com o Ably encerrada";
        buffer += value;
        let index: number;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, "");
          buffer = buffer.slice(index + 1);
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) {
            if (event === "error") return "Ably recusou a conexão";
            // The channel only ever carries wake signals, with no content: the name says which list to fetch.
            if (this.deps.onNotices && signalName(line.slice(5)) === "secretary") this.deps.onNotices();
            else fetchQueue("Falha ao buscar ações; tento de novo no próximo sinal.");
          } else if (line === "") event = "message";
        }
      }
    } catch {
      return scheduled.aborted || outer.aborted ? undefined : "conexão com o Ably caiu";
    } finally {
      void reader.cancel().catch(() => {});
    }
  }

  /** Polls until pushRetryMs passed. Nothing while Windows is locked; slower while the PC is idle. */
  async runPoll(signal: AbortSignal, reason: string): Promise<void> {
    this.setMode("poll", reason);
    const until = this.now() + this.timings.pushRetryMs;
    let state: SessionState = { locked: false, idleMs: 0 };
    let checkedAt = -Infinity;
    while (!signal.aborted && this.now() < until) {
      if (this.deps.session && this.now() - checkedAt >= this.timings.lockedCheckMs) {
        state = await this.deps.session().catch(() => ({ locked: false, idleMs: 0 }));
        checkedAt = this.now();
      }
      if (state.locked) { await this.sleep(this.timings.lockedCheckMs, signal); continue; }
      try { await (this.paused ? this.lookAtNotices() : this.drain()); }
      catch (error) { if (error instanceof LinkError && error.status === 401) throw error; }
      await this.sleep(state.idleMs >= this.timings.idleAfterMs ? this.timings.idlePollMs : this.timings.pollMs, signal);
    }
  }

  /** Push, falling back to polling and back again, until the signal aborts. A revoked device ends it. */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const reason = await this.runPush(signal);
      if (signal.aborted) break;
      await this.runPoll(signal, reason);
    }
  }
}

export { LinkError };

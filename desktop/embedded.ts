import { createHash } from "node:crypto";
import { capabilities } from "../src/desktop/catalog.js";
import type { Executor } from "./executor.js";
import { pairDevice, serverUrl } from "./host.js";
import { type Desk, PcNotices, type ToastAnswer } from "./notices.js";
import { LinkClient, type LinkDeps, LinkError, type LinkTimings, type Mode } from "./link-client.js";

/**
 * The Void Link inside the PC app (desktop-app/src-tauri/src/link.rs). The app starts it without a window and the two
 * talk through stdin and stdout, one JSON object per line. No port is opened, and the token only travels here: never in
 * an argument, an environment variable or a log.
 */
export type FromApp =
  /** elevated: the app runs as administrator, and so would the Link. Unsaid counts as yes. */
  /** `run`: this opening of the app, the same when only the Link starts again. */
  | { type: "start"; server: string; elevated: boolean; token?: string; paused?: boolean; run?: string }
  | { type: "pair"; code: string; name: string }
  | { type: "pause"; on: boolean }
  /** Before "start", and whenever one of them changes. Without it, this PC gives no notices. */
  | { type: "desk" } & Desk
  | { type: "notice-shown"; id: string; ok: boolean }
  /** "closed": taken off the screen without an answer. */
  | { type: "notice-answer"; id: string; answer: ToastAnswer | "closed" }
  /** An update is about to replace these files: finish what is running and end. */
  | { type: "leave" };

/** unpaired: no token, or VOID refused it. busy: a terminal has the Link. elevated: never as administrator. */
export type LinkState = "starting" | "online" | "offline" | "unpaired" | "busy" | "elevated";

export type ToApp =
  | { type: "state"; state: LinkState; mode: Mode | null; paused: boolean; name: string; version: string }
  | { type: "action"; at: number; ok: boolean; text: string }
  | { type: "paired"; token: string; name: string }
  | { type: "pair-failed"; reason: string }
  /** The secretary's notice: show it as Windows' notification and answer "notice-shown". The same id replaces the text. */
  | { type: "notice"; id: string; text: string; sound: boolean }
  | { type: "notice-gone"; id: string };

export interface EmbeddedDeps {
  send: (message: ToApp) => void;
  fetch: typeof fetch;
  executor: Executor;
  version: string;
  claim: () => Promise<(() => void) | undefined>;
  /** Nothing it does reaches the PC, so it may run as administrator. */
  simulated?: boolean;
  /** Ends the process. */
  exit?: () => void;
  session?: LinkDeps["session"];
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  timings?: Partial<LinkTimings>;
  /** Where the coming notices are kept, for when there is no internet. */
  notices?: { load(): string | undefined; save(text: string | undefined): void };
}

/** The app answers at once whether Windows showed it; a silent app counts as no. */
const shownMs = 5_000;

const retryMs = [1_000, 2_000, 5_000, 15_000, 60_000];
const busyMs = 5_000;

export class EmbeddedLink {
  private state: LinkState = "starting";
  private paused = false;
  private name = "";
  private server = "";
  private token: string | undefined;
  private client: LinkClient | undefined;
  private claimed = false;
  private refused = false;
  private session = new AbortController();
  private last = "";

  private notifies = false;
  private app = "";
  private readonly shown = new Map<string, (ok: boolean) => void>();
  private readonly notices: PcNotices;

  constructor(private readonly deps: EmbeddedDeps) {
    // The kept notices belong to one pairing with one VOID: with another, they are nobody's.
    const owner = () => createHash("sha256").update(this.server + "\n" + this.token).digest("hex");
    this.notices = new PcNotices({
      call: (body, timeoutMs) => this.client ? this.client.call("secretary", body, timeoutMs) : Promise.reject(new Error("sem conexão")),
      show: (id, text, sound) => new Promise<boolean>((resolve) => {
        const end = (ok: boolean) => { clearTimeout(timer); this.shown.delete(id); resolve(ok); };
        const timer = setTimeout(() => end(false), shownMs);
        this.shown.set(id, end);
        this.deps.send({ type: "notice", id, text, sound });
      }),
      hide: (id) => this.deps.send({ type: "notice-gone", id }),
      app: () => this.app,
      load: () => {
        const text = this.deps.notices?.load(), line = text?.indexOf("\n") ?? -1;
        return text && text.slice(0, line) === owner() ? text.slice(line + 1) : undefined;
      },
      save: (text) => this.deps.notices?.save(text === undefined ? undefined : owner() + "\n" + text),
    });
  }

  private hello(client: LinkClient, extra: Record<string, unknown> = {}) {
    return client.call("hello", { ...extra, ...(this.notifies ? { secretary: 1 } : {}) });
  }

  /** One line from the app. Anything that is not a known message is ignored. */
  async receive(line: string): Promise<void> {
    let message: FromApp;
    try { message = JSON.parse(line) as FromApp; } catch { return; }
    if (message?.type === "start" && typeof message.server === "string" && !this.server) {
      const server = serverUrl(message.server);
      if (!server) return;
      this.server = server;
      this.token = typeof message.token === "string" ? message.token : undefined;
      this.paused = message.paused === true;
      this.app = typeof message.run === "string" ? message.run : "";
      this.refused = !this.deps.simulated && message.elevated !== false;
      this.publish();
      await this.begin();
    } else if (message?.type === "pause" && typeof message.on === "boolean") {
      this.paused = message.on;
      this.publish();
      if (!this.client) return;
      this.client.paused = message.on;
      // VOID learns it at once; on resuming, whatever is still valid in the queue runs.
      await this.hello(this.client).catch(() => {});
      if (!message.on) await this.client.drain().catch(() => {});
    } else if (message?.type === "pair" && typeof message.code === "string" && typeof message.name === "string") {
      await this.pair(message.code, message.name);
    } else if (message?.type === "desk" && [message.locked, message.active, message.page, message.notifies].every((value) => typeof value === "boolean")) {
      const { locked, active, page, notifies } = message;
      const changed = this.notifies !== notifies;
      this.notifies = notifies;
      this.notices.setDesk({ locked, active, page, notifies });
      // VOID leaves a notice to the phone when this PC cannot give it, and the other way round.
      if (changed && this.client) await this.hello(this.client).catch(() => {});
    } else if (message?.type === "notice-shown" && typeof message.id === "string") {
      this.shown.get(message.id)?.(message.ok === true);
    } else if (message?.type === "notice-answer" && typeof message.id === "string") {
      if (message.answer === "done" || message.answer === "snoozed") this.notices.answer(message.id, message.answer);
      else if (message.answer === "closed") this.notices.closed(message.id);
    } else if (message?.type === "leave") {
      this.session.abort();
      this.notices.stop();
      await this.client?.finish();
      this.deps.exit?.();
    }
  }

  /** The PC slept, or the network changed under a connection that never noticed: connect again from scratch. */
  reconnect() {
    if (this.claimed && this.token && this.state !== "unpaired") this.connect();
    this.notices.woke();
  }

  stop() { this.session.abort(); this.notices.stop(); }

  private async begin() {
    if (this.refused) return this.set("elevated");
    while (!await this.deps.claim()) {
      this.set("busy");
      await this.deps.sleep(busyMs, new AbortController().signal);
    }
    this.claimed = true;
    this.connect();
  }

  private async pair(code: string, name: string) {
    if (!this.claimed) {
      const reason = this.refused ? "O VOID está aberto como administrador. Abra normalmente." : "Outro Void Link está aberto neste PC. Feche-o primeiro.";
      return this.deps.send({ type: "pair-failed", reason });
    }
    try {
      const paired = await pairDevice(this.deps.fetch, this.server, code, name);
      this.notices.forget();
      this.token = paired.token;
      this.name = paired.name;
      this.deps.send({ type: "paired", token: paired.token, name: paired.name });
      this.connect();
    } catch (error) {
      this.deps.send({ type: "pair-failed", reason: error instanceof LinkError ? error.message : "Sem conexão com o VOID." });
    }
  }

  private connect() {
    this.session.abort();
    this.session = new AbortController();
    if (!this.token) { this.notices.forget(); return this.set("unpaired"); }
    this.set("starting");
    void this.run(this.token, this.session.signal);
  }

  private async run(token: string, signal: AbortSignal) {
    const current = (act: () => void) => { if (!signal.aborted) act(); };
    const client = new LinkClient(this.server, token, {
      fetch: this.deps.fetch, executor: this.deps.executor, log: () => {}, sleep: this.deps.sleep,
      ...(this.deps.session ? { session: this.deps.session } : {}), ...(this.deps.timings ? { timings: this.deps.timings } : {}),
      onMode: () => current(() => this.publish()),
      onReach: (reached) => current(() => { if (this.state !== "unpaired") this.set(reached ? "online" : "offline"); }),
      givesNotices: () => this.notifies,
      onNotices: (revision) => current(() => { if (revision === undefined) void this.notices.sync(); else this.notices.revision(revision); }),
      onAction: (ok, text) => this.deps.send({ type: "action", at: Date.now(), ok, text }),
    });
    client.paused = this.paused;
    this.client = client;
    this.notices.start();
    for (let attempt = 0; !signal.aborted; attempt++) {
      try {
        const hello = await this.hello(client, { capabilities }) as { name?: string };
        if (signal.aborted) return;
        if (typeof hello.name === "string") this.name = hello.name;
        this.publish();
        attempt = 0;
        this.deps.executor.prepare?.();
        this.notices.online();
        await client.run(signal);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof LinkError && error.status === 401) {
          this.client = undefined;
          this.notices.forget();
          this.token = undefined;
          return this.set("unpaired");
        }
        await this.deps.sleep(retryMs[Math.min(attempt, retryMs.length - 1)]!, signal);
      }
    }
  }

  private set(state: LinkState) { this.state = state; this.publish(); }

  private publish() {
    const message: ToApp = { type: "state", state: this.state, mode: this.client?.mode ?? null, paused: this.paused,
      name: this.name, version: this.deps.version };
    const text = JSON.stringify(message);
    if (text === this.last) return;
    this.last = text;
    this.deps.send(message);
  }
}

import { capabilities } from "../src/desktop/catalog.js";
import type { Executor } from "./executor.js";
import { pairDevice, serverUrl } from "./host.js";
import { LinkClient, type LinkDeps, LinkError, type LinkTimings, type Mode } from "./link-client.js";

/**
 * The Void Link inside the PC app (desktop-app/src-tauri/src/link.rs). The app starts it without a window and the two
 * talk through stdin and stdout, one JSON object per line. No port is opened, and the token only travels here: never in
 * an argument, an environment variable or a log.
 */
export type FromApp =
  /** elevated: the app runs as administrator, and so would the Link. Unsaid counts as yes. */
  | { type: "start"; server: string; elevated: boolean; token?: string; paused?: boolean }
  | { type: "pair"; code: string; name: string }
  | { type: "pause"; on: boolean }
  /** An update is about to replace these files: finish what is running and end. */
  | { type: "leave" };

/** unpaired: no token, or VOID refused it. busy: a terminal has the Link. elevated: never as administrator. */
export type LinkState = "starting" | "online" | "offline" | "unpaired" | "busy" | "elevated";

export type ToApp =
  | { type: "state"; state: LinkState; mode: Mode | null; paused: boolean; name: string; version: string }
  | { type: "action"; at: number; ok: boolean; text: string }
  | { type: "paired"; token: string; name: string }
  | { type: "pair-failed"; reason: string };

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
}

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

  constructor(private readonly deps: EmbeddedDeps) {}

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
      this.refused = !this.deps.simulated && message.elevated !== false;
      this.publish();
      await this.begin();
    } else if (message?.type === "pause" && typeof message.on === "boolean") {
      this.paused = message.on;
      this.publish();
      if (!this.client) return;
      this.client.paused = message.on;
      // VOID learns it at once; on resuming, whatever is still valid in the queue runs.
      await this.client.call("hello").catch(() => {});
      if (!message.on) await this.client.drain().catch(() => {});
    } else if (message?.type === "pair" && typeof message.code === "string" && typeof message.name === "string") {
      await this.pair(message.code, message.name);
    } else if (message?.type === "leave") {
      this.session.abort();
      await this.client?.finish();
      this.deps.exit?.();
    }
  }

  /** The PC slept, or the network changed under a connection that never noticed: connect again from scratch. */
  reconnect() {
    if (this.claimed && this.token && this.state !== "unpaired") this.connect();
  }

  stop() { this.session.abort(); }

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
    if (!this.token) return this.set("unpaired");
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
      onAction: (ok, text) => this.deps.send({ type: "action", at: Date.now(), ok, text }),
    });
    client.paused = this.paused;
    this.client = client;
    for (let attempt = 0; !signal.aborted; attempt++) {
      try {
        const hello = await client.call("hello", { capabilities }) as { name?: string };
        if (signal.aborted) return;
        if (typeof hello.name === "string") this.name = hello.name;
        this.publish();
        attempt = 0;
        this.deps.executor.prepare?.();
        await client.run(signal);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof LinkError && error.status === 401) {
          this.client = undefined;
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

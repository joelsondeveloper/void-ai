import type { SyncReply } from "../../src/secretary/SecretaryService.ts";

/**
 * The secretary's clock on this page (docs/research/secretary.md, section 3). It knows the next notices, waits a little
 * if someone is probably closer to another device, and claims what is due on the server. Only the page that wins the
 * claim speaks; one that could not be heard never claims, and shows a silent card instead. No DOM here.
 */
export type NoticeAnswer = "done" | "snoozed" | "ignored";
export interface NoticeCard {
  keys: string[];
  text: string;
  /** Not claimed: this page could not be heard, or has no server. Another device may still say it. */
  silent: boolean;
}
type Way = "speak" | "notify";
type Claimed = { claim: { token: string; manner: Way; text: string } | null };
type Started = { speak: { text: string; keys: string[] } | null };

export interface ClockDeps {
  /** This page, not this browser: two tabs are two devices. */
  device: string;
  post<T>(part: string, body: object): Promise<T>;
  /** How long to leave the notice for a device in use, in ms. */
  grace(): number;
  /** VOID is listening to a sentence, thinking or speaking: the notice waits its turn. */
  busy(): boolean;
  canSpeak(): boolean;
  speak(token: string, text: string): void;
  /** During work or on the way the notice is the system's notification, with no voice. */
  canNotify(): boolean;
  /** False: it did not appear. */
  notify(text: string): Promise<boolean>;
  show(card: NoticeCard | undefined): void;
  /** The computer is locked: a phone that rings goes first. */
  locked?(): boolean;
  now?: () => number;
  /** Returns what cancels it. */
  wait?: (run: () => void, ms: number) => () => void;
}

export const clockTimes = {
  busyMs: 1_000,
  /** Later than this, the silent card says that nobody gave it. */
  lateMs: 120_000,
  /** Asking again while a card waits for someone, or with no server. It doubles each time, up to longestMs: a forgotten page must not keep the database awake. */
  retryMs: 30_000,
  /** After losing a claim: past the lease (45 s), the winner has spoken or its turn is free again. */
  lostMs: 50_000,
  /** The longest sleep of the timer: a computer that slept or changed its clock is caught up with. */
  longestMs: 3_600_000,
} as const;

/** How long this page waits before claiming: whoever is in use goes first. */
export function graceMs(sinceUseMs: number, phone: boolean): number {
  return sinceUseMs < 120_000 ? 0 : phone ? 3_000 : 8_000;
}

export class SecretaryClock {
  private notices: SyncReply["notices"] = [];
  /** Server time minus this device's: a wrong clock here still speaks on time. */
  private offset = 0;
  private cancel: (() => void) | undefined;
  /** The grace of what is due has already been waited. */
  private ready = false;
  private notBefore = 0;
  private retries = 0;
  private working = false;
  private closed = false;
  private card: NoticeCard | undefined;
  private syncing: Promise<void> | undefined;
  private again = false;

  constructor(private readonly deps: ClockDeps) {}

  private now() { return (this.deps.now ?? Date.now)() + this.offset; }

  private sleep(run: () => void, ms: number) {
    this.cancel?.();
    const wait = this.deps.wait ?? ((action: () => void, delay: number) => { const timer = setTimeout(action, delay); return () => clearTimeout(timer); });
    this.cancel = wait(() => { this.cancel = undefined; if (!this.closed) run(); }, Math.max(0, ms));
  }

  private retry() { return Math.min(clockTimes.retryMs * 2 ** this.retries++, clockTimes.longestMs); }

  private show(card: NoticeCard | undefined) {
    if (!card && !this.card) return;
    this.card = card;
    this.deps.show(card);
  }

  /** What is coming, from the server. Asked again while one is running, it runs once more after it. */
  sync(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.syncing) { this.again = true; return this.syncing; }
    const run = async () => {
      do {
        this.again = false;
        await this.read();
      } while (this.again && !this.closed);
    };
    this.syncing = run().finally(() => { this.syncing = undefined; });
    return this.syncing;
  }

  private async read() {
    const before = this.card, asked = (this.deps.now ?? Date.now)();
    let reply: SyncReply;
    try { reply = await this.deps.post<SyncReply>("sync", {}); }
    catch { if (!this.closed && !this.working) this.arm(); return; }
    if (this.closed) return;
    const answered = (this.deps.now ?? Date.now)();
    this.offset = reply.now - (asked + answered) / 2;
    this.notices = reply.enabled ? reply.notices : [];
    // Answered on another device, or by voice. A card that appeared during the request is newer than this list.
    if (before && before === this.card) {
      const alive = before.silent ? this.notices.map(({ key }) => key) : reply.open;
      if (!before.keys.some((key) => alive.includes(key))) this.show(undefined);
    }
    if (!this.working) this.arm();
  }

  private due() {
    const now = this.now();
    return this.notices.filter(({ at }) => at <= now);
  }

  private arm() {
    if (!this.notices.length) { this.cancel?.(); this.cancel = undefined; this.ready = false; return; }
    const now = this.now();
    if (!this.due().length) {
      this.ready = false;
      this.sleep(() => this.arm(), Math.min(Math.min(...this.notices.map(({ at }) => at)) - now, clockTimes.longestMs));
    } else if (now < this.notBefore) this.sleep(() => this.arm(), this.notBefore - now);
    else if (this.ready) void this.attempt();
    // A sync in the middle of the wait does not start it over.
    else if (!this.waiting) {
      this.waiting = true;
      this.sleep(() => { this.waiting = false; this.ready = true; void this.attempt(); }, this.deps.grace());
    }
  }
  private waiting = false;

  /** Something changed in the page (a click, the voice ended, the sound was allowed): what was held may go now. */
  nudge() {
    if (!this.closed && !this.working && this.ready && this.now() >= this.notBefore && this.able(this.due())) void this.attempt();
  }

  /** Someone is back at the computer: what the lock held back goes now. */
  unlocked() {
    if (this.closed) return;
    this.notBefore = 0;
    this.retries = 0;
    void this.sync();
  }

  private ways(): Way[] { return [...this.deps.canSpeak() ? ["speak"] as const : [], ...this.deps.canNotify() ? ["notify"] as const : []]; }

  /** This page can give at least one of them the way it is due. */
  private able(due: SyncReply["notices"]) {
    const ways: string[] = this.ways();
    return due.some(({ manner }) => ways.includes(manner));
  }

  private async attempt() {
    if (this.working || this.closed) return;
    const due = this.due();
    if (!due.length) { this.arm(); return; }
    if (this.deps.busy()) { this.sleep(() => void this.attempt(), clockTimes.busyMs); return; }
    if (!this.able(due)) {
      this.offer(due);
      // Another device may say it meanwhile: the card follows.
      this.sleep(() => void this.sync(), this.retry());
      return;
    }
    await this.take(this.ways(), "due");
  }

  private offer(due: SyncReply["notices"]) {
    const keys = due.map(({ key }) => key);
    if (this.card?.silent && this.card.keys.join() === keys.join()) return;
    const late = due.every(({ at }) => this.now() - at > clockTimes.lateMs) ? due.length === 1 ? "Ainda não avisado: " : "Ainda não avisados: " : "";
    this.show({ keys, text: due.length === 1 ? `${late || "Lembrete: "}${due[0]!.text}.` : `${late || "Lembretes: "}${due.map(({ text }) => text).join("; ")}.`, silent: true });
  }

  /**
   * Claims, says "I am about to speak" and only then speaks. A notification is the other way round: it only counts as
   * given after it appeared; otherwise the claim runs out and another device may have it. The keys it took, or none.
   */
  private async take(can: Way[], why: "due" | "listen" | "answer"): Promise<string[]> {
    const due = this.due();
    this.working = true;
    this.cancel?.();
    this.waiting = false;
    let keys: string[] = [];
    try {
      const { claim } = await this.deps.post<Claimed>("claim", { device: this.deps.device, can, ...(this.deps.locked?.() ? { locked: true } : {}) });
      if (claim?.manner === "notify" && why === "due" && !await this.deps.notify(claim.text)) {
        if (this.closed) return [];
        this.offer(due);
        this.notBefore = this.now() + clockTimes.lostMs;
        this.working = false;
        this.arm();
        return [];
      }
      const speak = claim && await this.start(claim.token);
      if (this.closed) return [];
      // Locked, it may be the phone's for as long as nobody comes back: asked for less and less.
      const refused = !claim && !!this.deps.locked?.();
      if (!refused) this.retries = 0;
      if (claim && speak) {
        keys = speak.keys;
        this.show({ keys, text: speak.text, silent: false });
        if (why === "listen" || (why === "due" && claim.manner === "speak")) this.deps.speak(claim.token, speak.text);
        this.notices = this.notices.filter(({ key }) => !keys.includes(key));
      } else {
        if (this.card?.silent) this.show(undefined);
        this.notBefore = this.now() + Math.max(clockTimes.lostMs, refused ? this.retry() : 0);
      }
      this.ready = false;
      this.working = false;
      void this.sync();
    } catch {
      // No server: nobody knows who may speak, so the text shows and nothing is said.
      if (due.length) this.offer(due);
      this.notBefore = this.now() + this.retry();
      this.working = false;
      this.arm();
    }
    return keys;
  }

  /** The same device asking again hears the same, so an answer lost on the way is asked for again. */
  private async start(token: string) {
    for (let attempt = 0; ; attempt++) {
      try { return (await this.deps.post<Started>("start", { device: this.deps.device, token })).speak; }
      catch (error) { if (attempt === 2) throw error; }
    }
  }

  /** "Ouvir", on a silent card: inside the click, so the browser lets the sound out. */
  async listen(): Promise<void> {
    if (!this.working) { this.notBefore = 0; await this.take(["speak", "notify"], "listen"); }
  }

  /** A button of the card. A silent one is taken first, without a sound. False: the server did not take the answer. */
  async answer(answer: NoticeAnswer, minutes = 10): Promise<boolean> {
    const { card } = this;
    if (!card || this.working) return false;
    const taken = card.silent ? await this.take(["speak", "notify"], "answer") : [];
    try {
      for (const key of taken.length ? taken : card.keys) await this.deps.post("answer", { key, answer, ...(answer === "snoozed" ? { minutes } : {}) });
    } catch { return false; }
    this.show(undefined);
    await this.sync();
    return true;
  }

  dispose() { this.closed = true; this.cancel?.(); }
}

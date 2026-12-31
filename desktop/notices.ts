import type { SyncReply } from "../src/secretary/SecretaryService.js";
import { LinkError } from "./link-client.js";

/**
 * The secretary's notices given by the PC app, with or without VOID's page (docs/secretary-devices.md). It keeps the
 * next 48 h on this PC, claims each notice when its time comes, and asks the app for a Windows notification. Pausing
 * the Link changes nothing here: that is for actions. No window and no file in this module.
 */
export interface Desk {
  locked: boolean;
  /** Someone used the keyboard or the mouse in the last 2 minutes. */
  active: boolean;
  /** VOID's page is open in the app, on screen or behind the tray icon: it speaks, and this only notifies. */
  page: boolean;
  /** Windows shows this app's notifications. */
  notifies: boolean;
}
export type ToastAnswer = "done" | "snoozed";

type Notice = SyncReply["notices"][number];
type Owed = { op: "told"; keys: string[]; at: number } | { op: "answer"; key: string; answer: ToastAnswer; minutes: number; at: number };
/** What outlives this process. The texts are the person's: they leave with the pairing. */
interface Kept { offset: number; revision: number; syncedAt: number; notices: Notice[]; owed: Owed[] }

export interface NoticeDeps {
  /** POST /api/desktop/link/secretary with this PC's token. Throws LinkError when VOID answered with an error. */
  call(body: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>;
  /** Whether Windows really showed it. The same id again replaces the text. */
  show(id: string, text: string, sound: boolean): Promise<boolean>;
  hide(id: string): void;
  load(): string | undefined;
  /** Undefined: erase it. */
  save(text: string | undefined): void;
  now?: () => number;
  /** Returns what cancels it. */
  wait?: (run: () => void, ms: number) => () => void;
}

export const noticeTimes = {
  callMs: 8_000,
  /** The device in use goes first: this PC is on, but nobody is touching it. */
  idleGraceMs: 8_000,
  /** The page is open and did not speak (no sound, listening off): a notification with sound, then. */
  pageMs: 30_000,
  /** Past the 45 s in which whoever claimed it has to give it. */
  lostMs: 50_000,
  /** Mandatory: it brings what was further than 48 h away. */
  dailyMs: 24 * 3_600_000,
  longestMs: 3_600_000,
  /** The PC has just started or woken up, and the Wi-Fi comes later: what is due was probably given by the phone. */
  settleMs: 60_000,
} as const;

/** Which reminder a key is a time of: lembrete:<id>:<occurrence>:<attempt>. Any other key stands alone. */
const reminderOf = (key: string) => /^lembrete:([^:]+):/.exec(key)?.[1] ?? key;

const blank = (): Kept => ({ offset: 0, revision: -1, syncedAt: 0, notices: [], owed: [] });

export class PcNotices {
  private kept = blank();
  private desk: Desk = { locked: false, active: false, page: false, notifies: false };
  private readonly toasts = new Map<string, string[]>();
  /** Given while a sync was on its way: its answer is older than that. */
  private given = new Set<string>();
  private syncing: Promise<boolean> | undefined;
  private again = false;
  private cancel: (() => void) | undefined;
  private notBefore = 0;
  private losses = 0;
  /** Since when the notice that is due has waited for a device in use. */
  private graceUntil: number | undefined;
  private working = false;
  private running = false;
  private next = 0;
  /** VOID has answered since this process began. */
  private connected = false;
  private calmUntil = 0;
  /** Changes when the pairing goes away: whatever is on its way belongs to nobody. */
  private life = 0;

  constructor(private readonly deps: NoticeDeps) {}

  private clock() { return (this.deps.now ?? Date.now)(); }
  /** VOID's time: a wrong clock on this PC still tells on time. */
  private now() { return this.clock() + this.kept.offset; }

  /** With a pairing, even before VOID answers: what was kept is enough without internet. */
  start() {
    if (this.running) return;
    this.running = true;
    try {
      const kept = JSON.parse(this.deps.load() ?? "null") as Partial<Kept> | null;
      if (kept && Array.isArray(kept.notices) && Array.isArray(kept.owed)) this.kept = { ...blank(), ...kept };
    } catch { /* A broken file is an empty one: the next sync writes it again. */ }
    this.woke();
  }

  /** The PC started, or slept: timers are late and the network may not be back. */
  woke() { this.calmUntil = this.clock() + noticeTimes.settleMs; this.arm(); }

  /** VOID answered this pairing. */
  online() { this.connected = true; void this.sync(); }

  stop() { this.running = false; this.life++; this.cancel?.(); this.cancel = undefined; }

  /** This PC is no longer paired: nothing of the person stays here. */
  forget() {
    this.stop();
    for (const id of this.toasts.keys()) this.deps.hide(id);
    this.toasts.clear();
    this.kept = blank();
    this.deps.save(undefined);
  }

  setDesk(desk: Desk) {
    const before = this.desk;
    this.desk = desk;
    if (!this.running) return;
    if (before.locked && !desk.locked) {
      // Someone is here again: what the lock held back goes now, after a look at what changed meanwhile.
      this.retryNow();
      void this.sync();
    } else if (!before.notifies && desk.notifies) {
      this.retryNow();
      void this.sync();
    }
    this.arm();
  }

  private retryNow() { this.notBefore = 0; this.losses = 0; }

  /** VOID says which list is the current one: only another one is worth asking for. */
  revision(value: unknown) { if (this.running && typeof value === "number" && (value !== this.kept.revision || this.kept.owed.length)) void this.sync(); }

  /** Sends what is owed and reads what is coming. False: no answer. Asked again meanwhile, it runs once more. */
  sync(): Promise<boolean> {
    // A PC that cannot show them keeps none of the texts, and asks nothing.
    if (!this.running || (!this.desk.notifies && !this.kept.owed.length)) return Promise.resolve(false);
    if (this.syncing) { this.again = true; return this.syncing; }
    const run = async () => {
      let done = false;
      do { this.again = false; done = await this.read(); } while (this.again && this.running && done);
      return done;
    };
    this.syncing = run().finally(() => { this.syncing = undefined; if (this.running) this.arm(); });
    return this.syncing;
  }

  private async read(): Promise<boolean> {
    const life = this.life;
    if (!await this.settle() || life !== this.life) return false;
    const shown = [...this.toasts.keys()], asked = this.clock();
    this.given = new Set();
    let reply: SyncReply;
    try { reply = await this.deps.call({ op: "sync" }, 20_000) as unknown as SyncReply; } catch { return false; }
    if (life !== this.life || !Array.isArray(reply.notices) || !Array.isArray(reply.open)) return false;
    this.kept = { offset: Math.round(reply.now - (asked + this.clock()) / 2), revision: reply.revision, syncedAt: this.clock(), owed: this.kept.owed,
      notices: reply.enabled ? reply.notices.filter(({ key }) => !this.given.has(key)) : [] };
    this.keep();
    // Answered by voice or on another device. One that appeared during the request is newer than this answer.
    for (const id of shown) {
      const keys = this.toasts.get(id);
      if (keys && !keys.some((key) => reply.open.includes(key))) this.drop(id);
    }
    return true;
  }

  /** What was given and answered here while VOID did not hear, in that order. False: it still does not. */
  private async settle(): Promise<boolean> {
    const life = this.life;
    for (let [first] = this.kept.owed; first; [first] = this.kept.owed) {
      try { await this.deps.call({ ...first }, 20_000); }
      catch (error) { if (!(error instanceof LinkError) || error.status >= 500 || error.status === 429 || error.status === 401) return false; }
      if (life !== this.life) return false;
      this.kept.owed = this.kept.owed.filter((item) => item !== first);
      this.keep();
    }
    return true;
  }

  private keep() { this.deps.save(JSON.stringify(this.kept)); }

  private owe(item: Owed) { this.kept.owed.push(item); this.keep(); }

  private drop(id: string) { this.toasts.delete(id); this.deps.hide(id); }

  private due() { const now = this.now(); return this.kept.notices.filter(({ at }) => at <= now); }

  private sleep(ms: number) {
    this.cancel?.();
    const wait = this.deps.wait ?? ((run: () => void, delay: number) => { const timer = setTimeout(run, delay); return () => clearTimeout(timer); });
    this.cancel = wait(() => { this.cancel = undefined; this.arm(); }, Math.min(Math.max(0, ms), noticeTimes.longestMs));
  }

  /** The one timer: the next notice, the wait of the one that is due, or the daily sync. Also after the PC slept. */
  arm() {
    if (!this.running || !this.desk.notifies || this.working || this.syncing) return;
    const now = this.now(), stale = this.clock() - this.kept.syncedAt;
    const daily = this.connected ? noticeTimes.dailyMs - stale : noticeTimes.longestMs;
    if (this.connected && (stale < 0 || daily <= 0)) {
      // Without VOID, the connection coming back asks for it; this is only so that it is never forgotten.
      this.kept.syncedAt = this.clock() - noticeTimes.dailyMs + noticeTimes.longestMs;
      void this.sync();
      return;
    }
    const due = this.due();
    if (!due.length) {
      this.graceUntil = undefined;
      const coming = this.kept.notices.filter(({ at }) => at > now).map(({ at }) => at - now);
      this.sleep(Math.min(daily, ...coming));
      return;
    }
    this.graceUntil ??= now + (this.desk.active ? 0 : noticeTimes.idleGraceMs);
    if (this.desk.active) this.graceUntil = Math.min(this.graceUntil, now);
    const from = Math.max(this.graceUntil, this.notBefore);
    if (now < from) this.sleep(from - now);
    else void this.give(due);
  }

  private async give(due: Notice[]) {
    this.working = true;
    this.cancel?.();
    const life = this.life;
    try { await this.claim(due); }
    finally {
      this.working = false;
      if (life === this.life) { this.graceUntil = undefined; void this.sync(); }
    }
  }

  private async claim(due: Notice[]) {
    const oldest = Math.min(...due.map(({ at }) => at)), now = this.now(), { page, locked } = this.desk;
    const waiting = page && now < oldest + noticeTimes.pageMs;
    let claim: { token: string; manner: string; text: string; keys: string[]; more: boolean } | null;
    try {
      ({ claim } = await this.deps.call({ op: "claim", can: waiting ? ["notify"] : ["speak", "notify"], ...(locked ? { locked } : {}) }, noticeTimes.callMs) as { claim: typeof claim });
    } catch (error) {
      if (error instanceof LinkError && error.status < 500) this.lost();
      else await this.alone(due);
      return;
    }
    if (!claim) {
      // The page may still speak it. If it does not, nobody would notice a silent card in a hidden window.
      if (waiting) this.notBefore = oldest + noticeTimes.pageMs;
      else this.lost();
      return;
    }
    this.retryNow();
    const id = await this.toast(claim.text, claim.keys, claim.manner === "speak");
    // Not shown: without `start`, VOID gives it to another device in 45 s.
    if (!id) { this.notBefore = this.now() + noticeTimes.lostMs; return; }
    const at = this.now();
    try {
      const { speak } = await this.deps.call({ op: "start", token: claim.token }, noticeTimes.callMs) as { speak: { text: string; keys: string[] } | null };
      if (!speak) { this.drop(id); return; }
      this.finish(speak.keys);
      // One of them was cancelled in between.
      if (speak.text !== claim.text && this.toasts.has(id)) { this.toasts.set(id, speak.keys); await this.deps.show(id, speak.text, false); }
    } catch {
      this.finish(claim.keys);
      this.owe({ op: "told", keys: claim.keys, at });
    }
  }

  /** VOID does not answer: better twice, on two devices, than never. On this PC, without a sound. */
  private async alone(due: Notice[]) {
    // Locked, nobody would see or hear it, and "told" would end it: it waits for the person.
    if (this.desk.locked) { this.lost(); return; }
    const calm = this.calmUntil - this.clock();
    if (calm > 0) { this.notBefore = this.now() + calm; return; }
    // The PC was off for hours: of a reminder that repeats, only its last time is said. VOID skips the earlier ones.
    const last = new Map<string, Notice>();
    for (const notice of [...due].sort((a, b) => a.at - b.at)) last.set(reminderOf(notice.key), notice);
    const some = [...last.values()].slice(0, 20), keys = some.map(({ key }) => key), texts = some.map(({ text }) => text);
    const id = await this.toast(texts.length === 1 ? `Lembrete: ${texts[0]}.` : `Lembretes: ${texts.join("; ")}.`, keys, false);
    if (!id) { this.lost(); return; }
    const said = new Set(keys.map(reminderOf));
    this.finish(due.map(({ key }) => key).filter((key) => said.has(reminderOf(key))));
    this.owe({ op: "told", keys, at: this.now() });
  }

  /** Someone else has it, or this PC may not: later, and each time later, so that a forgotten PC asks little. */
  private lost() { this.notBefore = this.now() + Math.min(noticeTimes.lostMs * 2 ** this.losses++, noticeTimes.longestMs); }

  private async toast(text: string, keys: string[], sound: boolean): Promise<string | undefined> {
    const id = `${this.clock()}-${this.next++}`, life = this.life;
    this.toasts.set(id, keys);
    const shown = await this.deps.show(id, text, sound).catch(() => false);
    if (life !== this.life) { this.deps.hide(id); return undefined; }
    if (!shown) this.toasts.delete(id);
    return shown ? id : undefined;
  }

  private finish(keys: string[]) {
    for (const key of keys) this.given.add(key);
    this.kept.notices = this.kept.notices.filter(({ key }) => !keys.includes(key));
    this.keep();
  }

  /** A button of the notification. It counts even without internet, with the time of the click. */
  answer(id: string, answer: ToastAnswer) {
    const keys = this.toasts.get(id);
    if (!keys) return;
    this.toasts.delete(id);
    for (const key of keys) this.owe({ op: "answer", key, answer, minutes: 10, at: this.now() });
    void this.sync();
  }

  /** Closed without an answer: VOID keeps it among the ones that had none. */
  closed(id: string) { this.toasts.delete(id); }
}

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
interface Kept { offset: number; revision: number; syncedAt: number; notices: Notice[]; owed: Owed[];
  /** What is on the screen, for a Link that starts again: the app and its notifications go on. */
  toasts: Record<string, Toast>; app: string }
/** The reminders of one notification. The texts are for when some of them leave it. */
interface Toast { keys: string[]; texts: Record<string, string> }

export interface NoticeDeps {
  /** POST /api/desktop/link/secretary with this PC's token. Throws LinkError when VOID answered with an error. */
  call(body: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>;
  /** Whether Windows really showed it. The same id again replaces the text. */
  show(id: string, text: string, sound: boolean): Promise<boolean>;
  hide(id: string): void;
  /** Which run of the app shows the notifications: another one has none of them on the screen. */
  app(): string;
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
  /** Later than this, and never given, it is said to be late, as VOID says it. */
  lateMs: 120_000,
} as const;

/** Which reminder a key is a time of: lembrete:<id>:<occurrence>:<attempt>. Any other key stands alone. */
const reminderOf = (key: string) => /^lembrete:([^:]+):/.exec(key)?.[1] ?? key;

/** Given for the first time, and not snoozed nor insisted on. */
const firstTime = (key: string) => !/^lembrete:.*:[1-9]\d*$/.test(key);

const blank = (): Kept => ({ offset: 0, revision: -1, syncedAt: 0, notices: [], owed: [], toasts: {}, app: "" });

/** One or several reminders in a sentence, when VOID is not there to write it. */
function sentence(items: ReadonlyArray<{ text: string; never: boolean }>): string {
  const all = items.every(({ never }) => never);
  if (items.length === 1) return `${all ? "Não avisado na hora" : "Lembrete"}: ${items[0]!.text}.`;
  return `${all ? "Não avisados na hora" : "Lembretes"}: ${items.map(({ text, never }) => text + (never && !all ? ", não avisado na hora" : "")).join("; ")}.`;
}

export class PcNotices {
  private kept = blank();
  private desk: Desk = { locked: false, active: false, page: false, notifies: false };
  private toasts = new Map<string, Toast>();
  /** The notification VOID does not know about yet. A click on it waits: before `start`, VOID would not take the answer. */
  private opening: { id: string; answer?: { answer: ToastAnswer; at: number } } | undefined;
  /** Given while a sync was on its way: its answer is older than that. */
  private given = new Set<string>();
  private syncing: Promise<boolean> | undefined;
  private again = false;
  private cancel: (() => void) | undefined;
  /** What this PC asked for and did not get, or could not show. Each reminder waits by itself: a new one is asked for on time. */
  private readonly refused = new Map<string, { until: number; times: number }>();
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
      if (this.kept.app === this.deps.app()) this.toasts = new Map(Object.entries(this.kept.toasts));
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
    this.refused.clear();
    this.opening = undefined;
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

  private retryNow() { this.refused.clear(); }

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
    const shown = [...this.toasts.keys()].filter((id) => id !== this.opening?.id), asked = this.clock();
    this.given = new Set();
    let reply: SyncReply;
    try { reply = await this.deps.call({ op: "sync" }, 20_000) as unknown as SyncReply; } catch { return false; }
    if (life !== this.life || !Array.isArray(reply.notices) || !Array.isArray(reply.open)) return false;
    this.kept = { ...this.kept, offset: Math.round(reply.now - (asked + this.clock()) / 2), revision: reply.revision, syncedAt: this.clock(),
      notices: reply.enabled ? reply.notices.filter(({ key }) => !this.given.has(key)) : [] };
    for (const key of this.refused.keys()) if (!this.kept.notices.some((notice) => notice.key === key)) this.refused.delete(key);
    this.keep();
    // Answered by voice or on another device. One that appeared during the request is newer than this answer.
    for (const id of shown) {
      const toast = this.toasts.get(id);
      if (toast && !toast.keys.some((key) => reply.open.includes(key))) this.drop(id);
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

  private keep() {
    this.kept = { ...this.kept, toasts: Object.fromEntries(this.toasts), app: this.deps.app() };
    this.deps.save(JSON.stringify(this.kept));
  }

  private owe(item: Owed) { this.kept.owed.push(item); this.keep(); }

  private drop(id: string) { this.toasts.delete(id); this.keep(); this.deps.hide(id); }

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
    const until = ({ key }: Notice) => this.refused.get(key)?.until ?? 0;
    const ready = due.filter((notice) => until(notice) <= now);
    if (!ready.length) {
      this.graceUntil = undefined;
      this.sleep(Math.min(daily, ...due.map((notice) => until(notice) - now), ...this.kept.notices.filter(({ at }) => at > now).map(({ at }) => at - now)));
      return;
    }
    this.graceUntil ??= now + (this.desk.active ? 0 : noticeTimes.idleGraceMs);
    if (this.desk.active) this.graceUntil = Math.min(this.graceUntil, now);
    if (now < this.graceUntil) this.sleep(this.graceUntil - now);
    else void this.give(ready);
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

  /** `due`: the ones whose turn it is to be asked for. VOID may give others with them. */
  private async claim(due: Notice[]) {
    const life = this.life, newest = Math.max(...due.map(({ at }) => at)), now = this.now(), { page, locked } = this.desk;
    const waiting = page && now < newest + noticeTimes.pageMs;
    let claim: { token: string; manner: string; text: string; keys: string[]; more: boolean } | null;
    try {
      ({ claim } = await this.deps.call({ op: "claim", can: waiting ? ["notify"] : ["speak", "notify"], ...(locked ? { locked } : {}) }, noticeTimes.callMs) as { claim: typeof claim });
    } catch (error) {
      if (life !== this.life) return;
      if (error instanceof LinkError && error.status < 500) this.lost(due);
      else await this.alone(due);
      return;
    }
    if (life !== this.life) return;
    if (!claim) {
      // The page may still speak it. If it does not, nobody would notice a silent card in a hidden window.
      if (waiting) this.later(due, newest + noticeTimes.pageMs);
      else this.lost(due);
      return;
    }
    if (claim.more) this.retryNow();
    const id = await this.toast(claim.text, claim.keys, claim.manner === "speak");
    // Not shown: without `start`, VOID gives it to another device in 45 s.
    if (!id) { this.later(due, this.now() + noticeTimes.lostMs); return; }
    const at = this.now();
    try {
      const { speak } = await this.deps.call({ op: "start", token: claim.token }, noticeTimes.callMs) as { speak: { text: string; keys: string[] } | null };
      if (life !== this.life) return;
      if (!speak) { this.drop(id); this.settled(id, claim.keys); return; }
      this.finish(speak.keys);
      // One of them was cancelled in between.
      if (speak.text !== claim.text && !this.opening?.answer && this.toasts.has(id)) {
        this.toasts.get(id)!.keys = speak.keys;
        await this.deps.show(id, speak.text, false);
      }
      await this.replace(id, speak.keys);
      this.settled(id, speak.keys);
    } catch {
      if (life !== this.life) return;
      this.finish(claim.keys);
      this.owe({ op: "told", keys: claim.keys, at });
      await this.replace(id, claim.keys);
      this.settled(id, claim.keys);
    }
  }

  /** VOID does not answer: better twice, on two devices, than never. On this PC, without a sound. */
  private async alone(due: Notice[]) {
    // Locked, nobody would see or hear it, and "told" would end it: it waits for the person.
    if (this.desk.locked) { this.lost(due); return; }
    const calm = this.calmUntil - this.clock();
    if (calm > 0) { this.later(due, this.now() + calm); return; }
    // The PC was off for hours: of a reminder that repeats, only its last time is said. VOID skips the earlier ones.
    const last = new Map<string, Notice>();
    for (const notice of this.due().sort((a, b) => a.at - b.at)) {
      last.delete(reminderOf(notice.key));
      last.set(reminderOf(notice.key), notice);
    }
    const turn = new Set(due.map(({ key }) => reminderOf(key)));
    const some = [...last.values()].filter(({ key }) => turn.has(reminderOf(key))).slice(0, 20), keys = some.map(({ key }) => key), now = this.now();
    const id = await this.toast(sentence(some.map(({ key, text, at }) => ({ text, never: firstTime(key) && now - at > noticeTimes.lateMs }))), keys, false);
    if (!id) { this.lost(due); return; }
    const said = new Set(keys.map(reminderOf));
    this.finish(this.due().map(({ key }) => key).filter((key) => said.has(reminderOf(key))));
    this.owe({ op: "told", keys, at: this.now() });
    await this.replace(id, keys);
    this.settled(id, keys);
  }

  /** Someone else has it, or this PC may not: later, and each time later, so that a forgotten PC asks little. */
  private lost(due: Notice[]) {
    // One request asks for everything that is due: the ones still waiting were refused with it, and start their wait over.
    for (const { key } of this.due()) {
      const times = (this.refused.get(key)?.times ?? 0) + (due.some((notice) => notice.key === key) ? 1 : 0);
      this.refused.set(key, { until: this.now() + Math.min(noticeTimes.lostMs * 2 ** Math.max(0, times - 1), noticeTimes.longestMs), times });
    }
  }

  private later(due: Notice[], until: number) {
    for (const { key } of due) this.refused.set(key, { until, times: this.refused.get(key)?.times ?? 0 });
  }

  private async toast(text: string, keys: string[], sound: boolean): Promise<string | undefined> {
    const id = `${this.clock()}-${this.next++}`, life = this.life;
    const texts = Object.fromEntries(this.kept.notices.filter(({ key }) => keys.includes(key)).map((notice) => [notice.key, notice.text]));
    this.toasts.set(id, { keys, texts });
    this.opening = { id };
    const shown = await this.deps.show(id, text, sound).catch(() => false);
    if (life !== this.life) { this.opening = undefined; this.deps.hide(id); return undefined; }
    if (!shown) { this.opening = undefined; this.toasts.delete(id); }
    this.keep();
    return shown ? id : undefined;
  }

  /** VOID knows it was given, or will hear so before this: a click made meanwhile counts now. */
  private settled(id: string, keys: string[]) {
    const clicked = this.opening?.answer;
    this.opening = undefined;
    if (clicked) this.respond(id, keys, clicked.answer, clicked.at);
  }

  /** An important one that comes back, or the next time of one that repeats, takes the place of the one before it. */
  private async replace(id: string, keys: string[]) {
    const now = new Set(keys.map(reminderOf));
    for (const [other, toast] of [...this.toasts]) {
      const rest = toast.keys.filter((key) => !now.has(reminderOf(key)));
      if (other === id || rest.length === toast.keys.length) continue;
      if (!rest.length) this.drop(other);
      // Without one of the texts it stays whole: better one reminder twice than another one lost.
      else if (rest.every((key) => toast.texts[key])) {
        toast.keys = rest;
        this.keep();
        await this.deps.show(other, sentence(rest.map((key) => ({ text: toast.texts[key]!, never: false }))), false);
      }
    }
  }

  private finish(keys: string[]) {
    for (const key of keys) this.given.add(key);
    this.kept.notices = this.kept.notices.filter(({ key }) => !keys.includes(key));
    this.keep();
  }

  /** A button of the notification. It counts even without internet, with the time of the click. */
  answer(id: string, answer: ToastAnswer) {
    const toast = this.toasts.get(id);
    if (!toast) return;
    if (this.opening?.id === id) { this.opening.answer = { answer, at: this.now() }; return; }
    this.respond(id, toast.keys, answer, this.now());
    void this.sync();
  }

  private respond(id: string, keys: string[], answer: ToastAnswer, at: number) {
    this.toasts.delete(id);
    for (const key of keys) this.owe({ op: "answer", key, answer, minutes: 10, at });
    this.keep();
  }

  /** Closed without an answer: VOID keeps it among the ones that had none. */
  closed(id: string) { if (this.toasts.delete(id)) this.keep(); }
}

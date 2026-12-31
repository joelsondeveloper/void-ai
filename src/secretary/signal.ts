import { createHash } from "node:crypto";
import { dayMs } from "./time.js";

export interface SignalSource {
  /** What the devices should have scheduled, soonest first. */
  coming(): Promise<{ now: number; notices: { key: string; at: number; manner: string }[] }>;
  /** Keeps the new marks and returns the ones the devices were last told about. */
  swapSignalled(marks: string[]): Promise<string[]>;
}
export interface SignalTarget {
  givesNotices(): Promise<boolean>;
  /** False: a phone could not be told. */
  wakeSecretary(urgent: boolean): Promise<boolean>;
}

/**
 * Tells the devices that the coming notices changed (docs/research/secretary.md, phase 4A). The signal has no content:
 * on it, a device asks for the list. Only what is still to come counts, so a notice that was said or answered wakes nobody.
 */
export class SecretarySignal {
  private running: Promise<void> | undefined;
  private again = false;

  constructor(private readonly source: SignalSource, private readonly target: SignalTarget, private readonly failed: (error: unknown) => void = () => {}) {}

  /** After a write. Several in a row are one signal; nobody waits for it. */
  changed(): void {
    if (this.running) { this.again = true; return; }
    this.running = (async () => {
      do {
        this.again = false;
        try { await this.send(); } catch (error) { this.failed(error); }
      } while (this.again);
    })().finally(() => { this.running = undefined; });
  }

  async settled(): Promise<void> { await this.running; }

  private async send() {
    if (!await this.target.givesNotices()) return;
    const { now, notices } = await this.source.coming();
    const marks = notices.filter(({ at }) => at > now).map(({ key, at, manner }) => `${at}:${createHash("sha256").update(`${manner} ${key}`).digest("hex").slice(0, 12)}`);
    const time = (mark: string) => Number(mark.slice(0, mark.indexOf(":")));
    const last = await this.source.swapSignalled(marks), before = new Set(last.filter((mark) => time(mark) > now));
    const added = marks.filter((mark) => !before.has(mark));
    if (!added.length && before.size === marks.length) return;
    // A new time needs an alarm set, and Google gives no limit to how late a normal message reaches a sleeping phone.
    // What was cancelled, or is given in another way, is asked again when it rings: it can wait. So can a time more than a
    // day away, which the daily sync brings: a recurring reminder has a new one at the edge of the 48 h each time it is given.
    const times = new Set([...before].map(time));
    // Not told: the next write tries again.
    if (!await this.target.wakeSecretary(added.some((mark) => time(mark) - now <= dayMs && !times.has(time(mark))))) await this.source.swapSignalled(last);
  }
}

import { createHash } from "node:crypto";
import { minuteMs } from "./time.js";

/** A new notice this close is worth an urgent signal; the others can wait for the phone to wake up by itself. */
const soonMs = 15 * minuteMs;

export interface SignalSource {
  /** What the devices should have scheduled, soonest first. */
  coming(): Promise<{ now: number; notices: { key: string; at: number; manner: string }[] }>;
  /** Keeps the new marks and returns the ones the devices were last told about. */
  swapSignalled(marks: string[]): Promise<string[]>;
}
export interface SignalTarget {
  givesNotices(): Promise<boolean>;
  wakeSecretary(soon: boolean): Promise<void>;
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
    const before = new Set((await this.source.swapSignalled(marks)).filter((mark) => time(mark) > now));
    const added = marks.filter((mark) => !before.has(mark));
    if (!added.length && before.size === marks.length) return;
    await this.target.wakeSecretary(added.some((mark) => time(mark) - now <= soonMs));
  }
}

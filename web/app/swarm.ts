/**
 * The pure parts of the particle materialization and of the adaptive particle count (phase 5, addendum B of
 * docs/research/stark-ui.md). No DOM and no canvas here, so the unit tests can drive them with numbers.
 */

/** The house curve, cubic-bezier(.2,.8,.2,1), as a function of time 0..1 (Newton steps on x, then y). */
export function houseEase(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const [x1, y1, x2, y2] = [0.2, 0.8, 0.2, 1];
  const bez = (u: number, a: number, b: number) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
  const slope = (u: number, a: number, b: number) => 3 * a * (1 - u) ** 2 + 6 * (b - a) * u * (1 - u) + 3 * (1 - b) * u * u;
  let u = t;
  for (let i = 0; i < 8; i++) {
    const error = bez(u, x1, x2) - t;
    const d = slope(u, x1, x2);
    if (Math.abs(error) < 1e-5 || !d) break;
    u = Math.min(1, Math.max(0, u - error / d));
  }
  return bez(u, y1, y2);
}

/** Timing of a materialization: 400 to 700 ms of flight, 40 ms per element of a cascade, never past the 8th. */
export const swarmTiming = { min: 400, max: 700, cascade: 40, cascadeCap: 8, scatter: 120, back: 520 } as const;

export function cascadeDelay(index: number): number {
  return swarmTiming.cascade * Math.max(0, Math.min(index, swarmTiming.cascadeCap - 1));
}

/** Flight time for a shape: bigger shapes travel a bit longer, inside 400..700 ms. */
export function flightDuration(span: number): number {
  return Math.round(Math.max(swarmTiming.min, Math.min(swarmTiming.max, swarmTiming.min + span * 0.35)));
}

/** At most 40% of the core's particles fly at once, so a frame never costs more than the core alone. */
export const borrowShare = 0.4;

/** How many particles a shape asks for: one per ~4 px of outline and text, inside the budget left. */
export function particlesFor(length: number, total: number, borrowed: number): number {
  const budget = Math.max(0, Math.floor(total * borrowShare) - borrowed);
  if (budget < 24) return 0;
  return Math.max(0, Math.min(budget, Math.max(64, Math.round(length / 4))));
}

/**
 * The adaptive particle count. The core publishes its frame rate once a second; three seconds under 45 fps take 30%
 * of the particles away (never below the floor), ten seconds at 57 fps or more give them back, one step at a time.
 */
export class AdaptiveCount {
  private low = 0;
  private high = 0;
  count: number;

  constructor(private base: number, private readonly floor = 400) {
    this.count = base;
  }

  /** The count the page asked for changed (a setting): start again from it. */
  reset(base: number): void {
    this.base = base;
    this.count = base;
    this.low = this.high = 0;
  }

  /** One sample per second; returns the count to draw. */
  sample(fps: number): number {
    if (fps < 45) { this.low++; this.high = 0; }
    else if (fps >= 57) { this.high++; this.low = 0; }
    else { this.low = 0; this.high = 0; }
    if (this.low >= 3 && this.count > this.floor) {
      this.count = Math.max(this.floor, Math.round(this.count * 0.7));
      this.low = 0;
    } else if (this.high >= 10 && this.count < this.base) {
      this.count = Math.min(this.base, Math.round(this.count / 0.7));
      this.high = 0;
    }
    return this.count;
  }
}

/** Never two interface sounds in a row: one per state change, at least this far apart. */
export const soundGap = 900;

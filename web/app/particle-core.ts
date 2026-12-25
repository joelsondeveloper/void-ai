import { ink, shade } from "../../src/web/design-tokens.js";
import { AdaptiveCount, houseEase, swarmTiming } from "./swarm.ts";
/**
 * The particle core of Focus (0.2), reimplemented from docs/design/void-particles-prototype.html: the same MODES,
 * PARAMS and TONES, the same frame(). What changed from the prototype: the level comes from real audio (the
 * microphone analyser while listening, the reply's audio while speaking) instead of a sine simulation; the core can
 * dock in a corner (Workspace); the animation pauses while the tab is hidden; the pixel ratio is capped.
 */
export type CoreMode = "off" | "sleep" | "listen" | "think" | "research" | "speak" | "error";
export type CoreTone = "neutro" | "calmo" | "animado" | "serio";
export type CoreDim = "2d" | "3d";
/** Efeitos (Aparência): full motion, slowed (0.35x, no materialization flights), or still (one frame per state). */
export type CoreEffects = "full" | "reduced" | "still";

export const coreModes: Record<CoreMode, { label: string; caption: string }> = {
  off: { label: "Microfone desligado", caption: "Clique no microfone para falar." },
  sleep: { label: "Dormindo", caption: "Diga “VOID” para acordar." },
  listen: { label: "Ouvindo", caption: "Pode falar. Estou ouvindo." },
  think: { label: "Pensando", caption: "Pensando…" },
  research: { label: "Pesquisando", caption: "Buscando nas fontes…" },
  speak: { label: "Falando", caption: "" },
  error: { label: "Sem conexão", caption: "Perdi a conexão. Tentando de novo…" },
};

type Params = { R: number; spread: number; spin: number; bright: number; breathe: number; audio: number; swirl: number; burst: number;
  ripple: number; jitter: number; size: number; dust: number; pull: number };

export const coreParams: Record<CoreMode, Params> = {
  // Microphone off: a small, quieter core turning slowly, neither the sleeping dust nor the listening ring. Discreet but
  // clearly visible on the black screen (0.3.4: at 0.13 it read as "nothing" on the clean screen).
  off: { R: 0.18, spread: 0.035, spin: 0.06, bright: 0.42, breathe: 0.02, audio: 0, swirl: 0, burst: 0, ripple: 0, jitter: 0, size: 1.2, dust: 0, pull: 0 },
  // Asleep, the microphone is open: the dust answers the volume, but only faintly (audio 0.25 of the listening ring).
  sleep: { R: 0.30, spread: 0.05, spin: 0.03, bright: 0.30, breathe: 0.035, audio: 0.25, swirl: 0, burst: 0, ripple: 0, jitter: 0, size: 1.2, dust: 1, pull: 0 },
  listen: { R: 0.31, spread: 0.025, spin: 0.10, bright: 0.95, breathe: 0.008, audio: 1, swirl: 0, burst: 0, ripple: 0, jitter: 0, size: 1.6, dust: 0, pull: 1 },
  think: { R: 0.27, spread: 0.06, spin: 0.85, bright: 0.85, breathe: 0, audio: 0, swirl: 1, burst: 0, ripple: 0, jitter: 0, size: 1.5, dust: 0, pull: 0 },
  research: { R: 0.27, spread: 0.03, spin: 0.22, bright: 0.82, breathe: 0, audio: 0, swirl: 0, burst: 1, ripple: 0, jitter: 0, size: 1.4, dust: 0, pull: 0 },
  speak: { R: 0.31, spread: 0.02, spin: 0.14, bright: 1.0, breathe: 0, audio: 0, swirl: 0, burst: 0, ripple: 1, jitter: 0, size: 1.6, dust: 0, pull: 0 },
  error: { R: 0.30, spread: 0.09, spin: 0.0, bright: 0.6, breathe: 0, audio: 0, swirl: 0, burst: 0, ripple: 0, jitter: 1, size: 1.4, dust: 0, pull: 0 },
};

/** The off state in the docked orb: a thin ring turning slowly (0.4.12, the off core was nearly invisible there). */
export const dockedOff: Params = { ...coreParams.off, R: 0.33, spread: 0.012, bright: 0.85, size: 1.1 };

export const coreTones: Record<CoreTone, { rate: number; amp: number; spin: number }> = {
  neutro: { rate: 1, amp: 1, spin: 1 },
  calmo: { rate: 0.6, amp: 0.75, spin: 0.55 },
  animado: { rate: 1.55, amp: 1.3, spin: 1.7 },
  serio: { rate: 0.85, amp: 0.5, spin: 0.75 },
};

/**
 * Speaking (0.2 fix): the prototype simulated a level that peaked now and then and averaged low; a real voice sits near
 * the top of the meter, which blew the circle up to the edge of the screen. The real level is compressed back into the
 * prototype's range, the wave rings stay close to the circle, and the center keeps only a faint halo.
 */
export const speaking = { ceiling: 0.45, waveAt: 0.28, waveReach: 0.2, halo: 0.018, haloAudio: 0.35 };

/** The meter's 0 to 1 as the speaking core uses it: quiet stays small, loud tops out at the ceiling. */
export function speechLevel(raw: number): number {
  const x = Math.max(0, Math.min(1, raw));
  return speaking.ceiling * x * x;
}

/**
 * Asleep or off the core barely moves (under half a pixel a frame), so it draws 20 times a second instead of 60: an app
 * that stays open all day spends most of it here. Anything that moves (a change of state, the mouse, a flight) is at the
 * screen's own pace. `settle` is how long after the last movement it slows down.
 */
export const resting = { everyMs: 50, settleMs: 3_000 };

export interface CoreInput {
  mode: CoreMode;
  tone: CoreTone;
  dim: CoreDim;
  /** Real audio level, 0 to 1: the microphone while listening, the reply while speaking. */
  level: () => number;
  /** In a corner (Workspace): centered, no mouse. */
  docked: boolean;
  count: number;
  effects?: CoreEffects;
  /** An opaque sheet covers the whole screen (a phone): the core draws nothing until it uncovers or particles fly. */
  covered?: boolean;
  /** Nobody can see the page (the PC app minimized, or behind another window): nothing is drawn, the last image stays. */
  unseen?: boolean;
}

/** A point in CSS pixels of the viewport. */
export interface ViewPoint { x: number; y: number }

/** A shape being drawn by borrowed particles (addendum B): they fly in, hold the shape, and fly back when released. */
export interface Materialization {
  /** Resolves when the shape has closed (every particle landed): the real element may fade in. */
  settled: Promise<void>;
  /** The element is showing: the particles dissolve back into the core. */
  release(): void;
  /** How many particles were lent (0 when the budget was spent or there was no shape). */
  readonly size: number;
}

interface Flight {
  id: number;
  indices: number[];
  targets: ViewPoint[];
  /** Where each particle was when its flight leg started, and its own small delay (an organic cloud, not a block). */
  from: ViewPoint[];
  delays: number[];
  start: number;
  duration: number;
  phase: "in" | "hold" | "out";
  settle: () => void;
  /** Every particle is home again: the flight is dropped after this frame. */
  done?: boolean;
}

interface Particle { a: number; u: number; layer: number; ph: number; el: number; dx: number; dy: number; dv: number; star: boolean; x: number; y: number; tw: number;
  /** The flight that borrowed it (0: home, drawn by the core). */
  fl: number }

export class ParticleEngine {
  private raf = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The last time something moved, on the page clock (resting). */
  private movedAt = 0;
  /** Drawing at the resting pace now. */
  private slow = false;
  private last = 0;
  private t = 0;
  private ta = 0;
  private ps: Particle[] = [];
  private cur: Params;
  private toneCur: { rate: number; amp: number; spin: number };
  private d3: number;
  private cyFrac: number;
  private rot = [0, 0, 0];
  private rot3 = 0;
  private level = 0;
  private kick = 0;
  /** A short shiver of the particles (the clean screen's "asleep, say void"), 1 decaying to 0. */
  private tremor = 0;
  /** How many shivers were asked for, for the browser scenarios. */
  tremors = 0;
  private waves: { t0: number; a: number; inward?: boolean }[] = [];
  private lastWave = 0;
  private mode: CoreMode;
  private mouse = { x: 0, y: 0, on: false, s: 0 };
  private frames = 0;
  private fpsAt = 0;
  /** Frames per second over the last second, for the performance check. */
  fps = 0;
  /** Math.random, or a seeded generator for the screenshot tests (seededRandom). */
  private readonly random: () => number;
  /** Real milliseconds since start (never slowed): the materialization's clock, frozen with the test hook. */
  private clock = 0;
  private flights: Flight[] = [];
  private flightId = 0;
  private swarm: HTMLCanvasElement | null = null;
  private swarmDrawn = false;
  private readonly adaptive: AdaptiveCount;
  private askedCount: number;
  /** Still (Parado): the frames left to draw for the current state, and the state they draw. */
  private stillFrames = 0;
  private stillKey = "";
  /** Particles drawn now (the adaptive count), for the performance check. */
  get count(): number { return this.ps.length; }
  /** Shapes in flight or held, for the browser scenarios. */
  get materializing(): number { return this.flights.length; }

  constructor(private readonly canvas: HTMLCanvasElement, private readonly input: () => CoreInput,
    private readonly options: { reduced: boolean; random?: () => number;
      /** Boot (phase 5): start as the sleeping dust, which condenses into the current state. */
      boot?: boolean; adaptive?: boolean }) {
    this.random = options.random ?? Math.random;
    const first = input();
    this.mode = first.mode;
    this.askedCount = first.count;
    this.adaptive = new AdaptiveCount(first.count);
    // A docked orb (92 px) cannot show the dust condensing: it starts in its state.
    const booting = options.boot && first.effects !== "still" && !options.reduced && first.mode !== "sleep" && !first.docked;
    this.cur = { ...coreParams[booting ? "sleep" : first.mode] };
    this.toneCur = { ...coreTones[first.tone] };
    this.d3 = first.dim === "3d" ? 1 : 0;
    this.cyFrac = first.docked ? 0.5 : 0.4;
  }

  private onMove = (event: PointerEvent) => {
    this.moved();
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.dpr();
    this.mouse.x = (event.clientX - rect.left) * dpr;
    this.mouse.y = (event.clientY - rect.top) * dpr;
    this.mouse.on = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
  };
  private onLeave = () => { this.mouse.on = false; };
  // A hidden tab draws nothing: the loop stops and resumes on return.
  private onVisibility = () => { if (document.hidden) this.pause(); else this.resume(); };

  private dpr() { return Math.min(this.input().docked ? 2 : 1.5, window.devicePixelRatio || 1); }

  /** Shiver once: the particles shake for about half a second, then settle. */
  tremble(): void {
    this.moved();
    this.tremor = 1;
    this.tremors++;
  }

  start(): void {
    window.addEventListener("pointermove", this.onMove);
    document.addEventListener("pointerleave", this.onLeave);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.resume();
  }

  stop(): void {
    this.pause();
    window.removeEventListener("pointermove", this.onMove);
    document.removeEventListener("pointerleave", this.onLeave);
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  private resume() {
    if (this.running || document.hidden || this.input().unseen) return;
    this.last = this.movedAt = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.raf = 0;
    if (this.input().unseen && !this.flights.length) return;
    this.slow = this.isResting(now);
    // A timer between frames, not a skipped requestAnimationFrame: the browser then has nothing to do at all.
    if (this.slow) this.timer = setTimeout(() => { this.timer = undefined; this.raf = requestAnimationFrame(this.tick); }, resting.everyMs - 8);
    else this.raf = requestAnimationFrame(this.tick);
    this.frame(now);
  };

  private isResting(now: number): boolean {
    const { mode } = this.input();
    if (mode !== this.mode || mode !== "sleep" && mode !== "off" || this.flights.length) this.movedAt = now;
    return now - this.movedAt > resting.settleMs;
  }

  /** Something moves: back to the screen's own pace at once. */
  private moved() {
    this.movedAt = performance.now();
    this.slow = false;
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.raf = requestAnimationFrame(this.tick);
  }

  /** The page is seen again, or not (CoreInput.unseen), or its state changed: the next frame does not wait. */
  refresh(): void {
    if (this.manual) return;
    if (this.running) this.moved(); else this.resume();
  }

  private pause() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Running (not paused by a hidden tab). */
  get running(): boolean { return this.raf !== 0 || this.timer !== undefined; }

  /** Grows or shrinks the cloud to n particles, keeping the ones already drawn (the adaptive count never jumps). */
  private seed(n: number) {
    if (n < this.ps.length) { this.ps.length = n; return; }
    const ps: Particle[] = this.ps;
    for (let i = ps.length; i < n; i++) {
      const g = (this.random() + this.random() + this.random() - 1.5) / 1.5;
      ps.push({ a: this.random() * Math.PI * 2, u: g, layer: i % 3, ph: this.random(), el: Math.asin(this.random() * 2 - 1),
        dx: this.random(), dy: this.random(), dv: 0.5 + this.random(), star: this.random() < 0.03, x: Number.NaN, y: Number.NaN, tw: this.random() * 20, fl: 0 });
    }
  }

  /** The canvas over the whole page where borrowed particles fly (pointer-events none, transparent). */
  attachSwarm(canvas: HTMLCanvasElement | null): void {
    this.swarm = canvas;
  }

  /** A reproducible draw for the silhouette sampling (the seeded generator under the test hook). */
  rand(): number { return this.random(); }

  /**
   * Lends particles from the core to draw a shape (viewport CSS pixels): they leave the core, fly with the house curve
   * and hold the shape until release() sends them home. At most 40% of the core flies at once (borrowShare); a shape
   * that finds no budget resolves at once with size 0, and the caller simply shows the element.
   */
  materialize(targets: readonly ViewPoint[], { delay = 0, duration = 560 } = {}): Materialization {
    const free = this.ps.map((p, index) => p.fl ? -1 : index).filter((index) => index >= 0);
    const budget = Math.max(0, Math.floor(this.ps.length * 0.4) - (this.ps.length - free.length));
    const n = Math.min(targets.length, budget, free.length);
    if (!n || !this.swarm || this.input().unseen) return { settled: Promise.resolve(), release: () => {}, size: 0 };
    // A spread of the cloud, not its first n: every layer and brightness lends some.
    for (let i = free.length - 1; i > 0; i--) { const j = Math.floor(this.random() * (i + 1)); [free[i], free[j]] = [free[j]!, free[i]!]; }
    const indices = free.slice(0, n);
    const id = ++this.flightId;
    let settle = () => {};
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    const home = this.homes();
    const flight: Flight = { id, indices, targets: targets.slice(0, n), from: indices.map((index) => home(this.ps[index]!)),
      delays: indices.map(() => delay + this.random() * swarmTiming.scatter), start: this.clock, duration, phase: "in", settle };
    for (const index of indices) this.ps[index]!.fl = id;
    this.flights.push(flight);
    this.refresh();
    return { settled, size: n, release: () => this.sendHome(flight) };
  }

  /**
   * The inverse (closing): particles appear on the shape and fly back into the core. The element is already gone.
   */
  dematerialize(targets: readonly ViewPoint[]): void {
    const shape = this.materialize(targets, { duration: 1 });
    if (!shape.size) return;
    const flight = this.flights[this.flights.length - 1]!;
    flight.from = flight.targets.slice();
    flight.delays = flight.delays.map(() => this.random() * swarmTiming.scatter);
    this.sendHome(flight);
  }

  /** Driven by the test hook: frames come from step(), never from requestAnimationFrame. */
  private manual = false;
  useManualClock(): void { this.manual = true; }

  private sendHome(flight: Flight) {
    if (flight.phase === "out" || !this.flights.includes(flight)) return;
    // From wherever each particle is now (still flying in, or holding the shape).
    flight.from = flight.indices.map((_, i) => this.flightPoint(flight, i));
    flight.delays = flight.delays.map(() => this.random() * swarmTiming.scatter * 0.6);
    flight.phase = "out";
    flight.start = this.clock;
    flight.duration = swarmTiming.back;
    flight.settle();
  }

  /** Where a home particle shows on the page (the core's canvas may be the small orb in a corner). */
  private homes(): (p: Particle) => ViewPoint {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = this.dpr();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height * this.cyFrac;
    return (p) => Number.isNaN(p.x) ? { x: cx, y: cy } : { x: rect.left + p.x / dpr, y: rect.top + p.y / dpr };
  }

  private flightPoint(flight: Flight, i: number, home?: ViewPoint): ViewPoint {
    const from = flight.from[i]!;
    const to = flight.phase === "out" ? home ?? from : flight.targets[i]!;
    if (flight.phase === "hold") {
      const shimmer = 0.6 * Math.sin(this.clock / 180 + i);
      return { x: to.x + shimmer, y: to.y + shimmer * 0.5 };
    }
    const progress = houseEase(Math.max(0, Math.min(1, (this.clock - flight.start - flight.delays[i]!) / flight.duration)));
    // A slight arc, so the cloud sweeps instead of sliding in straight lines.
    const bend = Math.sin(Math.PI * progress) * 0.08;
    const dx = to.x - from.x, dy = to.y - from.y;
    return { x: from.x + dx * progress - dy * bend, y: from.y + dy * progress + dx * bend };
  }

  /** Advances the flights and draws them on the page canvas; returns home the particles that arrived. */
  private drawFlights(alphaOf: (p: Particle) => number, size: number) {
    const swarm = this.swarm;
    if (!swarm) return;
    if (!this.flights.length) {
      if (this.swarmDrawn) { swarm.getContext("2d")?.clearRect(0, 0, swarm.width, swarm.height); this.swarmDrawn = false; }
      return;
    }
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const w = Math.round(swarm.clientWidth * dpr), h = Math.round(swarm.clientHeight * dpr);
    if (!w || !h) return;
    if (swarm.width !== w || swarm.height !== h) { swarm.width = w; swarm.height = h; }
    const ctx = swarm.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    this.swarmDrawn = true;
    const home = this.homes();
    for (const flight of this.flights) {
      const elapsed = this.clock - flight.start;
      const last = Math.max(...flight.delays) + flight.duration;
      if (flight.phase === "in" && elapsed >= last) { flight.phase = "hold"; flight.settle(); }
      flight.indices.forEach((index, i) => {
        const p = this.ps[index];
        if (!p) return;
        const at = this.flightPoint(flight, i, flight.phase === "out" ? home(p) : undefined);
        // Brighter on the shape than in the cloud; a particle on its way home fades back to the core's level.
        const leg = Math.max(0, Math.min(1, (elapsed - flight.delays[i]!) / flight.duration));
        const lift = flight.phase === "out" ? 1 - leg * 0.55 : flight.phase === "hold" ? 1 : 0.55 + leg * 0.45;
        // On the shape a particle is a clear dot whatever the core's state (a dim, sleeping core still draws a legible
        // outline); in flight and on the way home it is closer to the core's own brightness.
        const alpha = Math.min(1, (0.55 + 0.45 * p.ph) * Math.max(0.6, alphaOf(p)) * lift + 0.15);
        ctx.fillStyle = ink(alpha.toFixed(3));
        const s = size * dpr * (1 + 0.6 * p.ph) * (flight.phase === "hold" ? 1.15 : 1);
        ctx.fillRect(at.x * dpr - s / 2, at.y * dpr - s / 2, s, s);
      });
      if (flight.phase === "out" && elapsed >= last) {
        for (const index of flight.indices) { const p = this.ps[index]; if (p && p.fl === flight.id) p.fl = 0; }
        flight.done = true;
      }
    }
    this.flights = this.flights.filter((flight) => !flight.done);
    ctx.globalCompositeOperation = "source-over";
  }

  frame(now: number): void {
    const canvas = this.canvas;
    const input = this.input();
    // A frame's timestamp may come before the time read when the loop resumed: time never runs backwards here,
    // which would push the parameters past their targets (down to a negative radius).
    const frameMs = Math.max(0, Math.min(100, now - this.last));
    let dt = Math.min(0.05, frameMs / 1000);
    this.clock += dt * 1000;
    this.last = now;
    this.frames++;
    if (now - this.fpsAt >= 1000) {
      this.fps = Math.round(this.frames * 1000 / (now - this.fpsAt || 1));
      this.frames = 0;
      this.fpsAt = now;
      // The adaptive count (phase 5): only on the real clock, and never while particles are lent out.
      if (this.options.adaptive && !this.manual && this.fps > 0 && !this.slow) this.adaptive.sample(this.fps);
    }
    if (input.count !== this.askedCount) { this.askedCount = input.count; this.adaptive.reset(input.count); }
    const effects = input.effects ?? "full";
    const still = effects === "still";
    const speed = still ? 0 : this.options.reduced || effects === "reduced" ? 0.35 : 1;
    dt *= speed;
    this.t += dt;
    const t = this.t;
    const count = Math.max(100, Math.min(6000, Math.min(input.count, this.adaptive.count)));
    if (this.ps.length !== count && !this.flights.length) this.seed(count);
    // Covered by an opaque sheet: nothing to draw unless particles are flying over it.
    if (input.covered && !this.flights.length) return;
    // Still: one image per state. A change of state, tone, shape or size draws a few frames (the trail needs them to
    // settle), then nothing moves until the next change.
    if (still) {
      const key = [input.mode, input.tone, input.dim, input.docked, canvas.clientWidth, canvas.clientHeight, this.ps.length].join(":");
      if (key !== this.stillKey) { this.stillKey = key; this.stillFrames = 24; }
      if (this.stillFrames <= 0 && !this.flights.length) return;
      this.stillFrames--;
    } else this.stillKey = "";

    const dpr = this.dpr();
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw || !ch) return;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (input.mode !== this.mode) {
      this.mode = input.mode;
      if (input.mode !== "sleep" && input.mode !== "off") this.kick = 1;
    }
    // Docked (92 px in the Workspace corner, 40 px on a phone), the off core's small quiet ring shrinks to a few dim
    // pixels. There it becomes a thin ring, wider and brighter, still turning slowly: discreet but clearly visible.
    const target = input.docked && this.mode === "off" ? dockedOff : coreParams[this.mode];
    const slow = Math.max(speed, 0.01);
    // Still jumps straight to the state's shape; otherwise the parameters ease toward it.
    const k = still ? 1 : 1 - Math.exp(-dt * 2.6 / slow);
    // The dust settles slowly on the full screen; in the docked orb it would leave a dim smudge for seconds.
    const kd = still || input.docked ? k : 1 - Math.exp(-dt * 1.3 / slow);
    for (const key of Object.keys(target) as (keyof Params)[]) this.cur[key] += (target[key] - this.cur[key]) * (key === "dust" ? kd : k);
    const cur = this.cur;
    this.d3 += ((input.dim === "3d" ? 1 : 0) - this.d3) * kd;
    const d3 = this.d3;
    this.cyFrac += ((input.docked ? 0.5 : 0.4) - this.cyFrac) * k;
    this.kick *= Math.exp(-dt * 3.2);
    this.tremor = this.tremor > 0.01 ? this.tremor * Math.exp(-dt * 5) : 0;

    const tone = coreTones[input.tone];
    for (const key of ["rate", "amp", "spin"] as const) this.toneCur[key] += (tone[key] - this.toneCur[key]) * k;
    const tc = this.toneCur;
    this.ta += dt * tc.rate;
    const ta = this.ta;

    // The real level, only where the prototype simulated one: listening and speaking.
    const heard = !still && (this.mode === "listen" || this.mode === "speak" || this.mode === "sleep") ? Math.max(0, Math.min(1, input.level())) : 0;
    const raw = this.mode === "speak" ? speechLevel(heard) : this.mode === "sleep" ? heard * 0.3 : heard;
    this.level += (raw * tc.amp - this.level) * (1 - Math.exp(-dt * 14));
    const lev = this.level;

    const dirs = [1, 1 - 3.2 * cur.swirl, 1 + 0.9 * cur.swirl];
    for (let l = 0; l < 3; l++) this.rot[l]! += dt * cur.spin * tc.spin * dirs[l]! * (1 + l * 0.18);
    this.rot3 += dt * (0.22 + cur.spin * 0.45) * tc.spin;

    const w = canvas.width, h = canvas.height;
    const cx = w / 2, cy = h * this.cyFrac;
    const base = Math.min(w, h) * cur.R;

    if (this.mode === "speak" && lev > speaking.waveAt && t - this.lastWave > 0.32) { this.waves.push({ t0: t, a: Math.min(1, lev) }); this.lastWave = t; }
    if (this.mode === "listen" && lev > 0.55 && t - this.lastWave > 0.5) { this.waves.push({ t0: t, a: Math.min(1, lev) * 0.7, inward: true }); this.lastWave = t; }
    this.waves = this.waves.filter((wave) => t - wave.t0 < 1.4);

    const m = this.mouse;
    m.s += ((m.on && !input.docked ? 1 : 0) - m.s) * (1 - Math.exp(-dt * 6));
    const mRad = 110 * dpr;

    ctx.globalCompositeOperation = "source-over";
    // The trail fades by time, not by frame: the same light at 20 frames a second as at 60.
    const fade = this.slow && !still ? 1 - 0.76 ** Math.max(1, frameMs * 0.06) : 0.24;
    const light = fade / 0.24;
    ctx.fillStyle = shade(fade);
    ctx.fillRect(0, 0, w, h);

    // The trail fade accumulates this gradient several times over, so speaking uses a much lower alpha.
    const talking = this.mode === "speak";
    const glowA = (talking ? speaking.halo : 0.05) * cur.bright * (1 - cur.dust * 0.8)
      * (1 + lev * (talking ? speaking.haloAudio : 0.8) + this.kick * 0.8);
    if (glowA > 0.003) {
      const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, base * 1.25);
      gradient.addColorStop(0, ink((glowA * light).toFixed(3)));
      gradient.addColorStop(1, ink(0));
      ctx.fillStyle = gradient;
      ctx.fillRect(cx - base * 1.3, cy - base * 1.3, base * 2.6, base * 2.6);
    }

    ctx.lineWidth = 1 * dpr;
    for (const wave of this.waves) {
      const age = (t - wave.t0) / 1.4;
      const rr = wave.inward ? base * (1.55 - age * 0.5) : base * (1.04 + age * speaking.waveReach);
      const a = 0.22 * wave.a * (1 - age) * (1 - age);
      if (a < 0.005) continue;
      ctx.strokeStyle = ink(a.toFixed(3));
      ctx.beginPath();
      if (d3 > 0.02) ctx.ellipse(cx, cy, rr, rr * (1 - 0.18 * d3), 0, 0, Math.PI * 2);
      else ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalCompositeOperation = "lighter";
    const follow = still ? 1 : 1 - Math.exp(-dt * 9 / slow);
    const breathe = cur.breathe * Math.sin(t * 1.6);
    const size = cur.size * dpr;
    const dust = cur.dust;
    const ry = this.rot3, cry = Math.cos(ry), sry = Math.sin(ry);
    const rx = (0.42 + 0.12 * Math.sin(t * 0.27)) * d3, crx = Math.cos(rx), srx = Math.sin(rx);
    const P = base * 3.4;
    const pullPhase = t * 1.1;

    // One color for all and each one's light in globalAlpha: a color text per particle cost as much as the rest of the frame.
    ctx.fillStyle = ink(1);
    for (const p of this.ps) {
      let ang = p.a + this.rot[p.layer]!;
      let r = base * (1 + cur.spread * p.u + breathe);
      if (cur.swirl > 0.001) r *= 1 - cur.swirl * (0.22 + 0.2 * Math.sin(p.a * 3 + t * 2.2 + p.layer * 2.1));
      if (cur.audio > 0.001) r += base * cur.audio * lev * 0.2 * (0.45 + 0.55 * Math.sin(p.a * 5 + ta * 6 + p.ph * 6));
      if (cur.pull > 0.001) r *= 1 - cur.pull * 0.035 * Math.max(0, Math.sin(pullPhase - p.ph * 3));
      if (cur.ripple > 0.001) r += base * cur.ripple * lev * (0.07 + 0.13 * Math.sin(p.a * 6 - ta * 7));
      if (this.kick > 0.01) r *= 1 + this.kick * 0.24 * (0.4 + 0.6 * p.ph);
      let glow = 1;
      if (cur.burst > 0.001) {
        const wave = Math.max(0, Math.sin(t * 1.35 - p.ph * Math.PI * 2));
        const out = wave * wave * wave;
        r *= 1 + cur.burst * 0.6 * out;
        glow = 1 - cur.burst * 0.45 * out;
      }
      if (cur.jitter > 0.001 && !still) {
        r += base * cur.jitter * 0.1 * (this.random() - 0.5) * 2;
        ang += cur.jitter * 0.06 * (this.random() - 0.5);
      }
      const elev = p.el * d3;
      const ce = Math.cos(elev), se = Math.sin(elev);
      let X = r * ce * Math.cos(ang), Y = r * ce * Math.sin(ang), Z = r * se;
      let depth = 0.5, f = 1;
      if (d3 > 0.001) {
        const rya = ry * d3, cy3 = d3 >= 0.999 ? cry : Math.cos(rya), sy3 = d3 >= 0.999 ? sry : Math.sin(rya);
        const x1 = X * cy3 + Z * sy3;
        const z1 = -X * sy3 + Z * cy3;
        const y2 = Y * crx - z1 * srx;
        const z2 = Y * srx + z1 * crx;
        X = x1; Y = y2; Z = z2;
        f = P / (P - Z);
        depth = (Z / (r || 1) + 1) / 2;
      }
      let tx = cx + X * f;
      let ty = cy + Y * f;
      if (dust > 0.002) {
        const ox = (p.dx + 0.03 * Math.sin(t * 0.13 * p.dv + p.tw)) * w;
        const oy = (p.dy + 0.03 * Math.cos(t * 0.11 * p.dv + p.tw * 1.3)) * h;
        let mix = (1 - dust) * 1.5 - p.ph * 0.5;
        mix = mix < 0 ? 0 : mix > 1 ? 1 : mix;
        mix = mix * mix * (3 - 2 * mix);
        tx = ox + (tx - ox) * mix;
        ty = oy + (ty - oy) * mix;
      }
      if (this.tremor) {
        const amp = 7 * dpr * this.tremor;
        tx += amp * Math.sin(t * 61 + p.tw * 7);
        ty += amp * Math.cos(t * 53 + p.ph * 11);
      }
      if (m.s > 0.01) {
        const ddx = tx - m.x, ddy = ty - m.y;
        const d = Math.sqrt(ddx * ddx + ddy * ddy);
        if (d < mRad && d > 0.001) {
          const fm = 1 - d / mRad;
          const push = fm * fm * mRad * 0.55 * m.s;
          tx += (ddx / d) * push;
          ty += (ddy / d) * push;
        }
      }
      if (Number.isNaN(p.x)) { p.x = tx; p.y = ty; }
      p.x += (tx - p.x) * follow;
      p.y += (ty - p.y) * follow;
      let alpha = cur.bright * (0.35 + 0.65 * p.ph) * (0.72 + 0.28 * Math.sin(t * 2 + p.tw)) * glow;
      if (d3 > 0.001) alpha *= 1 - d3 * 0.7 * (1 - depth);
      if (dust > 0.002) alpha *= 1 - dust * 0.35;
      if (cur.jitter > 0.001) alpha *= 1 - cur.jitter * 0.45 * this.random();
      if (p.star) alpha = Math.min(1, alpha * 1.6 + 0.15 * (0.5 + 0.5 * Math.sin(t * 3 + p.tw)));
      alpha *= 0.82 * light;
      if (alpha <= 0.01 || p.fl) continue;
      ctx.globalAlpha = Math.min(1, alpha);
      let s = size * (0.6 + 0.6 * p.ph) * (d3 > 0.001 ? (0.55 + 0.6 * depth) * f : 1);
      if (p.star) s *= 1.9;
      ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    this.drawFlights((p) => cur.bright * (0.35 + 0.65 * p.ph), Math.max(1.6, cur.size));
  }
}

/**
 * A seeded generator (mulberry32) for the screenshot tests: with the same seed and the same frame times, the core draws
 * the same pixels. Never used outside the test hook of void-core.tsx.
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** The short wake and sleep sounds of the prototype (Web Audio, no files): two notes up, two notes down. */
export function chime(context: AudioContext, up: boolean): void {
  if (typeof context.createGain !== "function" || typeof context.createOscillator !== "function") return;
  const t0 = context.currentTime + 0.02;
  const master = context.createGain();
  master.gain.value = 0.35;
  master.connect(context.destination);
  const notes = up ? [523.25, 783.99] : [392.0, 261.63];
  notes.forEach((frequency, index) => {
    const start = t0 + index * 0.11;
    for (const [freq, peak, type] of [[frequency, 0.22, "sine"], [frequency / 2, 0.08, "triangle"]] as const) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + (up ? 0.7 : 0.95));
      osc.connect(gain);
      gain.connect(master);
      osc.start(start);
      osc.stop(start + 1.1);
    }
  });
}

/**
 * The particle core of Focus (0.2), reimplemented from docs/design/void-particles-prototype.html: the same MODES,
 * PARAMS and TONES, the same frame(). What changed from the prototype: the level comes from real audio (the
 * microphone analyser while listening, the reply's audio while speaking) instead of a sine simulation; the core can
 * dock in a corner (Workspace); the animation pauses while the tab is hidden; the pixel ratio is capped.
 */
export type CoreMode = "off" | "sleep" | "listen" | "think" | "research" | "speak" | "error";
export type CoreTone = "neutro" | "calmo" | "animado" | "serio";
export type CoreDim = "2d" | "3d";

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

export interface CoreInput {
  mode: CoreMode;
  tone: CoreTone;
  dim: CoreDim;
  /** Real audio level, 0 to 1: the microphone while listening, the reply while speaking. */
  level: () => number;
  /** In a corner (Workspace): centered, no mouse. */
  docked: boolean;
  count: number;
}

interface Particle { a: number; u: number; layer: number; ph: number; el: number; dx: number; dy: number; dv: number; star: boolean; x: number; y: number; tw: number }

export class ParticleEngine {
  private raf = 0;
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

  constructor(private readonly canvas: HTMLCanvasElement, private readonly input: () => CoreInput,
    private readonly options: { reduced: boolean; onMode?: (from: CoreMode, to: CoreMode) => void; random?: () => number }) {
    this.random = options.random ?? Math.random;
    const first = input();
    this.mode = first.mode;
    this.cur = { ...coreParams[first.mode] };
    this.toneCur = { ...coreTones[first.tone] };
    this.d3 = first.dim === "3d" ? 1 : 0;
    this.cyFrac = first.docked ? 0.5 : 0.4;
  }

  private onMove = (event: PointerEvent) => {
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
    if (this.raf || document.hidden) return;
    this.last = performance.now();
    const tick = (now: number) => { this.raf = requestAnimationFrame(tick); this.frame(now); };
    this.raf = requestAnimationFrame(tick);
  }

  private pause() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Running (not paused by a hidden tab). */
  get running(): boolean { return this.raf !== 0; }

  private seed(n: number) {
    const ps: Particle[] = [];
    for (let i = 0; i < n; i++) {
      const g = (this.random() + this.random() + this.random() - 1.5) / 1.5;
      ps.push({ a: this.random() * Math.PI * 2, u: g, layer: i % 3, ph: this.random(), el: Math.asin(this.random() * 2 - 1),
        dx: this.random(), dy: this.random(), dv: 0.5 + this.random(), star: this.random() < 0.03, x: Number.NaN, y: Number.NaN, tw: this.random() * 20 });
    }
    this.ps = ps;
  }

  frame(now: number): void {
    const canvas = this.canvas;
    const input = this.input();
    // A frame's timestamp may come before the time read when the loop resumed: time never runs backwards here,
    // which would push the parameters past their targets (down to a negative radius).
    let dt = Math.max(0, Math.min(0.05, (now - this.last) / 1000));
    this.last = now;
    this.frames++;
    if (now - this.fpsAt >= 1000) { this.fps = Math.round(this.frames * 1000 / (now - this.fpsAt || 1)); this.frames = 0; this.fpsAt = now; }
    const speed = this.options.reduced ? 0.35 : 1;
    dt *= speed;
    this.t += dt;
    const t = this.t;
    const count = Math.max(100, Math.min(6000, input.count));
    if (this.ps.length !== count) this.seed(count);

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
      const from = this.mode;
      this.mode = input.mode;
      if (input.mode !== "sleep" && input.mode !== "off") this.kick = 1;
      // A sound that fails (no Web Audio, a partial implementation) never stops the animation.
      try { this.options.onMode?.(from, input.mode); } catch { /* Silent. */ }
    }
    const target = coreParams[this.mode];
    const slow = Math.max(speed, 0.01);
    const k = 1 - Math.exp(-dt * 2.6 / slow);
    const kd = 1 - Math.exp(-dt * 1.3 / slow);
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
    const heard = this.mode === "listen" || this.mode === "speak" || this.mode === "sleep" ? Math.max(0, Math.min(1, input.level())) : 0;
    const raw = this.mode === "speak" ? speechLevel(heard) : this.mode === "sleep" ? heard * 0.3 : heard;
    this.level += (raw * tc.amp - this.level) * (1 - Math.exp(-dt * 14));
    const lev = this.level;

    const dirs = [1, 1 - 3.2 * cur.swirl, 1 + 0.9 * cur.swirl];
    for (let l = 0; l < 3; l++) this.rot[l]! += dt * cur.spin * tc.spin * dirs[l]! * (1 + l * 0.18);
    this.rot3 += dt * (0.22 + cur.spin * 0.45) * tc.spin;

    const w = canvas.width, h = canvas.height;
    const cx = w / 2, cy = h * this.cyFrac;
    const base = Math.min(w, h) * cur.R;
    const [cr, cg, cb] = [255, 255, 255];

    if (this.mode === "speak" && lev > speaking.waveAt && t - this.lastWave > 0.32) { this.waves.push({ t0: t, a: Math.min(1, lev) }); this.lastWave = t; }
    if (this.mode === "listen" && lev > 0.55 && t - this.lastWave > 0.5) { this.waves.push({ t0: t, a: Math.min(1, lev) * 0.7, inward: true }); this.lastWave = t; }
    this.waves = this.waves.filter((wave) => t - wave.t0 < 1.4);

    const m = this.mouse;
    m.s += ((m.on && !input.docked ? 1 : 0) - m.s) * (1 - Math.exp(-dt * 6));
    const mRad = 110 * dpr;

    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "rgba(0,0,0,0.24)";
    ctx.fillRect(0, 0, w, h);

    // The trail fade accumulates this gradient several times over, so speaking uses a much lower alpha.
    const talking = this.mode === "speak";
    const glowA = (talking ? speaking.halo : 0.05) * cur.bright * (1 - cur.dust * 0.8)
      * (1 + lev * (talking ? speaking.haloAudio : 0.8) + this.kick * 0.8);
    if (glowA > 0.003) {
      const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, base * 1.25);
      gradient.addColorStop(0, `rgba(${cr},${cg},${cb},${glowA.toFixed(3)})`);
      gradient.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      ctx.fillStyle = gradient;
      ctx.fillRect(cx - base * 1.3, cy - base * 1.3, base * 2.6, base * 2.6);
    }

    ctx.lineWidth = 1 * dpr;
    for (const wave of this.waves) {
      const age = (t - wave.t0) / 1.4;
      const rr = wave.inward ? base * (1.55 - age * 0.5) : base * (1.04 + age * speaking.waveReach);
      const a = 0.22 * wave.a * (1 - age) * (1 - age);
      if (a < 0.005) continue;
      ctx.strokeStyle = `rgba(${cr},${cg},${cb},${a.toFixed(3)})`;
      ctx.beginPath();
      if (d3 > 0.02) ctx.ellipse(cx, cy, rr, rr * (1 - 0.18 * d3), 0, 0, Math.PI * 2);
      else ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalCompositeOperation = "lighter";
    const follow = 1 - Math.exp(-dt * 9 / slow);
    const breathe = cur.breathe * Math.sin(t * 1.6);
    const size = cur.size * dpr;
    const dust = cur.dust;
    const ry = this.rot3, cry = Math.cos(ry), sry = Math.sin(ry);
    const rx = (0.42 + 0.12 * Math.sin(t * 0.27)) * d3, crx = Math.cos(rx), srx = Math.sin(rx);
    const P = base * 3.4;
    const pullPhase = t * 1.1;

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
      if (cur.jitter > 0.001) {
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
      alpha *= 0.82;
      if (alpha <= 0.01) continue;
      ctx.fillStyle = `rgba(${cr},${cg},${cb},${Math.min(1, alpha).toFixed(3)})`;
      let s = size * (0.6 + 0.6 * p.ph) * (d3 > 0.001 ? (0.55 + 0.6 * depth) * f : 1);
      if (p.star) s *= 1.9;
      ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
    }
    ctx.globalCompositeOperation = "source-over";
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

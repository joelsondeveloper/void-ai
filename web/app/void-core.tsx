"use client";

import { useEffect, useRef } from "react";
import { audioEngine } from "./audio-engine";
import { setSwarmEngine } from "./materialize";
import { chime, coreModes, ParticleEngine, seededRandom, type CoreDim, type CoreEffects, type CoreMode, type CoreTone } from "./particle-core";

/**
 * The screenshot hook (tests only): a browser test that defines `window.__VOID_CORE_TEST__ = { seed }` before the page
 * loads gets a core drawn from a seeded generator, with its clock stopped. Nothing moves until the test calls
 * `window.__voidCore.step(frames)`, which draws that many frames of 1/60 s: the same seed and steps give the same pixels.
 */
interface CoreTestHook { seed: number }
declare global {
  interface Window { __VOID_CORE_TEST__?: CoreTestHook; __voidCore?: { step: (frames?: number) => void; materializing: () => number } }
}

export interface VoidCoreProps {
  mode: CoreMode;
  tone: CoreTone;
  dim: CoreDim;
  /** Workspace: the core shrinks into a small orb in the corner and keeps showing the state. */
  docked: boolean;
  /** The real audio level, 0 to 1 (microphone while listening, the reply while speaking). */
  level: () => number;
  /** Short wake and sleep sounds (Web Audio). */
  sound: boolean;
  /** The orb was clicked (Workspace): back to Focus. */
  onUndock: () => void;
  /** Each increase makes the particles shiver once (the clean screen's feedback). */
  tremor?: number;
  count?: number;
  /** Efeitos (Aparência): full, reduced (0.35x) or still (one frame per state). */
  effects?: CoreEffects;
  /** An opaque sheet covers the whole screen (a phone): the core rests unless particles are flying. */
  covered?: boolean;
  /** Nobody can see the page (the PC app minimized, or behind another window): nothing is drawn. */
  unseen?: boolean;
  /** Boot (phase 5): the sleeping dust condenses into the current state when the core mounts (login, reload). */
  boot?: boolean;
}

/**
 * The particle core (docs/design/void-particles-prototype.html). One instance for the whole page, so the particles
 * carry over between Focus and Workspace: it grows to fill Focus and shrinks into a corner orb in Workspace.
 */
export function VoidCore({ mode, tone, dim, docked, level, sound, onUndock, tremor = 0, count = 1600, effects = "full", covered = false,
  unseen = false, boot = false }: VoidCoreProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const swarm = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ParticleEngine | null>(null);
  const shown = useRef(tremor);
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ mode, tone, dim, docked, level, sound, count, effects, covered, unseen });
  latest.current = { mode, tone, dim, docked, level, sound, count, effects, covered, unseen };
  const booting = useRef(boot);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Sounds need a gesture first: the context is created on the first click or key and reused.
    const unlock = () => {
      try { audioEngine.unlock(); }
      catch { /* No Web Audio: silent. */ }
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    const hook = window.__VOID_CORE_TEST__;
    const engine = new ParticleEngine(element, () => latest.current, { reduced, boot: booting.current, adaptive: !hook,
      ...(hook ? { random: seededRandom(hook.seed) } : {}) });
    engineRef.current = engine;
    engine.attachSwarm(swarm.current);
    setSwarmEngine(engine);
    if (hook) {
      let now = 0;
      engine.useManualClock();
      window.__voidCore = { step: (frames = 1) => { for (let i = 0; i < frames; i++) engine.frame(now += 1000 / 60); },
        materializing: () => engine.materializing };
    } else engine.start();
    // For the browser scenarios and the performance check: the frame rate and whether the loop runs.
    const report = setInterval(() => {
      if (!host.current) return;
      host.current.dataset.fps = String(engine.fps);
      host.current.dataset.running = engine.running ? "true" : "false";
      host.current.dataset.tremors = String(engine.tremors);
      host.current.dataset.count = String(engine.count);
    }, 500);
    return () => {
      clearInterval(report);
      engine.stop();
      engine.attachSwarm(null);
      setSwarmEngine(null);
      engineRef.current = null;
      if (hook) delete window.__voidCore;
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
    };
  }, []);

  // The wake and sleep sounds follow the state, not the drawing: in the PC app's tray the page is hidden and draws nothing.
  const heard = useRef(mode);
  useEffect(() => {
    const from = heard.current;
    heard.current = mode;
    const audio = latest.current.sound ? audioEngine.running : undefined;
    if (!audio) return;
    // Resting is asleep or off: waking from either chimes up, going back to either chimes down.
    const resting = (state: CoreMode) => state === "sleep" || state === "off";
    // A sound that fails (a partial Web Audio) never breaks the page.
    try { if (resting(from) !== resting(mode)) chime(audio, resting(from)); } catch { /* Silent. */ }
  }, [mode]);

  // A core at its resting pace, or stopped because nobody saw it, answers a change at once.
  useEffect(() => { engineRef.current?.refresh(); }, [mode, tone, dim, docked, effects, covered, unseen]);

  useEffect(() => {
    if (tremor > shown.current) engineRef.current?.tremble();
    shown.current = tremor;
  }, [tremor]);

  return <><div ref={host} className="void-core" data-mode={mode} data-tone={tone} data-dim={dim} data-docked={docked ? "true" : "false"}
    data-effects={effects}>
    <canvas ref={canvas} aria-hidden="true"/>
    {docked && <button type="button" className="core-orb" onClick={onUndock}
      aria-label={"VOID · " + coreModes[mode].label + ". Voltar ao modo foco"} title={"VOID · " + coreModes[mode].label}/>}
  </div>
  {/* Where borrowed particles fly (materialization): over the windows, transparent, never in the way of a click. */}
  <canvas ref={swarm} className="void-swarm" aria-hidden="true"/></>;
}

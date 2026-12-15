"use client";

import { useEffect, useRef } from "react";
import { audioEngine } from "./audio-engine";
import { chime, coreModes, ParticleEngine, seededRandom, type CoreDim, type CoreMode, type CoreTone } from "./particle-core";

/**
 * The screenshot hook (tests only): a browser test that defines `window.__VOID_CORE_TEST__ = { seed }` before the page
 * loads gets a core drawn from a seeded generator, with its clock stopped. Nothing moves until the test calls
 * `window.__voidCore.step(frames)`, which draws that many frames of 1/60 s: the same seed and steps give the same pixels.
 */
interface CoreTestHook { seed: number }
declare global {
  interface Window { __VOID_CORE_TEST__?: CoreTestHook; __voidCore?: { step: (frames?: number) => void } }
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
}

/**
 * The particle core (docs/design/void-particles-prototype.html). One instance for the whole page, so the particles
 * carry over between Focus and Workspace: it grows to fill Focus and shrinks into a corner orb in Workspace.
 */
export function VoidCore({ mode, tone, dim, docked, level, sound, onUndock, tremor = 0, count = 1600 }: VoidCoreProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<ParticleEngine | null>(null);
  const shown = useRef(tremor);
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ mode, tone, dim, docked, level, sound, count });
  latest.current = { mode, tone, dim, docked, level, sound, count };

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
    const engine = new ParticleEngine(element, () => latest.current, { reduced, ...(hook ? { random: seededRandom(hook.seed) } : {}), onMode: (from, to) => {
      const audio = latest.current.sound ? audioEngine.running : undefined;
      if (!audio) return;
      // Resting is asleep or off: waking from either chimes up, going back to either chimes down.
      const resting = (mode: CoreMode) => mode === "sleep" || mode === "off";
      if (resting(from) && !resting(to)) chime(audio, true);
      else if (!resting(from) && resting(to)) chime(audio, false);
    } });
    engineRef.current = engine;
    if (hook) {
      let now = 0;
      window.__voidCore = { step: (frames = 1) => { for (let i = 0; i < frames; i++) engine.frame(now += 1000 / 60); } };
    } else engine.start();
    // For the browser scenarios and the performance check: the frame rate and whether the loop runs.
    const report = setInterval(() => {
      if (!host.current) return;
      host.current.dataset.fps = String(engine.fps);
      host.current.dataset.running = engine.running ? "true" : "false";
      host.current.dataset.tremors = String(engine.tremors);
    }, 500);
    return () => {
      clearInterval(report);
      engine.stop();
      engineRef.current = null;
      if (hook) delete window.__voidCore;
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
    };
  }, []);

  useEffect(() => {
    if (tremor > shown.current) engineRef.current?.tremble();
    shown.current = tremor;
  }, [tremor]);

  return <div ref={host} className="void-core" data-mode={mode} data-tone={tone} data-dim={dim} data-docked={docked ? "true" : "false"}>
    <canvas ref={canvas} aria-hidden="true"/>
    {docked && <button type="button" className="core-orb" onClick={onUndock}
      aria-label={"VOID · " + coreModes[mode].label + ". Voltar ao modo foco"} title={"VOID · " + coreModes[mode].label}/>}
  </div>;
}

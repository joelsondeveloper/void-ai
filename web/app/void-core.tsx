"use client";

import { useEffect, useRef } from "react";
import { chime, coreModes, ParticleEngine, type CoreDim, type CoreMode, type CoreTone } from "./particle-core";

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
  count?: number;
}

/**
 * The particle core (docs/design/void-particles-prototype.html). One instance for the whole page, so the particles
 * carry over between Focus and Workspace: it grows to fill Focus and shrinks into a corner orb in Workspace.
 */
export function VoidCore({ mode, tone, dim, docked, level, sound, onUndock, count = 1600 }: VoidCoreProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ mode, tone, dim, docked, level, sound, count });
  latest.current = { mode, tone, dim, docked, level, sound, count };
  const audio = useRef<AudioContext | null>(null);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Sounds need a gesture first: the context is created on the first click or key and reused.
    const unlock = () => {
      try { audio.current ??= new AudioContext(); if (audio.current.state === "suspended") void audio.current.resume().catch(() => {}); }
      catch { /* No Web Audio: silent. */ }
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    const engine = new ParticleEngine(element, () => latest.current, { reduced, onMode: (from, to) => {
      if (!latest.current.sound || !audio.current || audio.current.state !== "running") return;
      if (from === "sleep" && to !== "sleep") chime(audio.current, true);
      else if (from !== "sleep" && to === "sleep") chime(audio.current, false);
    } });
    engine.start();
    // For the browser scenarios and the performance check: the frame rate and whether the loop runs.
    const report = setInterval(() => {
      if (!host.current) return;
      host.current.dataset.fps = String(engine.fps);
      host.current.dataset.running = engine.running ? "true" : "false";
    }, 500);
    return () => {
      clearInterval(report);
      engine.stop();
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
    };
  }, []);

  return <div ref={host} className="void-core" data-mode={mode} data-tone={tone} data-dim={dim} data-docked={docked ? "true" : "false"}>
    <canvas ref={canvas} aria-hidden="true"/>
    {docked && <button type="button" className="core-orb" onClick={onUndock}
      aria-label={"VOID · " + coreModes[mode].label + ". Voltar ao modo foco"} title={"VOID · " + coreModes[mode].label}/>}
  </div>;
}

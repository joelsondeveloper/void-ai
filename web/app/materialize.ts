"use client";

import { useLayoutEffect, type RefObject } from "react";
import { collectSilhouette, outline, sampleSilhouette, type Silhouette } from "./hud/silhouette";
import type { ParticleEngine } from "./particle-core";
import { cascadeDelay, flightDuration, particlesFor } from "./swarm";

/**
 * The particle materialization on the host side (phase 5, addendum B of docs/research/stark-ui.md). What the renderer
 * shows surges from the core: particles borrowed from it fly to the element's silhouette (outline, lines of text, bars,
 * arcs: computed from the layout, never a screenshot), and when the shape closes the real element fades in under them
 * and they dissolve back. Closing runs the other way: the element turns into particles that fly home.
 *
 * The real content is in the DOM from the first frame (aria-busy while it forms): the particles are decoration. Efeitos
 * Reduzido gives a short fade only; Parado or the system's reduced motion shows it at once.
 */

let engine: ParticleEngine | null = null;

/** The core registers itself while it is mounted (one core per page). */
export function setSwarmEngine(value: ParticleEngine | null): void {
  engine = value;
}

export type MaterializeStyle = "particles" | "fade" | "none";

export function materializeStyle(): MaterializeStyle {
  if (typeof window === "undefined") return "none";
  const effects = document.documentElement.dataset.effects;
  if (effects === "still" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return "none";
  if (effects === "reduced" || !engine || document.hidden) return "fade";
  return "particles";
}

const span = (silhouette: Silhouette) => silhouette.segments.reduce((sum, s) => sum + Math.hypot(s.x2 - s.x1, s.y2 - s.y1), 0)
  + silhouette.points.length * 6;

/** Never wait for the shape longer than this: a hidden tab or a stalled frame must not keep content invisible. */
const patience = 1600;

/**
 * Makes an element appear from the particles. `index` places it in a cascade (40 ms apart, at most 8). `shape` replaces
 * the silhouette (an iframe is a rectangle: nothing crosses the sandbox). Resolves when the element is fully shown.
 */
export async function materialize(element: HTMLElement, { index = 0, shape }: { index?: number; shape?: () => Silhouette } = {}): Promise<void> {
  const style = materializeStyle();
  element.dataset.materialize = style === "none" ? "shown" : "pending";
  if (style === "none") return;
  element.setAttribute("aria-busy", "true");
  const show = () => {
    element.dataset.materialize = "shown";
    element.removeAttribute("aria-busy");
  };
  if (style === "fade" || !engine) {
    requestAnimationFrame(show);
    return;
  }
  // The layout is final one frame after mount (fonts, grid): read the silhouette then.
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const silhouette = shape ? shape() : collectSilhouette(element);
  const hook = (window as { __VOID_CORE_TEST__?: unknown; __voidShape?: Silhouette }).__VOID_CORE_TEST__;
  if (hook) (window as { __voidShape?: Silhouette }).__voidShape = silhouette;
  const length = span(silhouette);
  const n = particlesFor(length, engine.count, 0);
  const current = engine;
  const targets = sampleSilhouette(silhouette, n, () => current.rand());
  const box = element.getBoundingClientRect();
  const flight = current.materialize(targets, { delay: cascadeDelay(index), duration: flightDuration(Math.hypot(box.width, box.height)) });
  if (!flight.size) { show(); return; }
  await Promise.race([flight.settled, new Promise((resolve) => setTimeout(resolve, patience))]);
  show();
  // The element fades in (styles.css, 0.28 s) under the shape before the particles leave.
  setTimeout(() => flight.release(), 180);
}

/** The element turns back into particles that fly home. Call while it is still on the page. */
export function dematerialize(element: Element, shape?: () => Silhouette): void {
  if (materializeStyle() !== "particles" || !engine || !element.isConnected) return;
  const silhouette = shape ? shape() : collectSilhouette(element);
  const current = engine;
  current.dematerialize(sampleSilhouette(silhouette, particlesFor(span(silhouette), current.count, 0), () => current.rand()));
}

/** The rectangle of a window or an iframe, for content the host cannot look into. */
export const boxShape = (element: Element) => () => outline(element.getBoundingClientRect());

/**
 * Materializes `ref` when `key` changes (a new display, a new version), and dematerializes it when it unmounts.
 */
export function useMaterialize(ref: RefObject<HTMLElement | null>, key: string | null, options: { index?: number; box?: boolean } = {}): void {
  const { index = 0, box = false } = options;
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && key !== null) void materialize(element, { index, ...(box ? { shape: boxShape(element) } : {}) });
  }, [ref, key, index, box]);
  // Only on unmount: the layout cleanup runs while the element is still on the page, so its shape can be read.
  useLayoutEffect(() => {
    const element = ref.current;
    return () => { if (element) dematerialize(element, box ? boxShape(element) : undefined); };
  }, [ref, box]);
}

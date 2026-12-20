"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { combine, contents, outline, registerSilhouette, type Silhouette } from "./silhouette";

/**
 * Registers the silhouette of a primitive's root element for as long as it is mounted. By default: the outline of its
 * box (with the cut corners when `cut` is given) and its lines of text. `describe` replaces that.
 */
export function useSilhouette<T extends Element>(ref: RefObject<T | null>, describe?: (element: T) => Silhouette, cut = 0) {
  const latest = useRef(describe);
  latest.current = describe;
  // A layout effect: a child registers before its parent's layout effects run, so the materialization (which reads the
  // shape one frame after mount) always finds every primitive, even when React defers passive effects past that frame.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return registerSilhouette(element, () => latest.current?.(element)
      ?? combine(outline(element.getBoundingClientRect(), cut), contents(element)));
  }, [ref, cut]);
}

/** The cut in pixels of a frame size, read from the tokens (--v-cut-s, --v-cut-m). */
export function cutOf(element: Element, size: "s" | "m" | "none"): number {
  if (size === "none") return 0;
  return Number.parseFloat(getComputedStyle(element).getPropertyValue(size === "s" ? "--v-cut-s" : "--v-cut-m")) || 0;
}

/** Joins class names, skipping the empty ones. */
export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

export type IconName = "check" | "close" | "dash" | "chevron" | "dockLeft" | "dockRight" | "expand" | "contract" | "move" | "alert" | "dot";

const paths: Record<IconName, string> = {
  check: "M4 10.5 8 14.5 16 5.5",
  close: "M5 5 15 15M15 5 5 15",
  dash: "M4 10H16",
  chevron: "M6 8 10 12 14 8",
  // A window frame with its docked half marked by a divider and an arrow pointing to that side: mirror images.
  dockLeft: "M2.5 4H17.5V16H2.5ZM9 4V16M6.5 8 4.5 10 6.5 12M4.5 10H8",
  dockRight: "M2.5 4H17.5V16H2.5ZM11 4V16M13.5 8 15.5 10 13.5 12M15.5 10H12",
  expand: "M3 7V3H7M13 3H17V7M17 13V17H13M7 17H3V13",
  contract: "M7 3V7H3M13 7H17M13 3V7M17 13H13V17M3 13H7V17",
  move: "M10 2V18M2 10H18M10 2 7.5 4.5M10 2 12.5 4.5M10 18 7.5 15.5M10 18 12.5 15.5M2 10 4.5 7.5M2 10 4.5 12.5M18 10 15.5 7.5M18 10 15.5 12.5",
  alert: "M10 3 18 17H2ZM10 8V12M10 14.5V15",
  dot: "M10 8.5A1.5 1.5 0 1 0 10 11.5 1.5 1.5 0 1 0 10 8.5",
};

/** Line icons, 1.5 px, currentColor. Decorative: the text next to them carries the meaning. */
export function HudIcon({ name, size = 16 }: { name: IconName; size?: number }) {
  return <svg className="hud-icon" width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
    <path d={paths[name]}/>
  </svg>;
}

/**
 * Which edges of a row that scrolls sideways have items hidden past them: "start", "end", both or "". Put it in
 * data-more and the edge fades out. Takes the element (from a callback ref), so a row mounted later is measured too; (hud.css), so it is visible that there is more to that side (tabs, the top links).
 */
export function useEdgeMore(element: HTMLElement | null): string {
  const [more, setMore] = useState("");
  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const start = element.scrollLeft > 1, end = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setMore([start && "start", end && "end"].filter(Boolean).join(" "));
    };
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => { element.removeEventListener("scroll", measure); observer.disconnect(); };
  }, [element]);
  return more;
}

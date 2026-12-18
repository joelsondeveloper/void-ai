"use client";

import { useEffect, useRef, useState } from "react";
import { useSilhouette } from "./shared";
import { textLines } from "./silhouette";

const glyphs = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/<>[]=+-";

/** Whether motion is off: the system asks for less, or Efeitos is Reduzido or Parado. */
export function motionOff(): boolean {
  if (typeof window === "undefined") return true;
  const effects = document.documentElement.dataset.effects;
  return effects === "reduced" || effects === "still" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A title that deciphers once, when it mounts (300 to 600 ms): random glyphs settle into the text from left to right.
 * The real text is in a visually hidden sibling; the animation runs in an aria-hidden span, so a screen reader reads the
 * text once and never the glyphs. With less motion it shows the text at once.
 */
export function DecipherText({ text, duration = 480, className }: { text: string; duration?: number; className?: string }) {
  const [shown, setShown] = useState(text);
  const ref = useRef<HTMLSpanElement>(null);
  // An inline title: only its line of text is drawn, not a box around it.
  useSilhouette(ref, (element) => textLines(element));
  useEffect(() => {
    if (motionOff()) { setShown(text); return; }
    const total = Math.max(300, Math.min(600, duration));
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const done = Math.min(1, (now - start) / total);
      const fixed = Math.floor(done * text.length);
      setShown(text.split("").map((char, index) => index < fixed || char === " " ? char
        : glyphs[Math.floor(Math.random() * glyphs.length)]!).join(""));
      if (done < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text, duration]);
  return <span ref={ref} className={className} data-hud="decipher">
    <span className="hud-sr">{text}</span>
    <span className="hud-decipher" aria-hidden="true">{shown}</span>
  </span>;
}

"use client";

import { useRef, type CSSProperties, type ElementType, type ReactNode } from "react";
import { combine, outline, textLines } from "./silhouette";
import { cutOf, cx, useSilhouette } from "./shared";

export type Gap = 1 | 2 | 3 | 4 | 5 | 6;
export type Tone = "neutro" | "ativo" | "decisao" | "falha";

/** Vertical stack (or a row) with spacing from the token scale only. */
export function HudStack({ gap = 4, direction = "column", as: Tag = "div", className, children }: {
  gap?: Gap; direction?: "column" | "row"; as?: ElementType; className?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useSilhouette(ref, (element) => textLines(element));
  return <Tag ref={ref} className={cx("hud-stack", className)} data-hud="stack" data-gap={gap} data-direction={direction}>{children}</Tag>;
}

/** Columns, 1 to 4; one column on a phone. */
export function HudGrid({ columns = 2, gap = 4, className, children }: { columns?: 1 | 2 | 3 | 4; gap?: Gap; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => textLines(element));
  return <div ref={ref} className={cx("hud-grid", className)} data-hud="grid" data-gap={gap}
    style={{ "--hud-cols": columns } as CSSProperties}>{children}</div>;
}

/**
 * A data container: 1 px line with a diagonal cut on two corners. `tone`: ativo adds the corner brackets, decisao adds
 * the brackets and a dashed rule, falha is the inverted block (use HudAlert for an actual failure). The cut is drawn by
 * clipped pseudo-elements, so the element keeps its focus ring.
 */
export function HudFrame({ title, tone = "neutro", cut = "m", surface = "panel", pad = "m", as: Tag = "section", className, children, labelledBy }: {
  title?: ReactNode; tone?: Exclude<Tone, "falha">; cut?: "s" | "m" | "none"; surface?: "panel" | "line"; pad?: "0" | "s" | "m" | "l";
  as?: ElementType; className?: string; children: ReactNode; labelledBy?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  useSilhouette(ref, (element) => combine(outline(element.getBoundingClientRect(), cutOf(element, cut)), textLines(element)));
  return <Tag ref={ref} className={cx("hud-frame", className)} data-hud="frame" data-tone={tone} data-cut={cut} data-surface={surface}
    data-pad={pad} aria-labelledby={labelledBy}>
    {(tone === "ativo" || tone === "decisao") && <span className="hud-brackets" aria-hidden="true"/>}
    {tone === "decisao" && <span className="hud-frame-dash" aria-hidden="true"/>}
    {title && <h3 className="hud-frame-title hud-label">{title}</h3>}
    {children}
  </Tag>;
}

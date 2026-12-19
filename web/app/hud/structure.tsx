"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { DecipherText } from "./decipher";
import { combine, outline, contents } from "./silhouette";
import { cutOf, HudIcon, useSilhouette } from "./shared";
import { HudButton } from "./controls";

export interface Tab { id: string; label: string; content: ReactNode }

/**
 * Sections of a window (the 7 tabs of the Control Panel). WAI-ARIA tabs with manual activation: arrows move the focus,
 * Enter or Space opens; Home and End jump. The tab list scrolls sideways on a phone, and an edge with tabs hidden past
 * it fades out (data-more="start end"), so it is visible that there is more to that side.
 */
export function HudTabs({ label, tabs, value, onChange }: { label: string; tabs: readonly Tab[]; value: string; onChange: (id: string) => void }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => {
    const list = element.querySelector(".hud-tablist")!.getBoundingClientRect();
    return combine({ segments: [{ x1: list.left, y1: list.bottom, x2: list.right, y2: list.bottom }], points: [] }, contents(element.querySelector(".hud-tablist")!));
  });
  const list = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState("");
  useEffect(() => {
    const element = list.current;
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
  }, []);
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = tabs.length;
    const to = event.key === "ArrowRight" ? (index + 1) % count : event.key === "ArrowLeft" ? (index - 1 + count) % count
      : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1;
    if (to < 0) return;
    event.preventDefault();
    (event.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
  };
  const active = tabs.find((tab) => tab.id === value) ?? tabs[0]!;
  return <div ref={ref} className="hud-tabs" data-hud="tabs">
    <div ref={list} className="hud-tablist" role="tablist" aria-label={label} data-more={more || undefined}>
      {tabs.map((tab, index) => <button key={tab.id} id={`${id}-${tab.id}`} type="button" role="tab" className="hud-tab hud-label"
        aria-selected={tab.id === active.id} aria-controls={`${id}-${tab.id}-panel`} tabIndex={tab.id === active.id ? 0 : -1}
        onClick={() => onChange(tab.id)} onKeyDown={(event) => move(event, index)}>{tab.label}</button>)}
    </div>
    <div key={active.id} id={`${id}-${active.id}-panel`} className="hud-tabpanel" role="tabpanel" aria-labelledby={`${id}-${active.id}`} tabIndex={0}>
      {active.content}
    </div>
  </div>;
}

/** Progressive disclosure ("Mostrar detalhes técnicos"): the native <details>, so it works without script and with any reader. */
export function HudDisclosure({ summary, children, open }: { summary: string; children: ReactNode; open?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useSilhouette(ref, (element) => {
    const box = element.getBoundingClientRect();
    return combine({ segments: [{ x1: box.left, y1: box.top, x2: box.right, y2: box.top }, { x1: box.left, y1: box.bottom, x2: box.right, y2: box.bottom }],
      points: [] }, contents(element));
  });
  return <details ref={ref} className="hud-disclosure" data-hud="disclosure" open={open}>
    <summary className="hud-label"><HudIcon name="chevron"/>{summary}</summary>
    <div className="hud-disclosure-body">{children}</div>
  </details>;
}

/**
 * Something the person should know now. falha is the inverted block that enters in steps with a short jolt (the only
 * stepped motion of the kit); decisao asks for a choice; neutro informs. falha is role=alert (announced at once), the
 * others role=status.
 */
export function HudAlert({ tone = "neutro", title, children, actions }: {
  tone?: "neutro" | "decisao" | "falha"; title: string; children?: ReactNode; actions?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => combine(outline(element.getBoundingClientRect(), cutOf(element, "m")), contents(element)));
  return <div ref={ref} className="hud-alert" data-hud="alert" data-tone={tone} role={tone === "falha" ? "alert" : "status"}>
    <HudIcon name={tone === "falha" ? "alert" : tone === "decisao" ? "dash" : "dot"} size={20}/>
    <div className="hud-alert-body">
      <p className="hud-alert-title">{title}</p>
      {children && <div className="hud-alert-text">{children}</div>}
    </div>
    {actions && <div className="hud-alert-actions">{actions}</div>}
  </div>;
}

type Dock = "esquerda" | "centro" | "direita";
const focusable = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex='-1'])";

/**
 * A window over the screen (Control Panel, Memória). Modal: the focus is trapped inside and returns to where it was;
 * Esc closes. It moves without dragging: the dock buttons put it on the left, center or right, and with the move handle
 * focused the arrow keys nudge it (16 px; Shift 64 px). It can also be dragged by the handle. On a phone it is a
 * full-screen sheet. The title deciphers once when it opens.
 */
export function HudWindow({ title, onClose, children, width = 560, initialDock = "direita", sheet, label }: {
  title: string; onClose: () => void; children: ReactNode; width?: number; initialDock?: Dock;
  /** A side sheet, full height against one edge (over the clean screen: the core stays in view beside it). */
  sheet?: boolean;
  /** The dialog's accessible name, when it should differ from the visible title. */
  label?: string;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [dock, setDock] = useState<Dock>(initialDock);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [maximized, setMaximized] = useState(false);
  const drag = useRef<{ x: number; y: number; from: { x: number; y: number } } | null>(null);
  useSilhouette(ref, (element) => combine(outline(element.getBoundingClientRect()), contents(element.querySelector(".hud-window-bar")!)));

  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => { before?.focus?.(); };
  }, []);

  // A side sheet tells the page where the free side is: --hud-sheet-shift moves the core by half the sheet's width, away
  // from it. On a phone the sheet covers the screen and the CSS ignores it.
  const beside = sheet && !maximized;
  // --hud-sheet-left / --hud-sheet-right say how much of each edge the sheet takes, so a bar over the Focus (the top
  // controls) can keep to the free side instead of running under the sheet.
  useEffect(() => {
    if (!beside) return;
    const root = document.documentElement.style;
    const span = `min(${width}px, 100vw)`;
    const side = dock === "esquerda" ? "--hud-sheet-left" : "--hud-sheet-right";
    root.setProperty("--hud-sheet-shift", `calc(${span} / ${dock === "esquerda" ? 2 : -2})`);
    root.setProperty(side, span);
    return () => { for (const name of ["--hud-sheet-shift", side]) root.removeProperty(name); };
  }, [beside, dock, width]);

  const keys = useCallback((event: globalThis.KeyboardEvent) => {
    const element = ref.current;
    if (!element) return;
    if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
    if (event.key !== "Tab") return;
    const items = [...element.querySelectorAll<HTMLElement>(focusable)].filter((item) => item.offsetParent !== null || item === document.activeElement);
    if (!items.length) { event.preventDefault(); return; }
    const first = items[0]!, last = items[items.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === element)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }, [onClose]);
  useEffect(() => {
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, [keys]);

  const place = (to: Dock) => { setDock(to); setOffset({ x: 0, y: 0 }); setMaximized(false); };
  const nudge = (event: KeyboardEvent<HTMLButtonElement>) => {
    const size = event.shiftKey ? 64 : 16;
    const delta = { ArrowLeft: [-size, 0], ArrowRight: [size, 0], ArrowUp: [0, -size], ArrowDown: [0, size] }[event.key];
    if (!delta) return;
    event.preventDefault();
    setOffset((current) => ({ x: current.x + delta[0]!, y: current.y + delta[1]! }));
  };
  const down = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, y: event.clientY, from: offset };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveTo = (event: PointerEvent<HTMLButtonElement>) => {
    const start = drag.current;
    if (start) setOffset({ x: start.from.x + event.clientX - start.x, y: start.from.y + event.clientY - start.y });
  };

  // The width is clamped first, so a window wider than the screen still starts inside it.
  const fit = `min(${width}px, calc(100vw - 48px))`;
  const left = dock === "esquerda" ? 24 : dock === "direita" ? `calc(100vw - ${fit} - 24px)` : `calc(50vw - ${fit} / 2)`;
  const span = `min(${width}px, 100vw)`;
  const style = maximized ? { inset: 24, width: "auto", height: "auto" }
    : sheet ? { top: 0, height: "100dvh", maxHeight: "100dvh", width: span, left: dock === "esquerda" ? 0 : `calc(100vw - ${span})`,
      transform: `translate(${offset.x}px, ${offset.y}px)` }
    : { top: 72, left, width: fit, maxHeight: "calc(100dvh - 96px)", transform: `translate(${offset.x}px, ${offset.y}px)` };
  return <div ref={ref} className="hud-window" data-hud="window" data-sheet={beside ? "true" : undefined} role="dialog" aria-modal="true"
    {...(label ? { "aria-label": label } : { "aria-labelledby": `${id}-title` })} tabIndex={-1} style={style}>
    <div className="hud-window-bar">
      <h2 id={`${id}-title`} className="hud-window-title hud-label"><DecipherText text={title}/></h2>
      <div className="hud-window-controls">
        <HudButton variant="quiet" icon="move" label="Mover janela (setas)" className="hud-window-handle hud-window-dock"
          onKeyDown={nudge} onPointerDown={down} onPointerMove={moveTo} onPointerUp={() => { drag.current = null; }}/>
        <HudButton variant="quiet" icon="dockLeft" label="Encostar à esquerda" className="hud-window-dock" onClick={() => place("esquerda")}
          aria-pressed={dock === "esquerda" && !maximized && !offset.x && !offset.y}/>
        <HudButton variant="quiet" icon="dockRight" label="Encostar à direita" className="hud-window-dock" onClick={() => place("direita")}
          aria-pressed={dock === "direita" && !maximized && !offset.x && !offset.y}/>
        <HudButton variant="quiet" icon={maximized ? "contract" : "expand"} label={maximized ? "Restaurar tamanho" : "Ampliar"}
          className="hud-window-dock" onClick={() => setMaximized((value) => !value)}/>
        <HudButton variant="quiet" icon="close" label="Fechar (Esc)" onClick={onClose}/>
      </div>
    </div>
    <div className="hud-window-body">{children}</div>
  </div>;
}

"use client";

import { forwardRef, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { arc, combine, contents, emptySilhouette, outline, partOutline, type Silhouette } from "./silhouette";
import { cx, HudIcon, type IconName, useSilhouette } from "./shared";

/**
 * Actions, all pills (the clean screen's signature), at least 44 × 44 px. primary is filled white (inverted), one per
 * area; secondary is the outline; quiet has no border; destructive is the outline with the alert icon and opens a
 * confirmation with explicit text, whose confirm button (variant confirm) is the only inverted one there.
 */
export const HudButton = forwardRef<HTMLButtonElement, {
  variant?: "primary" | "secondary" | "quiet" | "destructive" | "confirm"; icon?: IconName; busy?: boolean;
  /** Icon-only: `label` is required and becomes the accessible name. */
  label?: string; children?: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">>(function HudButton({ variant = "primary", icon, busy, label, children, className, type = "button", ...rest }, forwarded) {
  const own = useRef<HTMLButtonElement | null>(null);
  // A quiet button has no border: only its text and icon are drawn.
  useSilhouette(own, variant === "quiet" ? (element) => contents(element) : undefined);
  const iconOnly = !children && !!icon;
  // A destructive action always carries the alert icon, so it never reads as an ordinary outline button.
  const shown = icon ?? (variant === "destructive" || variant === "confirm" ? "alert" : undefined);
  return <button ref={(node) => { own.current = node; if (typeof forwarded === "function") forwarded(node); else if (forwarded) forwarded.current = node; }}
    type={type} className={cx("hud-button", className)} data-hud="button" data-variant={variant} data-icon-only={iconOnly}
    aria-label={iconOnly ? label : rest["aria-label"]} data-tip={iconOnly ? label : undefined} aria-busy={busy || undefined} {...rest}>
    {shown && <HudIcon name={shown}/>}
    {children}
    {busy && <span className="hud-run" aria-hidden="true"/>}
  </button>;
});

/** One choice among a few (Foco/Workspace, 2D/3D, effect levels): a true radiogroup, arrows move and select. */
export function HudSegmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => combine(outline(element.getBoundingClientRect()), contents(element)));
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    const to = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : step ? (index + step + options.length) % options.length : -1;
    if (to < 0) return;
    event.preventDefault();
    onChange(options[to]!.value);
    (event.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
  };
  return <div ref={ref} className="hud-seg" role="radiogroup" aria-label={label} data-hud="segmented">
    {options.map((option, index) => <button key={option.value} type="button" role="radio" className="hud-seg-option hud-label"
      aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1}
      onClick={() => onChange(option.value)} onKeyDown={(event) => move(event, index)}>{option.label}</button>)}
  </div>;
}

/** On or off, in plain words: the state is also written (Ligado / Desligado) and read aloud. */
export function HudSwitch({ label, description, checked, onChange, disabled }: {
  label: string; description?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => combine(partOutline(element, ".hud-switch-track"), contents(element)));
  return <div ref={ref} className="hud-switch" data-hud="switch">
    <div className="hud-switch-text">
      <span id={id + "-name"} className="hud-switch-name">{label}</span>
      {description && <span id={id + "-desc"} className="hud-text hud-muted">{description}</span>}
    </div>
    <button type="button" role="switch" className="hud-switch-control" aria-checked={checked} disabled={disabled}
      aria-labelledby={id + "-name"} aria-describedby={description ? id + "-desc" : undefined} onClick={() => onChange(!checked)}>
      <span className="hud-switch-state hud-label" aria-hidden="true">{checked ? "Ligado" : "Desligado"}</span>
      <span className="hud-switch-track" aria-hidden="true"><span className="hud-switch-knob"/></span>
    </button>
  </div>;
}

/** A range that always shows its current value (volume, speed, pause). */
export function HudSlider({ label, value, min, max, step = 1, format = String, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; format?: (value: number) => string; onChange: (value: number) => void;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  // The row itself is invisible: the labels and the line of the track (with the knob's position) are drawn.
  useSilhouette(ref, (element) => {
    const result = contents(element);
    const input = element.querySelector("input")?.getBoundingClientRect();
    if (input) {
      const y = input.top + input.height / 2, at = input.left + input.width * (value - min) / ((max - min) || 1);
      result.segments.push({ x1: input.left, y1: y, x2: input.right, y2: y });
      result.points.push(...arc(at, y, 6, 0, Math.PI * 2, 12).points);
    }
    return result;
  });
  const text = format(value);
  return <div ref={ref} className="hud-slider" data-hud="slider">
    <div className="hud-slider-head">
      <label htmlFor={id} className="hud-slider-name">{label}</label>
      <output htmlFor={id}>{text}</output>
    </div>
    <input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={text}
      onChange={(event) => onChange(Number(event.target.value))}/>
  </div>;
}

/**
 * The text shown inside a select or an input (the chosen option, the typed value, a password's dots): it has no text
 * node of its own, so the line is measured from the control's font (text metrics, no pixels read).
 */
function controlText(element: Element, selector: string): Silhouette {
  const control = element.querySelector<HTMLSelectElement | HTMLInputElement>(selector);
  if (!control) return emptySilhouette();
  const text = control instanceof HTMLSelectElement ? control.selectedOptions[0]?.textContent ?? ""
    : control.type === "password" ? "\u2022".repeat(control.value.length) : control.value || control.placeholder;
  const context = text && document.createElement("canvas").getContext("2d");
  if (!context) return emptySilhouette();
  const box = control.getBoundingClientRect(), style = getComputedStyle(control);
  context.font = style.font;
  const left = box.left + Number.parseFloat(style.paddingLeft), y = box.top + box.height / 2;
  const right = Math.min(box.right - Number.parseFloat(style.paddingRight), left + context.measureText(text).width);
  return right > left ? { segments: [{ x1: left, y1: y, x2: right, y2: y }], points: [] } : emptySilhouette();
}

/** A closed choice: the native select, styled; 16 px on a phone (no zoom on focus). */
export function HudSelect<T extends string>({ label, hint, options, value, onChange, disabled }: {
  label: string; hint?: string | undefined; options: readonly { value: T; label: string; disabled?: boolean }[]; value: T;
  onChange: (value: T) => void; disabled?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => combine(partOutline(element, ".hud-select"), contents(element), controlText(element, "select")));
  return <div ref={ref} className="hud-field" data-hud="select">
    <label htmlFor={id} className="hud-field-name">{label}</label>
    <div className="hud-select">
      <select id={id} value={value} disabled={disabled} aria-describedby={hint ? id + "-hint" : undefined} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
      </select>
      <HudIcon name="chevron"/>
    </div>
    {hint && <p id={id + "-hint"} className="hud-field-hint">{hint}</p>}
  </div>;
}

/** Text or password. An error is written (with an inverted ERRO tag), never told by color alone. */
export function HudField({ label, hint, error, className, ...input }: {
  label: string; hint?: string | undefined; error?: string | undefined;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "id">) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => combine(partOutline(element, ".hud-input"), contents(element), controlText(element, "input")));
  const described = [hint && id + "-hint", error && id + "-error"].filter(Boolean).join(" ") || undefined;
  return <div ref={ref} className={cx("hud-field", className)} data-hud="field">
    <label htmlFor={id} className="hud-field-name">{label}</label>
    <input id={id} className="hud-input" aria-invalid={error ? true : undefined} aria-describedby={described} {...input}/>
    {hint && <p id={id + "-hint"} className="hud-field-hint">{hint}</p>}
    {error && <p id={id + "-error"} className="hud-field-error"><span className="hud-tag hud-label" data-invert="true">Erro</span>{error}</p>}
  </div>;
}

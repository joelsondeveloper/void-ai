"use client";

import { forwardRef, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { combine, outline, textLines } from "./silhouette";
import { cx, HudIcon, type IconName, useSilhouette } from "./shared";

/**
 * Actions. primary and secondary are pills (the clean screen's signature); quiet has no border; destructive is the
 * inverted pill and should ask for a confirmation with explicit text. Always at least 44 × 44 px.
 */
export const HudButton = forwardRef<HTMLButtonElement, {
  variant?: "primary" | "secondary" | "quiet" | "destructive"; icon?: IconName; busy?: boolean;
  /** Icon-only: `label` is required and becomes the accessible name. */
  label?: string; children?: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">>(function HudButton({ variant = "primary", icon, busy, label, children, className, type = "button", ...rest }, forwarded) {
  const own = useRef<HTMLButtonElement | null>(null);
  useSilhouette(own);
  const iconOnly = !children && !!icon;
  return <button ref={(node) => { own.current = node; if (typeof forwarded === "function") forwarded(node); else if (forwarded) forwarded.current = node; }}
    type={type} className={cx("hud-button", className)} data-hud="button" data-variant={variant} data-icon-only={iconOnly}
    aria-label={iconOnly ? label : rest["aria-label"]} title={iconOnly ? label : rest.title} aria-busy={busy || undefined} {...rest}>
    {icon && <HudIcon name={icon}/>}
    {children}
    {busy && <span className="hud-run" aria-hidden="true"/>}
  </button>;
});

/** One choice among a few (Foco/Workspace, 2D/3D, effect levels): a true radiogroup, arrows move and select. */
export function HudSegmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => combine(outline(element.getBoundingClientRect()), textLines(element)));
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
  useSilhouette(ref);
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
  useSilhouette(ref);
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

/** A closed choice: the native select, styled; 16 px on a phone (no zoom on focus). */
export function HudSelect<T extends string>({ label, hint, options, value, onChange }: {
  label: string; hint?: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref);
  return <div ref={ref} className="hud-field" data-hud="select">
    <label htmlFor={id} className="hud-field-name">{label}</label>
    <div className="hud-select">
      <select id={id} value={value} aria-describedby={hint ? id + "-hint" : undefined} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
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
  useSilhouette(ref);
  const described = [hint && id + "-hint", error && id + "-error"].filter(Boolean).join(" ") || undefined;
  return <div ref={ref} className={cx("hud-field", className)} data-hud="field">
    <label htmlFor={id} className="hud-field-name">{label}</label>
    <input id={id} className="hud-input" aria-invalid={error ? true : undefined} aria-describedby={described} {...input}/>
    {hint && <p id={id + "-hint"} className="hud-field-hint">{hint}</p>}
    {error && <p id={id + "-error"} className="hud-field-error"><span className="hud-tag hud-label" data-invert="true">Erro</span>{error}</p>}
  </div>;
}

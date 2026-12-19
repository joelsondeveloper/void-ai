"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { arc, clip, combine, emptySilhouette, outline, contents, type Silhouette } from "./silhouette";
import { cx, HudIcon, useSilhouette } from "./shared";

/** A number with its label (usage, cost, latency). Tabular mono digits. */
export function HudStat({ label, value, unit, detail, size = "m" }: { label: string; value: ReactNode; unit?: string | undefined; detail?: string | undefined; size?: "s" | "m" }) {
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => contents(element));
  return <div ref={ref} className="hud-stat" data-hud="stat" data-size={size}>
    <span className="hud-stat-label hud-label">{label}</span>
    <span className="hud-stat-value">{value}{unit && <span className="hud-stat-unit">{unit}</span>}</span>
    {detail && <p className="hud-stat-detail">{detail}</p>}
  </div>;
}

/**
 * A quantity against a limit: a bar with quarter ticks, or a ring. The text always says the value (never the shape
 * alone); at the limit the bar's border turns dashed. role=meter with min/max/now.
 */
export function HudMeter({ label, value, max = 1, text, shape = "bar" }: {
  label: string; value: number; max?: number; text?: string | undefined; shape?: "bar" | "ring";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const ratio = Math.max(0, Math.min(1, max ? value / max : 0));
  const shown = text ?? `${Math.round(ratio * 100)}%`;
  useSilhouette(ref, (element) => {
    const ring = element.querySelector(".hud-ring");
    if (ring) {
      const box = ring.getBoundingClientRect();
      return combine(arc(box.left + box.width / 2, box.top + box.height / 2, box.width / 2 - 2, 0, Math.PI * 2 * ratio), contents(element));
    }
    const track = element.querySelector(".hud-meter-track")!.getBoundingClientRect();
    const filled = new DOMRect(track.left, track.top, track.width * ratio, track.height);
    return combine(outline(track), outline(filled), contents(element));
  });
  const radius = 52, length = 2 * Math.PI * radius;
  return <div ref={ref} className="hud-meter" data-hud="meter" data-full={ratio >= 1} role="meter" aria-label={label}
    aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-valuetext={shown}>
    {shape === "bar" ? <>
      <div className="hud-meter-head">
        <span className="hud-meter-name hud-label">{label}</span>
        <span className="hud-meter-text">{shown}</span>
      </div>
      <div className="hud-meter-track" aria-hidden="true">
        <span className="hud-meter-fill" style={{ transform: `scaleX(${ratio})` }}/>
        <span className="hud-meter-ticks"/>
      </div>
    </> : <>
      <div className="hud-ring" aria-hidden="true">
        <svg viewBox="0 0 112 112">
          <circle className="hud-ring-track" cx="56" cy="56" r={radius}/>
          <circle className="hud-ring-value" cx="56" cy="56" r={radius} strokeDasharray={length} strokeDashoffset={length * (1 - ratio)}/>
        </svg>
        <span className="hud-ring-text">{shown}</span>
      </div>
      <span className="hud-meter-name hud-label">{label}</span>
    </>}
  </div>;
}

export interface ChartPoint { label: string; value: number }

/**
 * Bars or a line, in grays only: the highlighted point is white, the rest gray. Every chart carries a real table for
 * screen readers (and a summary in the caption), so the picture is never the only way to read it.
 */
export function HudChart({ title, summary, data, kind = "bar", highlight, format = String }: {
  title: string; summary: string; data: readonly ChartPoint[]; kind?: "bar" | "line"; highlight?: number | undefined; format?: (value: number) => string;
}) {
  const ref = useRef<HTMLElement>(null);
  const width = 320, height = 120, top = 12, bottom = 1;
  // Negative values hang below the zero line, which is always drawn (the axis never floats away from zero).
  const min = Math.min(0, ...data.map((point) => point.value));
  const max = Math.max(min < 0 ? 0 : 1, ...data.map((point) => point.value));
  const step = width / Math.max(1, data.length);
  const y = (value: number) => top + (height - top - bottom) * (max - value) / ((max - min) || 1);
  const zero = y(0);
  const x = (index: number) => step * index + step / 2;
  useSilhouette(ref, (element) => {
    const svg = element.querySelector("svg")!.getBoundingClientRect();
    const sx = svg.width / width, sy = svg.height / height;
    const at = (px: number, py: number) => ({ x: svg.left + px * sx, y: svg.top + py * sy });
    const result: Silhouette = emptySilhouette();
    const base = at(0, zero), end = at(width, zero);
    result.segments.push({ x1: base.x, y1: base.y, x2: end.x, y2: end.y });
    data.forEach((point, index) => {
      if (kind === "bar") {
        const a = at(x(index) - step * .3, Math.min(zero, y(point.value))), b = at(x(index) + step * .3, Math.max(zero, y(point.value)));
        result.segments.push(...outline(new DOMRect(a.x, a.y, b.x - a.x, b.y - a.y)).segments);
      } else if (index) {
        const a = at(x(index - 1), y(data[index - 1]!.value)), b = at(x(index), y(point.value));
        result.segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      }
    });
    return combine(result, contents(element.querySelector("figcaption")!), contents(element.querySelector(".hud-chart-axis")!));
  });
  const line = data.map((point, index) => `${index ? "L" : "M"}${x(index)} ${y(point.value)}`).join("");
  return <figure ref={ref} className="hud-chart" data-hud="chart">
    <figcaption className="hud-label">{title}</figcaption>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={summary}>
      {[0.5, 1].filter(() => max > 0).map((share) => <line key={share} className="hud-chart-grid" x1="0" x2={width} y1={y(max * share)} y2={y(max * share)}/>)}
      <line className="hud-chart-zero" x1="0" x2={width} y1={zero} y2={zero}/>
      {kind === "bar" ? data.map((point, index) => <rect key={point.label} className="hud-chart-bar" data-highlight={index === highlight}
        x={x(index) - step * .3} y={Math.min(zero, y(point.value))} width={step * .6} height={Math.abs(zero - y(point.value))}/>)
        : <><path className="hud-chart-line" d={line}/>
          {data.map((point, index) => <circle key={point.label} className="hud-chart-dot" data-highlight={index === highlight}
            cx={x(index)} cy={y(point.value)} r={index === highlight ? 4 : 3}/>)}</>}
    </svg>
    {/* The axis labels are HTML under the drawing, so they keep the 12 px label scale whatever the chart's width
        (text inside the scaled SVG grew with it). The table below already reads them out. */}
    <div className="hud-chart-axis" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${Math.max(1, data.length)}, minmax(0, 1fr))` }}>
      {data.map((point, index) => <span key={point.label} className="hud-label" data-highlight={index === highlight}>{point.label}</span>)}
    </div>
    <table className="hud-sr">
      <caption>{title}</caption>
      <thead><tr><th scope="col">Item</th><th scope="col">Valor</th></tr></thead>
      <tbody>{data.map((point) => <tr key={point.label}><th scope="row">{point.label}</th><td>{format(point.value)}</td></tr>)}</tbody>
    </table>
  </figure>;
}

export interface TableColumn<Row> { key: string; label: string; align?: "start" | "end"; cell: (row: Row) => ReactNode }

/** Rows and columns: a real <table> with a caption and header cells; numbers right-aligned in mono. Scrolls sideways on a phone. */
export function HudTable<Row>({ caption, columns, rows, rowKey }: {
  caption: string; columns: readonly TableColumn<Row>[]; rows: readonly Row[]; rowKey: (row: Row) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSilhouette(ref, (element) => {
    const result = contents(element);
    for (const row of element.querySelectorAll("tr")) {
      const box = row.getBoundingClientRect();
      result.segments.push({ x1: box.left, y1: box.bottom, x2: box.right, y2: box.bottom });
    }
    return clip(result, element.getBoundingClientRect());
  });
  return <div ref={ref} className="hud-table-wrap" data-hud="table" tabIndex={0} role="region" aria-label={caption}>
    <table className="hud-table">
      <caption className="hud-label">{caption}</caption>
      <thead><tr>{columns.map((column) => <th key={column.key} scope="col" className="hud-label" data-align={column.align}>{column.label}</th>)}</tr></thead>
      <tbody>{rows.map((row) => <tr key={rowKey(row)}>{columns.map((column) =>
        <td key={column.key} data-align={column.align}>{column.cell(row)}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

export interface ListItem { id: string; title: ReactNode; meta?: ReactNode; actions?: ReactNode }

const focusable = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]";

/**
 * Items with actions (memories, searches, files). Long lists render only the rows in view (`virtual` with a fixed row
 * height), so 500 memories stay light; the full count is still announced.
 *
 * The keyboard enters the list with one Tab (roving focus): ↑/↓ change the row, ←/→ the action within the row, Home/End
 * jump to the first and last item (a virtual list scrolls there first). Tab leaves the list; coming back lands on the
 * last row used.
 */
export function HudList({ label, items, virtual, rowHeight = 64, viewport = 320, empty = "Nada aqui ainda." }: {
  label: string; items: readonly ListItem[]; virtual?: boolean; rowHeight?: number; viewport?: number; empty?: string;
}) {
  const ref = useRef<HTMLUListElement>(null);
  const [scroll, setScroll] = useState(0);
  const [active, setActive] = useState({ row: 0, column: 0 });
  const pending = useRef(false);
  useSilhouette(ref, (element) => {
    const result = contents(element);
    for (const item of element.querySelectorAll(".hud-list-item")) {
      const box = item.getBoundingClientRect();
      result.segments.push({ x1: box.left, y1: box.bottom, x2: box.right, y2: box.bottom });
    }
    return clip(result, element.getBoundingClientRect());
  });
  const row = Math.min(active.row, Math.max(0, items.length - 1));
  // One tab stop: the active control of the active row (or the first row in view, when the active one is scrolled away).
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const rows = [...list.querySelectorAll<HTMLElement>(":scope > .hud-list-item")];
    const target = rows.find((element) => Number(element.dataset.index) === row) ?? rows[0];
    for (const element of rows) {
      const controls = [...element.querySelectorAll<HTMLElement>(focusable)];
      controls.forEach((control, index) => {
        const on = element === target && index === Math.min(active.column, controls.length - 1);
        control.tabIndex = on ? 0 : -1;
        if (on && pending.current) { pending.current = false; control.focus({ preventScroll: !virtual }); }
      });
    }
  });
  if (!items.length) return <p className="hud-text hud-muted" data-hud="list">{empty}</p>;
  const first = virtual ? Math.max(0, Math.floor(scroll / rowHeight) - 3) : 0;
  const last = virtual ? Math.min(items.length, Math.ceil((scroll + viewport) / rowHeight) + 3) : items.length;
  const go = (next: number, column = active.column) => {
    const target = Math.max(0, Math.min(items.length - 1, next));
    pending.current = true;
    const list = ref.current;
    if (virtual && list) {
      const top = target * rowHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (top + rowHeight > list.scrollTop + viewport) list.scrollTop = top + rowHeight - viewport;
      setScroll(list.scrollTop);
    } else {
      list?.querySelector<HTMLElement>(`:scope > [data-index="${target}"]`)?.scrollIntoView({ block: "nearest" });
    }
    setActive({ row: target, column });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const current = (event.target as HTMLElement).closest<HTMLElement>(".hud-list-item");
    if (!current || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = Number(current.dataset.index);
    const controls = [...current.querySelectorAll<HTMLElement>(focusable)];
    const column = Math.max(0, controls.indexOf(event.target as HTMLElement));
    const keys: Record<string, () => void> = {
      ArrowDown: () => go(index + 1, column), ArrowUp: () => go(index - 1, column),
      Home: () => go(0, column), End: () => go(items.length - 1, column),
      ArrowRight: () => go(index, Math.min(controls.length - 1, column + 1)), ArrowLeft: () => go(index, Math.max(0, column - 1)),
    };
    const action = keys[event.key];
    if (!action || (event.target as HTMLElement).matches("input, select, textarea")) return;
    event.preventDefault();
    action();
  };
  const onFocus = (event: { target: EventTarget }) => {
    const current = (event.target as HTMLElement).closest<HTMLElement>(".hud-list-item");
    if (!current) return;
    const controls = [...current.querySelectorAll<HTMLElement>(focusable)];
    const next = { row: Number(current.dataset.index), column: Math.max(0, controls.indexOf(event.target as HTMLElement)) };
    if (next.row !== active.row || next.column !== active.column) setActive(next);
  };
  const render = (item: ListItem, index: number) => <li key={item.id} className="hud-list-item" data-index={index} aria-setsize={items.length} aria-posinset={index + 1}
    style={virtual ? { position: "absolute", top: index * rowHeight, left: 0, right: 0, height: rowHeight } : undefined}>
    <div className="hud-list-main">
      <span className="hud-list-title">{item.title}</span>
      {item.meta && <span className="hud-list-meta hud-label">{item.meta}</span>}
    </div>
    {item.actions && <div className="hud-list-actions">{item.actions}</div>}
  </li>;
  return <ul ref={ref} className="hud-list" data-hud="list" data-virtual={virtual || undefined} aria-label={`${label}: ${items.length}`}
    style={virtual ? { height: viewport } : undefined} onScroll={virtual ? (event) => setScroll(event.currentTarget.scrollTop) : undefined}
    onKeyDown={onKeyDown} onFocus={onFocus}>
    {virtual && <li aria-hidden="true" style={{ height: items.length * rowHeight, listStyle: "none" }}/>}
    {items.slice(first, last).map((item, offset) => render(item, first + offset))}
  </ul>;
}

export type StepState = "pendente" | "ativo" | "concluido" | "decisao" | "falha";
export interface TimelineStep { id: string; time?: string; state: StepState; title: ReactNode; detail?: ReactNode }

const stepWords: Record<StepState, string> = { pendente: "pendente", ativo: "em andamento", concluido: "concluído", decisao: "aguardando você", falha: "falhou" };

/** The steps of an operation (Operações, research). The state is a mark and a word, never color: ● active, ✓ done, dashed square waiting, inverted square failed. */
export function HudTimeline({ label, steps }: { label: string; steps: readonly TimelineStep[] }) {
  const ref = useRef<HTMLOListElement>(null);
  useSilhouette(ref, (element) => {
    const result = contents(element);
    for (const marker of element.querySelectorAll(".hud-timeline-marker")) {
      const box = marker.getBoundingClientRect();
      result.points.push({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    }
    return result;
  });
  return <ol ref={ref} className="hud-timeline" data-hud="timeline" aria-label={label}>
    {steps.map((step) => <li key={step.id} className="hud-timeline-item" data-state={step.state} aria-current={step.state === "ativo" ? "step" : undefined}>
      <span className="hud-timeline-time">{step.time ?? ""}</span>
      <span className="hud-timeline-marker" aria-hidden="true">{step.state === "concluido" && <HudIcon name="check"/>}</span>
      <div className="hud-timeline-body">
        <span>{step.title}<span className="hud-sr"> ({stepWords[step.state]})</span></span>
        {step.detail && <span className="hud-text hud-muted">{step.detail}</span>}
        {step.state === "ativo" && <span className="hud-run" aria-hidden="true"/>}
      </div>
    </li>)}
  </ol>;
}

/** A small state tag. ativo pulses; aguardando is dashed; falha is inverted. The word always says the state. */
export function HudChip({ tone = "neutro", children }: { tone?: "neutro" | "ativo" | "concluido" | "aguardando" | "falha"; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useSilhouette(ref, (element) => combine(outline(element.getBoundingClientRect()), contents(element)));
  return <span ref={ref} className={cx("hud-chip", "hud-label")} data-hud="chip" data-tone={tone}>
    {tone === "ativo" && <span className="hud-chip-pulse" aria-hidden="true"/>}
    {tone === "concluido" && <HudIcon name="check" size={12}/>}
    {children}
  </span>;
}

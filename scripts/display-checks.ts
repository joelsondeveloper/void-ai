/**
 * Checks on a DisplaySchema v2 that need no browser: which pieces it uses, whether it fell back, and whether it shows a
 * number the request never gave (data fidelity). Shared by eval-roles.ts and the unit tests; the pixels are checked by
 * eval-render.ts.
 */
import type { Display } from "../src/web/display-catalog.js";

export const pieces = (display: Display) => new Set(Object.values(display.elements).map(({ type }) => type));
export const placeholders = (display: Display) => Object.values(display.elements).filter(({ type }) => type === "Placeholder").length;
/** The text card the renderer falls back to when nothing could be shown. */
export const fellBack = (display: Display) => /^Não consegui montar esta visualização/.test(
  String(Object.values(display.elements).find(({ type }) => type === "Text")?.props.text ?? "")) && Object.keys(display.elements).length === 2;

/** The numbers a request gives, read as a person writes them: "42 mil", "18.400", "2,1%", "R$ 7,50". */
export function givenNumbers(text: string): number[] {
  const found: number[] = [];
  for (const [, whole, thousand] of text.matchAll(/(\d+(?:[.,]\d+)?)\s*(mil\b)?/gi)) {
    const value = Number(/^\d{1,3}\.\d{3}$/.test(whole!) ? whole!.replace(".", "") : whole!.replace(",", "."));
    if (!Number.isFinite(value)) continue;
    found.push(value);
    if (thousand) found.push(value * 1000);
  }
  return found;
}

/** The data numbers a display shows: stats, meters, chart points and numeric table cells (not indexes or limits). */
export function shownNumbers(display: Display): number[] {
  const values: number[] = [];
  for (const { type, props } of Object.values(display.elements)) {
    if ((type === "Stat" || type === "Meter") && typeof props.value === "number") values.push(props.value);
    if (type === "Chart") for (const point of props.points as { value: number }[]) values.push(point.value);
    if (type === "Table") for (const row of props.rows as unknown[][]) for (const cell of row) if (typeof cell === "number") values.push(cell);
  }
  return values;
}

/** Numbers on screen that no source gave (with a tolerance for rounding), except those the case allows. */
export function inventedNumbers(display: Display, sources: readonly string[], allow: readonly number[] = []): number[] {
  const known = [...sources.flatMap(givenNumbers), ...allow];
  const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.001);
  // A share written as 0.75 for "75%" is the same number.
  return [...new Set(shownNumbers(display))].filter((value) => !known.some((given) => close(value, given) || close(value * 100, given)));
}

/** A display that says its data is made up ("ilustrativo", "fictício", "exemplo"), in its title or any text it shows. */
export const labelledIllustrative = (display: Display) => /ilustrativ|fict[íi]ci|exemplo/i.test(JSON.stringify([display.title,
  ...Object.values(display.elements).map(({ props }) => props)]));

/**
 * The data a display shows, without the sentences that describe it: a chart summary "agosto saiu" or a detail line is
 * not agosto on screen. Used to check what a revision dropped.
 */
export function dataText(display: Display): string {
  return JSON.stringify(Object.values(display.elements).filter(({ type }) => type !== "Text")
    .map(({ props }) => Object.fromEntries(Object.entries(props).filter(([name]) => name !== "summary" && name !== "detail"))));
}

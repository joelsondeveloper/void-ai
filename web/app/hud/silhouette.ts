/**
 * Silhouettes of the HUD primitives, for the particle materialization (addendum B of docs/research/stark-ui.md, phase 5).
 *
 * Every primitive registers a function that describes its own drawing as line segments and points, computed from its
 * layout at call time (getBoundingClientRect, text line boxes): the frame's outline with its cut corners, each line of
 * text as a horizontal stroke, the bars of a chart, the arc of a meter. Nothing is rasterized: no screenshot of the page
 * and no html2canvas. Coordinates are CSS pixels of the viewport, the same space as the particle canvas before its pixel
 * ratio.
 *
 * Phase 5 calls collectSilhouette(root) for the element that appears, samples it into particle targets and flies
 * particles borrowed from the core there. A sequence of scenes (the future presentation mode) is a sequence of roots.
 */
export interface Point { x: number; y: number }
export interface Segment { x1: number; y1: number; x2: number; y2: number }
export interface Silhouette { segments: Segment[]; points: Point[] }

type Describe = () => Silhouette;

const registry = new WeakMap<Element, Describe>();

/** Registers (or replaces) the description of one element. Returns the unregister function. */
export function registerSilhouette(element: Element, describe: Describe): () => void {
  registry.set(element, describe);
  return () => { if (registry.get(element) === describe) registry.delete(element); };
}

export const emptySilhouette = (): Silhouette => ({ segments: [], points: [] });

function merge(into: Silhouette, from: Silhouette) {
  for (const segment of from.segments) into.segments.push(segment);
  for (const point of from.points) into.points.push(point);
}

/**
 * The silhouette of a root and every registered primitive inside it. Hidden elements (no box) add nothing. Text in the
 * root that no primitive describes is added as lines, so plain content still has a shape.
 */
export function collectSilhouette(root: Element): Silhouette {
  const result = emptySilhouette();
  const elements = [root, ...root.querySelectorAll("[data-hud]")];
  for (const element of elements) {
    const describe = registry.get(element);
    if (!describe) continue;
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const view = visibleArea(element, root);
    if (view === null) continue;
    merge(result, view ? clip(describe(), view) : describe());
  }
  if (!result.segments.length && !result.points.length) merge(result, textLines(root));
  return result;
}

/**
 * The part of the viewport where an element can show, cut by every scrolling or clipping ancestor up to `root`
 * (a row of a scrolled list, a cell of a scrolled table). `undefined` when nothing clips it, `null` when it is scrolled
 * out of sight.
 */
function visibleArea(element: Element, root: Element): DOMRect | null | undefined {
  let area: DOMRect | undefined;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (overflowX !== "visible" || overflowY !== "visible") {
      const box = parent.getBoundingClientRect();
      const left = Math.max(area?.left ?? -Infinity, box.left), top = Math.max(area?.top ?? -Infinity, box.top);
      const right = Math.min(area?.right ?? Infinity, box.right), bottom = Math.min(area?.bottom ?? Infinity, box.bottom);
      if (right <= left || bottom <= top) return null;
      area = new DOMRect(left, top, right - left, bottom - top);
    }
    if (parent === root) break;
  }
  return area;
}

/** The outline of a rectangle; `cut` cuts the top-left and bottom-right corners diagonally, as HudFrame draws them. */
export function outline(rect: DOMRectReadOnly, cut = 0): Silhouette {
  const { left: l, top: t, right: r, bottom: b } = rect;
  const c = Math.max(0, Math.min(cut, rect.width / 2, rect.height / 2));
  const path: Point[] = c
    ? [{ x: l + c, y: t }, { x: r, y: t }, { x: r, y: b - c }, { x: r - c, y: b }, { x: l, y: b }, { x: l, y: t + c }]
    : [{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }];
  return { segments: path.map((point, index) => {
    const next = path[(index + 1) % path.length]!;
    return { x1: point.x, y1: point.y, x2: next.x, y2: next.y };
  }), points: [] };
}

/**
 * Each rendered line of text inside an element, as a horizontal stroke at the middle of the line box. For a primitive
 * (an element with data-hud), only the text it owns: not the text of primitives nested in it.
 */
export function textLines(element: Element): Silhouette {
  const result = emptySilhouette();
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = element.ownerDocument.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    const parent = node.parentElement;
    // Visually hidden text has no shape; aria-hidden text is still drawn (the decipher glyphs).
    if (parent?.closest(".sr-only, .hud-sr")) continue;
    // Text that does not render (the body of a closed <details>, visibility: hidden) still answers getClientRects.
    if (parent?.checkVisibility && !parent.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) continue;
    // Text inside a nested primitive belongs to that primitive's own silhouette.
    const owner = parent?.closest("[data-hud]");
    if (element.hasAttribute("data-hud") && owner && owner !== element) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      if (box.width < 1 || box.height < 1) continue;
      const y = box.top + box.height / 2;
      result.segments.push({ x1: box.left, y1: y, x2: box.right, y2: y });
    }
  }
  return result;
}

/**
 * The line icons inside an element (svg.hud-icon), as points along their own paths, mapped to the viewport with the
 * SVG's screen matrix. Geometry, not pixels. Icons of nested primitives belong to those primitives.
 */
export function iconStrokes(element: Element, perIcon = 16): Silhouette {
  const result = emptySilhouette();
  for (const path of element.querySelectorAll<SVGPathElement>("svg.hud-icon path")) {
    const owner = path.parentElement?.closest("[data-hud]");
    if (element.hasAttribute("data-hud") && owner && owner !== element) continue;
    const matrix = path.getScreenCTM?.();
    const length = path.getTotalLength?.();
    if (!matrix || !length || !path.getBoundingClientRect().width) continue;
    for (let i = 0; i <= perIcon; i++) {
      const at = path.getPointAtLength(length * i / perIcon);
      result.points.push({ x: matrix.a * at.x + matrix.c * at.y + matrix.e, y: matrix.b * at.x + matrix.d * at.y + matrix.f });
    }
  }
  return result;
}

/** What a primitive draws inside its outline: its lines of text and its icons. */
export const contents = (element: Element): Silhouette => combine(textLines(element), iconStrokes(element));

/** The outline of a child part (the track of a switch, the box of an input), or nothing when it is absent. */
export function partOutline(element: Element, selector: string, cut = 0): Silhouette {
  const part = element.querySelector(selector);
  return part ? outline(part.getBoundingClientRect(), cut) : emptySilhouette();
}

/** Points along an arc (a ring meter), from `from` to `to` in radians, clockwise from 12 o'clock. */
export function arc(cx: number, cy: number, radius: number, from = 0, to = Math.PI * 2, steps = 48): Silhouette {
  const points: Point[] = [];
  const count = Math.max(2, Math.round(steps * Math.abs(to - from) / (Math.PI * 2)));
  for (let i = 0; i <= count; i++) {
    const angle = from + (to - from) * (i / count) - Math.PI / 2;
    points.push({ x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
  }
  return { segments: [], points };
}

/** Only what shows inside `rect` (a scrolled list or table): segments are cut to it, points outside it dropped. */
export function clip(silhouette: Silhouette, rect: DOMRectReadOnly): Silhouette {
  const inside = (point: Point) => point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  const segments: Segment[] = [];
  for (const segment of silhouette.segments) {
    // Liang-Barsky: the part of the segment inside the rectangle, if any.
    const dx = segment.x2 - segment.x1, dy = segment.y2 - segment.y1;
    let t0 = 0, t1 = 1;
    const edges: [number, number][] = [[-dx, segment.x1 - rect.left], [dx, rect.right - segment.x1], [-dy, segment.y1 - rect.top], [dy, rect.bottom - segment.y1]];
    let visible = true;
    for (const [p, q] of edges) {
      if (p === 0) { if (q < 0) { visible = false; break; } continue; }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      if (t0 > t1) { visible = false; break; }
    }
    if (visible) segments.push({ x1: segment.x1 + dx * t0, y1: segment.y1 + dy * t0, x2: segment.x1 + dx * t1, y2: segment.y1 + dy * t1 });
  }
  return { segments, points: silhouette.points.filter(inside) };
}

/** Several silhouettes as one. */
export function combine(...parts: Silhouette[]): Silhouette {
  const result = emptySilhouette();
  for (const part of parts) merge(result, part);
  return result;
}

/**
 * `count` target points spread over a silhouette: along the segments in proportion to their length, plus the loose
 * points. `random` makes it reproducible (the seeded generator of the particle core in tests).
 */
export function sampleSilhouette(silhouette: Silhouette, count: number, random: () => number = Math.random): Point[] {
  const lengths = silhouette.segments.map((s) => Math.hypot(s.x2 - s.x1, s.y2 - s.y1));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const loose = silhouette.points.length;
  if (count <= 0 || (!total && !loose)) return [];
  // The loose points take their share of the count by number; the rest follows the segment lengths.
  const forPoints = total ? Math.min(loose, Math.round(count * loose / (loose + total / 8))) : count;
  const result: Point[] = [];
  for (let i = 0; i < forPoints; i++) result.push(silhouette.points[Math.floor(random() * loose)]!);
  for (let i = result.length; i < count && total; i++) {
    let at = random() * total;
    let index = 0;
    while (index < lengths.length - 1 && at > lengths[index]!) at -= lengths[index++]!;
    const segment = silhouette.segments[index]!;
    const t = lengths[index] ? at / lengths[index]! : 0;
    result.push({ x: segment.x1 + (segment.x2 - segment.x1) * t, y: segment.y1 + (segment.y2 - segment.y1) * t });
  }
  return result;
}

/**
 * The VOID design tokens as data: the mirror of web/app/tokens.css (the `:root` block), for what cannot import the
 * page's stylesheet (the isolated component preview, the renderer's catalog). tests/design-tokens.test.ts keeps the
 * two identical, checks that every color is a gray and that the text and control colors meet their contrast targets.
 */
export const designTokens = {
  // color
  "v-bg": "#000",
  "v-panel": "rgb(6 6 6 / .92)",
  "v-sheet": "#060606",
  "v-fill-1": "rgb(255 255 255 / .04)",
  "v-fill-2": "rgb(255 255 255 / .08)",
  "v-fg": "#fff",
  "v-fg-2": "#d6d6d6",
  "v-fg-3": "#a6a6a6",
  "v-fg-4": "#8a8a8a",
  "v-line-deco": "rgb(255 255 255 / .18)",
  "v-line": "rgb(255 255 255 / .28)",
  "v-line-ui": "rgb(255 255 255 / .44)",
  "v-line-strong": "rgb(255 255 255 / .7)",
  "v-invert-bg": "#fff",
  "v-invert-fg": "#000",
  "v-focus": "#fff",
  "v-shade": "rgb(0 0 0 / .55)",
  // geometry
  "v-hair": "1px",
  "v-focus-w": "2px",
  "v-focus-off": "3px",
  "v-cut-s": "6px",
  "v-cut-m": "12px",
  "v-bracket": "10px",
  "v-pill": "999px",
  "v-dash": "4px 4px",
  "v-s1": "4px",
  "v-s2": "8px",
  "v-s3": "12px",
  "v-s4": "16px",
  "v-s5": "24px",
  "v-s6": "32px",
  "v-s7": "48px",
  "v-target": "44px",
  // type
  "v-font-ui": "var(--font-space-grotesk), system-ui, sans-serif",
  "v-font-mono": "var(--font-jetbrains-mono), ui-monospace, monospace",
  "v-t-label": "12px",
  "v-t-sm": "14px",
  "v-t-md": "16px",
  "v-t-lg": "20px",
  "v-t-xl": "28px",
  "v-track-label": ".12em",
  "v-track-brand": ".32em",
  // glow
  "v-glow": "0 0 4px rgb(255 255 255 / .35)",
  // motion
  "v-ease": "cubic-bezier(.2, .8, .2, 1)",
  "v-ease-step": "steps(4, jump-end)",
  "v-d1": "120ms",
  "v-d2": "180ms",
  "v-d3": "280ms",
  "v-d4": "500ms",
  "v-d5": "700ms",
  "v-stagger": "40ms",
  // layers
  "v-z-canvas": "0",
  "v-z-shell": "1",
  "v-z-orb": "15",
  "v-z-window": "20",
  "v-z-window-active": "30",
  "v-z-swarm": "35",
  "v-z-command": "40",
  "v-z-alert": "50",
  "v-z-debug": "60",
} as const;

export type DesignToken = keyof typeof designTokens;

/** The tokens as a `:root { ... }` block, for a document that cannot load tokens.css (the isolated preview). */
export function tokensStylesheet(): string {
  return ":root{color-scheme:dark;" + Object.entries(designTokens).map(([name, value]) => "--" + name + ":" + value).join(";") + "}";
}

/** A color as straight RGB over a background, both as [r, g, b] 0-255; alpha composited the way the browser does. */
export function parseColor(value: string): { rgb: [number, number, number]; alpha: number } | undefined {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(text)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
    if (full.length !== 6 && full.length !== 8) return undefined;
    const part = (index: number) => Number.parseInt(full.slice(index, index + 2), 16);
    return { rgb: [part(0), part(2), part(4)], alpha: full.length === 8 ? part(6) / 255 : 1 };
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(text)?.[1];
  if (fn) {
    const numbers = fn.split(/[\s,/]+/).filter(Boolean).map(Number);
    if (numbers.length < 3 || numbers.some((number) => Number.isNaN(number))) return undefined;
    return { rgb: [numbers[0]!, numbers[1]!, numbers[2]!], alpha: numbers[3] ?? 1 };
  }
  return undefined;
}

/** The color as seen over an opaque background. */
export function over(color: { rgb: [number, number, number]; alpha: number }, background: [number, number, number]): [number, number, number] {
  return color.rgb.map((channel, index) => channel * color.alpha + background[index]! * (1 - color.alpha)) as [number, number, number];
}

/** WCAG 2.x contrast ratio of two opaque colors. */
export function contrast(a: [number, number, number], b: [number, number, number]): number {
  const luminance = (rgb: [number, number, number]) => {
    const [r, g, bl] = rgb.map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * White (--v-fg) or black (--v-bg) at an alpha, in the form the canvas wants ("rgba(r,g,b,a)"). The particle core draws
 * with these, so no color is written in its code. The channels are read once.
 */
const inkChannels = parseColor(designTokens["v-fg"])?.rgb.join(",") ?? "255,255,255";
const shadeChannels = parseColor(designTokens["v-bg"])?.rgb.join(",") ?? "0,0,0";
export function ink(alpha: number | string): string { return "rgba(" + inkChannels + "," + alpha + ")"; }
export function shade(alpha: number | string): string { return "rgba(" + shadeChannels + "," + alpha + ")"; }

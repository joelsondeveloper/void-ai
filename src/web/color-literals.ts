import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseColor } from "./design-tokens.js";

/**
 * The color-literal ratchet (docs/design/linguagem-visual.md): every hex, rgb(), rgba(), hsl() or hsla() written in the
 * interface's code outside web/app/tokens.css. The count may only fall; tests/color-ratchet.json holds the current
 * ceiling. A color that is not a gray (R ≠ G ≠ B) is counted apart, because the language is monochrome.
 */
export interface ColorLiteral { file: string; line: number; text: string; gray: boolean | undefined }

const pattern = /(?<![\w&#-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![\w-])|\b(?:rgba?|hsla?)\([^)]*\)/gi;

/** Where the interface's colors are written. */
export function interfaceFiles(root: string): string[] {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "fonts" ? [] : walk(path);
    return /\.(css|tsx?|mjs)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name) ? [path] : [];
  });
  const files = walk(join(root, "web", "app")).filter((file) => !file.endsWith("tokens.css"));
  return [...files, join(root, "src", "web", "component-preview.ts")].sort();
}

/** A gray is R = G = B (any alpha); undefined when the color is computed (a template with variables). */
export function isGray(text: string): boolean | undefined {
  if (/^hsla?\(/i.test(text)) {
    const saturation = /^hsla?\(\s*[\d.]+(?:deg)?[\s,]+([\d.]+)%/i.exec(text)?.[1];
    return saturation === undefined ? undefined : Number(saturation) === 0;
  }
  const color = parseColor(text);
  if (!color) return undefined;
  const [r, g, b] = color.rgb;
  return r === g && g === b;
}

export function scanColorLiterals(root: string): ColorLiteral[] {
  return interfaceFiles(root).flatMap((path) => readFileSync(path, "utf8").split("\n").flatMap((source, index) =>
    [...source.matchAll(pattern)].map((match) => ({ file: relative(root, path).replaceAll("\\", "/"), line: index + 1, text: match[0], gray: isGray(match[0]) }))));
}

export function colorCounts(literals: ColorLiteral[]): { literals: number; notGray: number } {
  return { literals: literals.length, notGray: literals.filter((literal) => literal.gray === false).length };
}

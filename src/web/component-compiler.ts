import { buildSync, transformSync } from "esbuild";
import type { ComponentDraft } from "./render-contracts.js";

/**
 * Styles a generated component may not write (0.4.5). The preview draws with the app's tokens and the HUD primitives;
 * each rule here answers the author's two-attempt loop with a diagnostic it can act on. The frame filters style
 * objects again (preview-frame.mjs), so a rule this text check misses still cannot paint.
 */
const forbiddenStyles: readonly [RegExp, string][] = [
  [/(?:["'`]\s*|:\s*)#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i, "cor hexadecimal"],
  [/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\s*\(/i, "cor rgb()/hsl()"],
  [/\bfont-?family\b/i, "font-family"],
  [/\b(?:box|text)-?shadow\b/i, "sombra (box-shadow/text-shadow)"],
  [/\b(?:backdrop-?)?filter\s*:|\bbackdropFilter\b/i, "filter"],
  [/gradient\s*\(/i, "gradiente"],
  [/@keyframes|\banimation(?:Name)?\s*:/i, "animação própria"],
];

export function styleViolations(source: string): string[] {
  return forbiddenStyles.filter(([pattern]) => pattern.test(source)).map(([, name]) => name);
}

export function compileComponent(title: string, source: string): ComponentDraft {
  if (!title.trim() || title.length > 120 || !source.trim() || Buffer.byteLength(source) > 160_000) {
    throw new Error("Título ou código fora dos limites da prévia.");
  }
  const violations = styleViolations(source);
  if (violations.length) {
    throw new Error("Estilo próprio não é permitido (" + violations.join(", ") + "). Use as primitivas, as classes da prévia e só var(--v-*) em style.");
  }
  // Transpile in memory. Imports are never resolved against the server filesystem.
  const module = buildSync({
    stdin: { contents: source, loader: "tsx" }, bundle: false, write: false, metafile: true, format: "esm",
    jsxFactory: "React.createElement", jsxFragment: "React.Fragment", target: "es2022", logLevel: "silent",
  });
  const metadata = Object.values(module.metafile?.outputs ?? {})[0];
  if (!metadata?.exports.includes("default") || metadata.imports.some(({ path, kind }) =>
    path !== "react" || kind !== "import-statement")) {
    throw new Error('Exporte um componente padrão e use somente imports estáticos de "react".');
  }
  const code = module.outputFiles[0]?.text;
  if (!code) throw new Error("O módulo compilado está vazio.");
  const compiled = transformSync(code, { format: "cjs", target: "es2022" }).code;
  return { title, source, compiled };
}

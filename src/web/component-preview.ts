import { randomBytes } from "node:crypto";
import { buildSync } from "esbuild";
import { projectFile } from "../projectFiles.js";
import { tokensStylesheet } from "./design-tokens.js";

const bundles = new Map<string, string>();

function runtime(file: string): string {
  const cached = bundles.get(file);
  if (cached) return cached;
  const output = buildSync({
    entryPoints: [projectFile("src/web/" + file)], bundle: true, write: false,
    minify: true, platform: "browser", define: { "process.env.NODE_ENV": '"production"' },
  }).outputFiles[0];
  if (!output) throw new Error("Preview runtime bundle is missing.");
  bundles.set(file, output.text);
  return output.text;
}

/** The HUD primitives a generated component may use without importing (preview-worker.mjs passes them in this order). */
export const previewPrimitives = ["Counter", "Toggle", "Stack", "Grid", "Frame", "Stat", "Meter", "Chart", "Table", "List", "Chip", "Alert", "Button", "Field"] as const;

// The isolated preview speaks the app's language: the tokens of design-tokens.ts, never a color of its own. The v-*
// classes draw the primitives above with the HUD kit's rules (hud.css): hairlines, pills, mono labels, grays only.
const style = tokensStylesheet() + [
  // No font file can load in the opaque frame (font-src is 'none'): the system faces stand in for the app's two.
  ':root{--font-space-grotesk:system-ui;--font-jetbrains-mono:ui-monospace}',
  'body{margin:0;padding:16px;font:15px/1.45 var(--v-font-ui);color:var(--v-fg);background:var(--v-bg)}',
  'h1,h2,h3,p{margin:0 0 .55em}.stack{display:grid;gap:12px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:10px}',
  '.card,.widget{border:var(--v-hair) solid var(--v-line);padding:12px;background:var(--v-sheet)}.widget{display:flex;align-items:center;gap:10px;margin:5px 0}',
  '.widget{flex-wrap:wrap}.widget-label{flex:1 1 100%;color:var(--v-fg-3)}.widget output{min-width:3ch;text-align:center;font-size:2rem;font-weight:650;font-variant-numeric:tabular-nums}.widget button{min-width:44px;min-height:44px}',
  'button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:var(--v-focus-w) solid var(--v-focus);outline-offset:var(--v-focus-off)}',
  '.metric{font-size:1.65em;font-weight:650}.muted,.v-muted{color:var(--v-fg-3)}.accent{color:var(--v-fg)}button{color:inherit;background:transparent;border:var(--v-hair) solid var(--v-line-ui);border-radius:var(--v-pill);font:inherit;padding:2px 12px;cursor:pointer}',
  'table{width:100%;border-collapse:collapse}td,th{text-align:start;border-bottom:var(--v-hair) solid var(--v-line);padding:6px}',
  'input,select,textarea{font:inherit;color:var(--v-fg);background:var(--v-bg);border:var(--v-hair) solid var(--v-line-ui);padding:8px 10px;min-height:var(--v-target)}',
  '.v-label{font:var(--v-t-label)/1.4 var(--v-font-mono);letter-spacing:var(--v-track-label);text-transform:uppercase;color:var(--v-fg-3);margin:0}',
  '.v-stack{display:flex;flex-direction:column;gap:var(--v-s4)}.v-stack[data-direction=row]{flex-direction:row;flex-wrap:wrap}.v-stack[data-gap=s]{gap:var(--v-s2)}.v-stack[data-gap=l]{gap:var(--v-s6)}',
  '.v-grid{display:grid;gap:var(--v-s4);grid-template-columns:repeat(2,minmax(0,1fr))}.v-grid[data-columns="1"]{grid-template-columns:1fr}.v-grid[data-columns="3"]{grid-template-columns:repeat(3,minmax(0,1fr))}.v-grid[data-columns="4"]{grid-template-columns:repeat(4,minmax(0,1fr))}@media(max-width:480px){.v-grid{grid-template-columns:1fr!important}}',
  '.v-frame{display:grid;gap:var(--v-s3);padding:var(--v-s4);border:var(--v-hair) solid var(--v-line);background:var(--v-sheet)}.v-frame[data-tone=ativo]{border-color:var(--v-line-strong)}.v-frame[data-tone=decisao]{border-style:dashed;border-color:var(--v-line-strong)}',
  '.v-stat{display:grid;gap:var(--v-s1)}.v-stat-value{font:500 var(--v-t-xl)/1.1 var(--v-font-mono);font-variant-numeric:tabular-nums}.v-stat-unit{margin-inline-start:.3em;font-size:var(--v-t-sm);color:var(--v-fg-3)}',
  '.v-meter{display:grid;gap:var(--v-s2)}.v-meter-head{display:flex;justify-content:space-between;gap:var(--v-s2)}.v-meter-track{height:6px;border:var(--v-hair) solid var(--v-line-ui)}.v-meter-fill{display:block;height:100%;background:var(--v-fg)}',
  '.v-chart{margin:0;display:grid;gap:var(--v-s2)}.v-chart ul{list-style:none;margin:0;padding:0;display:grid;gap:var(--v-s2)}.v-chart li{display:grid;grid-template-columns:minmax(5ch,1fr) 2fr minmax(4ch,auto);gap:var(--v-s2);align-items:center;font-size:var(--v-t-sm)}',
  '.v-chart-track{height:10px;background:var(--v-fill-2)}.v-chart-bar{display:block;height:100%;background:var(--v-fg-3)}.v-chart li[data-highlight=true] .v-chart-bar{background:var(--v-fg)}',
  '.v-table{overflow-x:auto}.v-table caption{text-align:start;padding-bottom:var(--v-s2)}.v-table th{font:var(--v-t-label) var(--v-font-mono);letter-spacing:var(--v-track-label);text-transform:uppercase;color:var(--v-fg-3)}',
  '.v-list{list-style:none;margin:0;padding:0}.v-list li{display:flex;justify-content:space-between;gap:var(--v-s3);padding:var(--v-s2) 0;border-bottom:var(--v-hair) solid var(--v-line-deco)}',
  '.v-chip{display:inline-flex;align-self:flex-start;justify-self:start;width:max-content;align-items:center;gap:var(--v-s1);padding:2px var(--v-s2);border:var(--v-hair) solid var(--v-line-ui);border-radius:var(--v-pill)}.v-chip[data-tone=ativo]{border-color:var(--v-fg);color:var(--v-fg)}.v-chip[data-tone=aguardando]{border-style:dashed}.v-chip[data-tone=falha]{background:var(--v-invert-bg);color:var(--v-invert-fg);border-color:var(--v-invert-bg)}',
  '.v-alert{display:grid;justify-items:start;gap:var(--v-s2);padding:var(--v-s3) var(--v-s4);border:var(--v-hair) solid var(--v-line-ui)}.v-alert[data-tone=decisao]{border-style:dashed}.v-alert[data-tone=falha]{background:var(--v-invert-bg);color:var(--v-invert-fg)}.v-alert-title{margin:0;font-weight:600}',
  // Inside the inverted block every button inverts too: a white button on white would vanish.
  '.v-alert[data-tone=falha] .v-button{background:var(--v-invert-fg);color:var(--v-invert-bg);border-color:var(--v-invert-fg)}.v-alert[data-tone=falha] .v-button:is([data-variant=secondary],[data-variant=quiet]){background:transparent;color:var(--v-invert-fg)}.v-alert[data-tone=falha] .v-button[data-variant=secondary]{border-color:var(--v-invert-fg)}',
  '.v-button{min-height:var(--v-target);padding:0 var(--v-s5);background:var(--v-invert-bg);color:var(--v-invert-fg);border-color:var(--v-invert-bg)}.v-button[data-variant=secondary]{background:transparent;color:var(--v-fg);border-color:var(--v-line-ui)}.v-button[data-variant=quiet]{background:transparent;color:var(--v-fg);border-color:transparent}',
  '.v-field{display:grid;gap:var(--v-s1)}.v-field label{color:var(--v-fg-2)}',
].join("");

export function previewDocument(compiled: string) {
  const nonce = randomBytes(18).toString("base64");
  const policy = [
    "sandbox allow-scripts", "default-src 'none'", "base-uri 'none'", "form-action 'none'",
    "frame-src 'none'", "object-src 'none'", "frame-ancestors 'self'",
    "script-src 'nonce-" + nonce + "'", "style-src 'unsafe-inline'", "worker-src blob:",
  ].join("; ");
  // This string becomes a worker program, never a script in the DOM realm.
  const worker = runtime("preview-worker.mjs") +
    "\nglobalThis.loadVoidComponent = function(require, module, exports, React, " + previewPrimitives.join(", ") + ") {\n" +
    compiled + "\n;return module.exports.default ?? (typeof Component === 'function' ? Component : undefined);\n};";
  const payload = JSON.stringify(worker).replace(/</g, "\\u003c");
  return {
    policy,
    html: '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
      '<title>Prévia isolada</title><style>' + style + '</style><main id="preview"></main>' +
      '<script type="application/json" id="worker-source">' + payload + '</script>' +
      '<script nonce="' + nonce + '">' + runtime("preview-frame.mjs") + '</script></html>',
  };
}

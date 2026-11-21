/**
 * The pronunciation dictionary of VOID's voice. Edit freely: it changes only what is spoken, never what is shown.
 *
 * - `acronyms`: matched in UPPER CASE only, as whole words ("API" is read, "api" in a path is not touched).
 * - `terms`: matched in any case, as whole words; keys may contain dots ("Next.js").
 *
 * Values are written the way a pt-BR voice should say them. After editing, restart the server (ElevenLabs) and
 * rebuild the web app (npm run build:web) for the browser's own voice.
 */
export const acronyms: Readonly<Record<string, string>> = Object.freeze({
  API: "a pê í",
  APIs: "a pê ís",
  URL: "u erre éle",
  URLs: "u erre éles",
  CPU: "cê pê u",
  GPU: "gê pê u",
  SQL: "ésse quê éle",
  LTS: "éle tê ésse",
  HTML: "agá tê ême éle",
  CSS: "cê ésse ésse",
  HTTP: "agá tê tê pê",
  HTTPS: "agá tê tê pê ésse",
  JSON: "djêison",
  PDF: "pê dê éfe",
  USB: "u ésse bê",
  RAM: "râm",
  SSD: "ésse ésse dê",
  UI: "u í",
  UX: "u xis",
  IA: "i á",
  LLM: "éle éle ême",
  TTS: "tê tê ésse",
  CLI: "cê éle í",
  SDK: "ésse dê cá",
  PR: "pê erre",
});

export const terms: Readonly<Record<string, string>> = Object.freeze({
  "Void": "Vóid",
  "workspace": "uórk spêis",
  "Next.js": "Nékst djêi ésse",
  "Node.js": "Nôud djêi ésse",
  "TypeScript": "Táip script",
  "JavaScript": "Djáva script",
  "GitHub": "Guít Râb",
  "ElevenLabs": "Ilêven Labs",
  "OpenRouter": "Ôpen Ráuter",
  "Tavily": "Távili",
  "Remix": "Rímix",
  "React": "Riéct",
  "frontend": "frônt énd",
  "backend": "béc énd",
  "deploy": "diplói",
  "commit": "comít",
  "streaming": "strímin",
  "feedback": "fídbéc",
  "npm": "ene pê ême",
});

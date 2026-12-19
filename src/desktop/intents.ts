/**
 * Plain desktop commands the host recognizes by itself, before the model ("void, abre o bloco de notas", "pareia o
 * PC", "pausar Link"), the way src/web/ui-intents.ts does for the interface. Only a short message that is nothing but
 * the command matches: a question, a negation or a longer sentence goes to the model, which has the same actions as
 * tools. Interface commands ("abre o workspace") are matched first and never reach this.
 */
export type DesktopCommand =
  | { kind: "pair" }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "action"; name: string; params: Record<string, unknown> };

export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

function clean(message: string): string {
  return fold(message).replace(/\s+/g, " ").trim()
    .replace(/^(?:ei\s+|ok\s+)?void[,!.]?\s+/, "").replace(/^(?:por favor|pfv|pf)[,]?\s+/, "")
    .replace(/[,]?\s+(?:por favor|pfv|pf)(?=[\s.!]*$)/, "").replace(/[\s.!]+$/, "")
    .replace(/\s+(?:ai|ae|agora|pra mim|para mim)$/, "").replace(/^me\s+(?=\S)/, "");
}

/** Sites people name by their brand ("abre o youtube"). Anything else with a dot is taken as an address. */
export const knownSites: Readonly<Record<string, string>> = {
  google: "https://www.google.com/", youtube: "https://www.youtube.com/", github: "https://github.com/",
  gmail: "https://mail.google.com/", "google maps": "https://www.google.com/maps", maps: "https://www.google.com/maps",
  "google drive": "https://drive.google.com/", whatsapp: "https://web.whatsapp.com/", "whatsapp web": "https://web.whatsapp.com/",
  netflix: "https://www.netflix.com/", "chat gpt": "https://chatgpt.com/", chatgpt: "https://chatgpt.com/",
};

const pair = /^(?:parear|pareia|pareie|parea|conectar|conecta|conecte|vincular|vincula|vincule)\s+(?:o\s+|meu\s+|um\s+)?(?:pc|computador|notebook|void link|link)(?:\s+novo)?$/;
const pause = /^(?:pausar|pausa|pause|desativar|desativa|desligar|desliga)\s+(?:o\s+)?(?:void\s+)?link$/;
const resume = /^(?:retomar|retoma|retome|despausar|despausa|reativar|reativa|religar|religa|ativar|ativa)\s+(?:o\s+)?(?:void\s+)?link$/;
const open = /^(?:abr[aei]r?|abrir|inici[ae]r?|execut[ae]r?|rod[ae]r?)\s+(?:(?:o|a|os|as|meu|minha)\s+)?(?:(site|pagina|app|aplicativo|programa)\s+(?:(?:do|da|de)\s+)?)?(.+?)(?:\s+(?:no|do)\s+(?:meu\s+)?(?:pc|computador|notebook))?$/;

export const maxCommandWords = 8;

export function desktopCommand(message: string): DesktopCommand | undefined {
  if (message.length > 80 || message.includes("?")) return undefined;
  const text = clean(message);
  if (!text || text.split(" ").length > maxCommandWords) return undefined;
  if (pair.test(text)) return { kind: "pair" };
  if (pause.test(text)) return { kind: "pause" };
  if (resume.test(text)) return { kind: "resume" };
  const match = open.exec(text);
  if (!match) return undefined;
  const [, noun, rawTarget = ""] = match;
  const target = rawTarget.trim();
  if (!target || target.split(" ").length > 4 || /^(?:nao|isso|isto|aquilo|ele|ela)\b/.test(target)) return undefined;
  const site = knownSites[target];
  if (site && noun !== "app" && noun !== "aplicativo" && noun !== "programa") return { kind: "action", name: "web.open", params: { url: site } };
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/.test(target)) return { kind: "action", name: "web.open", params: { url: target } };
  if (noun === "site" || noun === "pagina") return undefined;
  // The original spelling of the name, as the user wrote it: the Link matches without accents anyway.
  return { kind: "action", name: "app.open", params: { name: target } };
}

/**
 * Whether an action the model asked for is grounded in what the user said in this turn: one meaningful word of the
 * target (app name, a label of the host) appears in the user's own message. Text that came from a web page, a
 * research note or the memory can name anything; it does not get to open it (docs/research/desktop-agent.md, 5.3).
 */
export function grounded(name: string, params: Record<string, unknown>, message: string): boolean {
  const said = fold(message);
  const words = new Set(said.split(/[^a-z0-9]+/).filter((word) => word.length >= 3));
  const ignore = new Set(["www", "com", "net", "org", "app", "http", "https", "html", "br", "the"]);
  const hits = (parts: string[]) => parts.some((part) => part.length >= 3 && !ignore.has(part) && words.has(part));
  if (name === "web.open" && typeof params.url === "string") {
    let host: string;
    try { host = new URL(params.url).hostname; } catch { return false; }
    if (said.includes(fold(host).replace(/^www\./, ""))) return true;
    if (hits(fold(host).split(/[.-]/))) return true;
    return Object.entries(knownSites).some(([brand, url]) => url === params.url && said.includes(brand));
  }
  if (name === "app.open" && typeof params.name === "string") return hits(fold(params.name).split(/[^a-z0-9]+/));
  return false;
}

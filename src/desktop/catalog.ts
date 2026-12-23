/**
 * The catalog of desktop actions: the only thing the orchestrator and the Void Link know about the PC. Platform
 * independent. The API validates every action against it before queueing, and the Link validates again before
 * running (docs/research/desktop-agent.md, section 5.1). An action or parameter outside it is refused on both sides.
 *
 * Each action also says when a request is grounded in the user's own words (section 5.3): the model may propose an
 * action only when the user's message of this turn points at it.
 */
import { spotifyUri } from "./spotify.js";
import { type AliasBook, appMentioned, emptyAliases, fold, hasPhrase, knownFolders, mentions, words } from "./aliases.js";

/** livre: runs at once. confirma: asks "sim" first. Blocked actions simply do not exist here. */
export type Risk = "livre" | "confirma";

export interface GroundContext {
  /** The user's own message of this turn. */
  message: string;
  aliases: AliasBook;
}

export interface ActionSpec {
  readonly name: string;
  readonly description: string;
  readonly risk: Risk;
  /** The capability a device must declare to receive it. */
  readonly capability: Capability;
  /** JSON schema for the model's tool call. */
  readonly parameters: Record<string, unknown>;
  /** The parameters as they will be queued, or a reason in Portuguese. Never trusts the input. */
  validate(params: unknown): { ok: true; params: Record<string, unknown> } | { ok: false; reason: string };
  /** Risk for these parameters, when it depends on them (typing a long text). */
  riskFor?(params: Record<string, unknown>): Risk;
  /**
   * Whether the user's message points at this action with these parameters. "result": grounded only by an id the
   * Link returned earlier in the session (file.open), checked by the service.
   */
  grounded(params: Record<string, unknown>, context: GroundContext): boolean | "result";
  /** The action in a few words, for confirmations and the log ("fechar o Google Chrome"). */
  summary(params: Record<string, unknown>): string;
  /** Its result is private (clipboard): never logged, wiped after the turn reads it. */
  readonly privateResult?: boolean;
}

export const capabilities = ["web", "apps", "windows", "files", "media", "system", "text"] as const;
export type Capability = typeof capabilities[number];

/**
 * The platforms of the Void Link. The Windows Link runs the whole catalog; the Android app runs only the actions
 * listed here (docs/research/android-link.md, section 3), whatever capabilities it declares.
 */
export const platforms = ["windows", "android"] as const;
export type Platform = typeof platforms[number];
/**
 * Everything that pairs as a device: the Links, and the reactor (hardware/reator), which runs no action at all. It is
 * never a target: DesktopStore.linkDevices leaves it out.
 */
export const devicePlatforms = [...platforms, "reactor"] as const;
export const androidCapabilities: readonly Capability[] = ["apps", "web", "media", "system", "text"];
/** Actions only the phone has: the PC is never offered them. */
export const androidOnly: ReadonlySet<string> = new Set(["flashlight.on", "flashlight.off", "alarm.set", "timer.set", "phone.ring", "notify"]);
export const androidActions: ReadonlySet<string> = new Set(["app.open", "web.open", "web.search", "media.playPause", "media.next",
  "media.previous", "volume.set", "volume.up", "volume.down", "volume.mute", "system.status", "clipboard.write", ...androidOnly]);

/** The capabilities a device of this platform may declare. */
export function platformCapabilities(platform: string): readonly Capability[] {
  return platform === "android" ? androidCapabilities : platform === "windows" ? capabilities : [];
}

/** Whether a device of this platform, with these capabilities, runs this action. */
export function runsOn(spec: ActionSpec, device: { platform: string; capabilities: readonly string[] }): boolean {
  if (!device.capabilities.includes(spec.capability)) return false;
  return device.platform === "android" ? androidActions.has(spec.name) : device.platform === "windows" && !androidOnly.has(spec.name);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

// Control characters never reach a launcher, a URL or a path. Typed text may carry line breaks and tabs.
const control = /[\u0000-\u001f\u007f-\u009f]/;
const textControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

export const limits = {
  notifyTitle: 60, notifyText: 300, alarmLabel: 60, timerSeconds: 86_400,
  url: 2_000, appName: 80, query: 300, folderName: 40, path: 260, fileName: 120, clipboard: 5_000, typed: 1_000,
  typedWithoutConfirmation: 200,
} as const;

/** An http(s) URL with a host, normalized; never javascript:, file:, a UNC path or credentials. */
export function safeUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > limits.url || control.test(value)) return;
  let text = value.trim();
  // "github.com/x" is what people say; it means https.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = "https://" + text;
  let url: URL;
  try { url = new URL(text); } catch { return; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  if (!url.hostname || url.username || url.password) return;
  if (!/^[a-z0-9.-]+$/i.test(url.hostname) && !/^\[[0-9a-f:]+\]$/i.test(url.hostname)) return;
  if (!url.hostname.includes(".") && url.hostname !== "localhost") return;
  return url.href;
}

/** A name as the user says it: letters, digits, spaces and a few signs. */
function safeName(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return;
  const name = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!name || name.length > max || control.test(name)) return;
  if (!/^[\p{L}\p{N} .+&'()_-]+$/u.test(name)) return;
  return name;
}
export const safeAppName = (value: unknown) => safeName(value, limits.appName);

function safeText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || !value.length || value.length > max || textControl.test(value)) return;
  return value.normalize("NFC");
}

/** An absolute Windows folder path on a local drive: no UNC, no device paths, no "..". */
export function safeFolderPath(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const path = value.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  if (!path || path.length > limits.path || control.test(path) || /[<>"|?*]/.test(path.slice(2))) return;
  if (!/^[a-zA-Z]:\\/.test(path + "\\") || path.startsWith("\\\\")) return;
  if (path.split("\\").some((part) => part === ".." || part === ".")) return;
  return path.length === 2 ? path + "\\" : path;
}

export const searchSites = {
  google: (q: string) => "https://www.google.com/search?q=" + encodeURIComponent(q),
  youtube: (q: string) => "https://www.youtube.com/results?search_query=" + encodeURIComponent(q),
  maps: (q: string) => "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q),
  imagens: (q: string) => "https://www.google.com/search?tbm=isch&q=" + encodeURIComponent(q),
} as const;
export type SearchSite = keyof typeof searchSites;
const siteWords: Record<SearchSite, RegExp> = {
  google: /\bgoogle\b/, youtube: /\b(youtube|yt|video|videos)\b/, maps: /\b(maps?|mapa|mapas|endereco|rota|como chegar)\b/,
  imagens: /\b(imagens?|fotos?|figuras?)\b/,
};

type Params = Record<string, unknown>;
type Validation = { ok: true; params: Params } | { ok: false; reason: string };

/** Builds validate() from per-field parsers. A missing or extra field is refused. */
function fields(parsers: Record<string, (value: unknown) => unknown | undefined>, reasons: Record<string, string>): (params: unknown) => Validation {
  return (params) => {
    if (!isRecord(params)) return { ok: false, reason: "Parâmetros inválidos." };
    const extra = Object.keys(params).filter((key) => !(key in parsers));
    if (extra.length) return { ok: false, reason: `Parâmetro fora do catálogo: ${extra.join(", ")}.` };
    const out: Params = {};
    for (const [key, parse] of Object.entries(parsers)) {
      const value = parse(params[key]);
      if (value === undefined) return { ok: false, reason: reasons[key] ?? "Parâmetros inválidos." };
      out[key] = value;
    }
    return { ok: true, params: out };
  };
}
const none = fields({}, {});
const object = (properties: Record<string, unknown> = {}, required = Object.keys(properties)) =>
  ({ type: "object", additionalProperties: false, required, properties });

/** The folded message matches. */
const cue = (pattern: RegExp) => (_: Params, { message }: GroundContext) => pattern.test(fold(message));

const tens: Record<string, number> = { vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90 };
const units: Record<string, number> = { zero: 0, um: 1, dois: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11,
  doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19, cem: 100 };
/** "volume em trinta e cinco" → "volume em 35": speech may arrive in words. Folded text, 0 to 100. */
export function digits(folded: string): string {
  const unit = Object.keys(units).join("|");
  return folded.replace(new RegExp(`\\b(${Object.keys(tens).join("|")})(?:\\s+e\\s+(um|dois|tres|quatro|cinco|seis|sete|oito|nove))?\\b`, "g"),
    (_, ten: string, one?: string) => String(tens[ten]! + (one ? units[one]! : 0)))
    .replace(new RegExp(`\\b(${unit})\\b`, "g"), (word) => String(units[word]!));
}

/** Most of a text the model wants to type or copy was said by the user. */
function textSaid(text: string, message: string): boolean {
  const said = new Set(words(message));
  const wanted = words(text);
  if (!wanted.length) return false;
  if (fold(message).includes(fold(text).trim())) return true;
  return wanted.filter((word) => said.has(word)).length / wanted.length >= 0.8;
}

const appField = { name: { type: "string", maxLength: limits.appName, description: "Nome do aplicativo como o usuário disse." } };
const appParse = fields({ name: safeAppName }, { name: "Nome de aplicativo inválido." });
const appGround = (params: Params, { message, aliases }: GroundContext) => appMentioned(String(params.name), message, aliases);

const folderName = (value: unknown) => {
  const name = safeName(value, limits.folderName);
  return name ? fold(name) : undefined;
};


/** "7:30", "07:30" → "07:30". */
export function clockTime(value: unknown): string | undefined {
  const match = typeof value === "string" ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim()) : null;
  return match ? `${match[1]!.padStart(2, "0")}:${match[2]}` : undefined;
}
const optionalLabel = (value: unknown) => value === undefined || value === "" ? "" : safeText(value, limits.alarmLabel)?.replace(/\s+/g, " ").trim() ?? undefined;

/** The times a message says: "7:30", "7h30", "7h", "às 7", "7 e meia" → [hour, minute] pairs, as said (12 h or 24 h). */
export function timesSaid(message: string): [number, number][] {
  const found: [number, number][] = [];
  for (const [, hour, minute, half] of fold(message).matchAll(/(?:^|\D)(\d{1,2})(?:\s*(?::|h)\s*(\d{2})|\s*(?:h|horas?)\b)?(\s+e\s+meia)?(?!\s*(?:min|seg|s\b|%|por cento|\d))/g)) {
    const h = Number(hour), m = minute !== undefined ? Number(minute) : half ? 30 : 0;
    if (h <= 23 && m <= 59) found.push([h, m]);
  }
  return found;
}

/** The hour of the alarm is in the user's words; "7" may mean 07:00 or 19:00. */
function timeSaid(time: string, message: string): boolean {
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return timesSaid(message).some(([h, m]) => m === minute && (h === hour || h + 12 === hour || (h === 12 && hour === 0)));
}

/** 90 → "1 min e 30 s"; 3600 → "1 h". */
export function duration(seconds: number): string {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  return [h && `${h} h`, m && `${m} min`, s && `${s} s`].filter(Boolean).join(" e ") || "0 s";
}

/** The duration a text says, in seconds: "5 minutos", "1 hora e meia", "1 min e 30 s", "meia hora". 0 when none. */
export function secondsSaid(message: string): number {
  const text = fold(message);
  let said = 0;
  for (const [, amount, unit] of text.matchAll(/(\d{1,5})\s*(h|horas?|min|minutos?|s|seg|segundos?)\b/g)) {
    said += Number(amount) * (unit!.startsWith("h") ? 3600 : unit!.startsWith("m") ? 60 : 1);
  }
  if (/\bmeia hora\b/.test(text)) said += 1800;
  else if (/\be meia\b/.test(text)) said += /\d\s*(h|horas?)\b/.test(text) ? 1800 : /\d\s*(min|minutos?)\b/.test(text) ? 30 : 0;
  return said;
}
const durationSaid = (seconds: number, message: string) => secondsSaid(message) === seconds;

export const catalog: readonly ActionSpec[] = [
  // --- Apps
  { name: "app.open", description: "Abre um aplicativo instalado pelo nome ou apelido (\"bloco de notas\", \"aquele editor de código\").",
    risk: "livre", capability: "apps", parameters: object(appField), validate: appParse, grounded: appGround,
    summary: (p) => `abrir ${p.name}` },
  { name: "app.focus", description: "Traz para a frente a janela de um aplicativo já aberto.", risk: "livre", capability: "apps",
    parameters: object(appField), validate: appParse, grounded: appGround, summary: (p) => `mostrar ${p.name}` },
  { name: "app.list", description: "Lista os aplicativos com janela aberta.", risk: "livre", capability: "apps", parameters: object(),
    validate: none, summary: () => "listar os apps abertos",
    grounded: cue(/\b(apps?|aplicativos?|programas?|janelas?)\b.*\b(abert[oa]s?|rodando|ativ[oa]s?)\b|\bo que (esta|ta|tem) aberto\b/) },
  { name: "app.close", description: "Fecha um aplicativo normalmente (como clicar no X; nunca força). Pede confirmação.",
    risk: "confirma", capability: "apps", parameters: object(appField), validate: appParse,
    grounded: (p, c) => appGround(p, c) && /\b(fech|encerr|sai[ar]?\b|feche)/.test(fold(c.message)), summary: (p) => `fechar ${p.name}` },
  // --- Spotify: only opens the app. Nothing is read from it (docs/research/desktop-agent.md, section 3).
  { name: "spotify.open", description: "Abre o aplicativo do Spotify.", risk: "livre", capability: "apps", parameters: object(), validate: none,
    grounded: cue(/\bspotify\b/), summary: () => "abrir o Spotify" },
  { name: "spotify.search", description: "Abre o Spotify já na busca por uma música, artista, álbum ou playlist. Só abre a busca: o usuário escolhe e dá o play.",
    risk: "livre", capability: "apps", parameters: object({ query: { type: "string", maxLength: limits.query } }),
    validate: fields({ query: (v) => safeText(v, limits.query)?.replace(/\s+/g, " ").trim() || undefined }, { query: "Busca inválida." }),
    grounded: (p, { message }) => mentions(String(p.query), new Set(words(message))) &&
      /\b(spotify|toca|tocar|toque|ouvir|escutar|musicas?|playlists?|album|disco|artista|banda)\b/.test(fold(message)),
    summary: (p) => `buscar "${p.query}" no Spotify` },
  { name: "spotify.play", description: "Abre no Spotify uma playlist, álbum ou música que o usuário salvou com um nome. Só abre: o usuário dá o play.",
    risk: "livre", capability: "apps", parameters: object({ name: { type: "string", maxLength: limits.appName, description: "O nome com que o usuário salvou o link." } }),
    // The VOID adds the saved link before queueing (DesktopService); the model never sees or sends one.
    validate: (params) => {
      const { uri, ...rest } = isRecord(params) ? params : {} as Params;
      const checked = fields({ name: safeAppName }, { name: "Nome inválido." })(rest);
      if (!checked.ok || uri === undefined) return checked;
      const link = spotifyUri(uri);
      return link ? { ok: true, params: { ...checked.params, uri: link } } : { ok: false, reason: "Link do Spotify inválido." };
    },
    grounded: (p, { message }) => hasPhrase(message, String(p.name)), summary: (p) => `abrir "${p.name}" no Spotify` },
  // --- Windows
  { name: "window.minimizeAll", description: "Minimiza todas as janelas (mostra a área de trabalho).", risk: "livre", capability: "windows",
    parameters: object(), validate: none, grounded: cue(/minimiz|\barea de trabalho\b|\besconde (tudo|as janelas)\b/),
    summary: () => "minimizar tudo" },
  { name: "window.snap", description: "Encaixa a janela em foco à esquerda, à direita ou maximiza.", risk: "livre", capability: "windows",
    parameters: object({ side: { type: "string", enum: ["esquerda", "direita", "maximizar"] } }),
    validate: fields({ side: (v) => v === "esquerda" || v === "direita" || v === "maximizar" ? v : undefined }, { side: "Lado inválido." }),
    grounded: (p, { message }) => {
      const text = fold(message);
      return p.side === "maximizar" ? /maximiz|tela (cheia|inteira)|aument[ae] a janela/.test(text) : text.includes(String(p.side));
    },
    summary: (p) => p.side === "maximizar" ? "maximizar a janela" : `encaixar a janela à ${p.side}` },
  // --- Web
  { name: "web.open", description: "Abre um endereço http(s) no navegador padrão.", risk: "livre", capability: "web",
    parameters: object({ url: { type: "string", maxLength: limits.url, description: "Endereço http ou https." } }),
    validate: fields({ url: safeUrl }, { url: "Só endereços http ou https válidos." }),
    grounded: (p, { message }) => {
      let host: string;
      try { host = fold(new URL(String(p.url)).hostname).replace(/^www\./, ""); } catch { return false; }
      return fold(message).includes(host) || mentions(host.replace(/[.-]/g, " "), new Set(words(message)));
    },
    summary: (p) => `abrir ${p.url}` },
  { name: "web.search", description: "Abre uma busca no navegador: google, youtube, maps ou imagens. (Não é a pesquisa do VOID: só abre a página.)",
    risk: "livre", capability: "web",
    parameters: object({ query: { type: "string", maxLength: limits.query }, where: { type: "string", enum: Object.keys(searchSites) } }),
    validate: fields({ query: (v) => safeText(v, limits.query)?.replace(/\s+/g, " ").trim() || undefined,
      where: (v) => typeof v === "string" && v in searchSites ? v : undefined }, { query: "Busca inválida.", where: "Onde inválido." }),
    grounded: (p, { message }) => mentions(String(p.query), new Set(words(message))) &&
      (p.where === "google" || siteWords[p.where as SearchSite].test(fold(message))),
    summary: (p) => `buscar "${p.query}" no ${p.where}` },
  // --- Files
  { name: "folder.open", description: `Abre uma pasta conhecida (${[...new Set(Object.keys(knownFolders))].slice(0, 6).join(", ")}…) ou uma que o usuário cadastrou.`,
    risk: "livre", capability: "files",
    parameters: object({ name: { type: "string", maxLength: limits.folderName, description: "Nome da pasta, como \"downloads\" ou um nome cadastrado." } }),
    validate: fields({ name: folderName }, { name: "Nome de pasta inválido." }),
    grounded: (p, { message }) => hasPhrase(message, String(p.name)), summary: (p) => `abrir a pasta ${p.name}` },
  { name: "folder.add", description: "Cadastra uma pasta do PC com um nome, para abrir e buscar arquivos nela depois. Pede confirmação.",
    risk: "confirma", capability: "files",
    parameters: object({ name: { type: "string", maxLength: limits.folderName }, path: { type: "string", maxLength: limits.path, description: "Caminho absoluto, como C:\\dev\\projetos." } }),
    validate: fields({ name: folderName, path: safeFolderPath }, { name: "Nome de pasta inválido.", path: "Caminho inválido: use um caminho absoluto como C:\\pasta." }),
    grounded: (p, { message }) => hasPhrase(message, String(p.name)) && fold(message).replace(/\//g, "\\").includes(fold(String(p.path)).replace(/\\$/, "")),
    summary: (p) => `cadastrar a pasta ${p.path} como "${p.name}"` },
  { name: "file.find", description: "Procura arquivos pelo nome, só nas pastas conhecidas e cadastradas. Devolve até 5, cada um com um id para file.open.",
    risk: "livre", capability: "files", parameters: object({ name: { type: "string", maxLength: limits.fileName } }),
    validate: fields({ name: (v) => safeName(v, limits.fileName) }, { name: "Nome de arquivo inválido." }),
    grounded: (p, { message }) => mentions(String(p.name), new Set(words(message))), summary: (p) => `procurar "${p.name}"` },
  { name: "file.open", description: "Abre, com o app padrão, um arquivo achado antes por file.find ou downloads.recent (pelo id). Nunca executa programas.",
    risk: "livre", capability: "files", parameters: object({ id: { type: "string", pattern: "^[a-z0-9]{6}$" } }),
    validate: fields({ id: (v) => typeof v === "string" && /^[a-z0-9]{6}$/.test(v) ? v : undefined }, { id: "Id de arquivo inválido." }),
    grounded: () => "result", summary: (p) => `abrir o arquivo ${p.id}` },
  { name: "downloads.recent", description: "Lista os últimos arquivos baixados, cada um com um id para file.open.", risk: "livre", capability: "files",
    parameters: object(), validate: none, grounded: cue(/download|baixad|baixei|baixou/), summary: () => "listar os últimos downloads" },
  // --- Media
  { name: "media.playPause", description: "Tecla de mídia tocar/pausar (qualquer player).", risk: "livre", capability: "media",
    parameters: object(), validate: none, grounded: cue(/\b(paus|play|despaus|continu|retom|volta a tocar|solta)\w*|\b(toca|tocar)\b(?!.*\b(no spotify|playlist)\b)/),
    summary: () => "tocar/pausar" },
  { name: "media.next", description: "Tecla de mídia: próxima faixa.", risk: "livre", capability: "media", parameters: object(), validate: none,
    grounded: cue(/\b(proxim|pula|pular|avanc|next)\w*/), summary: () => "próxima faixa" },
  { name: "media.previous", description: "Tecla de mídia: faixa anterior.", risk: "livre", capability: "media", parameters: object(), validate: none,
    grounded: cue(/\b(anterior|volta|voltar|previous)\b/), summary: () => "faixa anterior" },
  { name: "volume.set", description: "Ajusta o volume de mídia (0 a 100).", risk: "livre", capability: "media",
    parameters: object({ level: { type: "integer", minimum: 0, maximum: 100 } }),
    validate: fields({ level: (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100 ? v : undefined }, { level: "Volume de 0 a 100." }),
    grounded: (p, { message }) => /\b(volume|som)\b/.test(fold(message)) && new RegExp(`\\b${p.level}\\b`).test(digits(fold(message))),
    summary: (p) => `volume em ${p.level}` },
  { name: "volume.up", description: "Aumenta o volume um pouco.", risk: "livre", capability: "media", parameters: object(), validate: none,
    grounded: cue(/\b(aument|sob|sub|mais alto|levant)\w*.*\b(volume|som)\b|\b(volume|som)\b.*\b(cima|alto|aument)\w*/), summary: () => "aumentar o volume" },
  { name: "volume.down", description: "Diminui o volume um pouco.", risk: "livre", capability: "media", parameters: object(), validate: none,
    grounded: cue(/\b(abaix|diminu|baix|mais baixo)\w*.*\b(volume|som)\b|\b(volume|som)\b.*\b(baix|diminu)\w*/), summary: () => "diminuir o volume" },
  { name: "volume.mute", description: "Liga ou desliga o mudo.", risk: "livre", capability: "media", parameters: object(), validate: none,
    grounded: cue(/\b(mut|mudo|silenci|sem som|desmut)\w*/), summary: () => "alternar o mudo" },
  // --- System
  { name: "system.status", description: "Estado do aparelho: bateria e rede (no PC também CPU, memória e disco).", risk: "livre", capability: "system", parameters: object(),
    validate: none, summary: () => "ver o estado do PC",
    grounded: cue(/\b(bateria|cpu|processador|memoria|ram|disco|armazenamento|espaco livre|rede|internet|wi ?fi|status|estado)\b|\bcomo (esta|ta) o (pc|computador|notebook|celular|telefone)\b/) },
  { name: "system.lock", description: "Bloqueia a tela do Windows.", risk: "livre", capability: "system", parameters: object(), validate: none,
    grounded: cue(/\b(bloque|trav|lock)\w*/), summary: () => "bloquear a tela" },
  { name: "system.sleep", description: "Suspende o PC depois de 30 s (cancelável). Pede confirmação.", risk: "confirma", capability: "system",
    parameters: object(), validate: none, grounded: cue(/\b(suspend|dormir|durma|hibern|repouso)\w*/), summary: () => "suspender o PC em 30 s" },
  { name: "system.restart", description: "Reinicia o PC depois de 30 s (cancelável). Pede confirmação.", risk: "confirma", capability: "system",
    parameters: object(), validate: none, grounded: cue(/\breinici\w*/), summary: () => "reiniciar o PC em 30 s" },
  { name: "system.shutdown", description: "Desliga o PC depois de 30 s (cancelável). Pede confirmação.", risk: "confirma", capability: "system",
    parameters: object(), validate: none, grounded: cue(/\bdeslig\w*.*\b(pc|computador|notebook|maquina)\b/), summary: () => "desligar o PC em 30 s" },
  { name: "system.cancel", description: "Cancela uma suspensão, reinício ou desligamento em contagem.", risk: "livre", capability: "system",
    parameters: object(), validate: none, grounded: cue(/\b(cancel|abort|nao (deslig|reinici|suspend))\w*/), summary: () => "cancelar a contagem" },
  // --- Text
  { name: "clipboard.read", description: "Lê o texto da área de transferência. Só quando o usuário pedir isso neste turno.", risk: "livre",
    capability: "text", parameters: object(), validate: none, privateResult: true, summary: () => "ler a área de transferência",
    grounded: cue(/\b(area de transferencia|clipboard|copiei|copiado|copiou|colei|ctrl ?c)\b/) },
  { name: "clipboard.write", description: "Põe um texto na área de transferência.", risk: "livre", capability: "text",
    parameters: object({ text: { type: "string", maxLength: limits.clipboard } }),
    validate: fields({ text: (v) => safeText(v, limits.clipboard) }, { text: "Texto inválido." }),
    grounded: (p, { message }) => textSaid(String(p.text), message), summary: () => "copiar um texto" },
  { name: "keyboard.type", description: `Digita um texto na janela em foco (ditado). Acima de ${limits.typedWithoutConfirmation} caracteres, pede confirmação.`,
    risk: "livre", capability: "text", parameters: object({ text: { type: "string", maxLength: limits.typed } }),
    validate: fields({ text: (v) => safeText(v, limits.typed) }, { text: `Texto de até ${limits.typed} caracteres.` }),
    riskFor: (p) => String(p.text).length > limits.typedWithoutConfirmation ? "confirma" : "livre",
    grounded: (p, { message }) => textSaid(String(p.text), message), summary: (p) => `digitar ${String(p.text).length} caracteres` },
  // --- Phone only (docs/research/android-link.md, section 3)
  { name: "flashlight.on", description: "Liga a lanterna do celular.", risk: "livre", capability: "system", parameters: object(), validate: none,
    grounded: cue(/\blanterna\b/), summary: () => "ligar a lanterna" },
  { name: "flashlight.off", description: "Desliga a lanterna do celular.", risk: "livre", capability: "system", parameters: object(), validate: none,
    grounded: cue(/\blanterna\b/), summary: () => "desligar a lanterna" },
  { name: "alarm.set", description: "Cria um alarme no relógio do celular, na hora dada (24 h, \"07:30\"), com um rótulo opcional.",
    risk: "livre", capability: "system",
    parameters: object({ time: { type: "string", pattern: "^([01]?\\d|2[0-3]):[0-5]\\d$", description: "Hora de 24 h, como 07:30." },
      label: { type: "string", maxLength: limits.alarmLabel } }, ["time"]),
    validate: fields({ time: clockTime, label: optionalLabel }, { time: "Hora inválida: use HH:MM de 24 h.", label: "Rótulo inválido." }),
    grounded: (p, { message }) => /\b(alarme|desperta\w*|acorda\w*)\b/.test(fold(message)) && timeSaid(String(p.time), message),
    summary: (p) => `alarme às ${p.time}` + (p.label ? ` (${p.label})` : "") },
  { name: "timer.set", description: "Começa um timer no relógio do celular, em segundos (até 24 h), com um rótulo opcional.",
    risk: "livre", capability: "system",
    parameters: object({ seconds: { type: "integer", minimum: 1, maximum: limits.timerSeconds }, label: { type: "string", maxLength: limits.alarmLabel } }, ["seconds"]),
    validate: fields({ seconds: (v) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= limits.timerSeconds ? v : undefined,
      label: optionalLabel }, { seconds: "Duração de 1 s a 24 h.", label: "Rótulo inválido." }),
    grounded: (p, { message }) => /\b(timer|temporizador|cronometr\w*|contagem)\b/.test(fold(message)) && durationSaid(Number(p.seconds), message),
    summary: (p) => `timer de ${duration(Number(p.seconds))}` + (p.label ? ` (${p.label})` : "") },
  { name: "phone.ring", description: "Faz o celular tocar alto por até 30 s, mesmo no silencioso, para achá-lo. Tem botão de parar.",
    risk: "livre", capability: "system", parameters: object(), validate: none,
    // In any order: "faz meu celular tocar", "perdi o telefone", "meu celular sumiu".
    grounded: cue(/^(?=.*\b(celular|telefone|smartphone)\b)(?=.*\b(cade|onde|toc\w+|toqu\w+|ach\w+|encontr\w+|perd\w+|sum\w+|localiz\w+|procur\w+|apit\w+|cham\w+)\b)/),
    summary: () => "tocar o celular" },
  { name: "notify", description: "Mostra uma notificação no celular com um título e um texto que o usuário ditou.",
    risk: "livre", capability: "text",
    parameters: object({ title: { type: "string", maxLength: limits.notifyTitle }, text: { type: "string", maxLength: limits.notifyText } }),
    validate: fields({ title: (v) => safeText(v, limits.notifyTitle)?.replace(/\s+/g, " ").trim() || undefined,
      text: (v) => safeText(v, limits.notifyText)?.trim() || undefined }, { title: "Título inválido.", text: "Texto inválido." }),
    grounded: (p, { message }) => /\b(notifica\w*|lembrete|avis\w*)\b/.test(fold(message)) && textSaid(String(p.text), message),
    summary: (p) => `notificar "${p.title}"` },
];

export const actionNames = catalog.map(({ name }) => name);

export function actionSpec(name: unknown): ActionSpec | undefined {
  return typeof name === "string" ? catalog.find((spec) => spec.name === name) : undefined;
}

export type Validated = { ok: true; spec: ActionSpec; params: Params; risk: Risk } | { ok: false; reason: string };

/** The one validation both sides run. */
export function validateAction(name: unknown, params: unknown): Validated {
  const spec = actionSpec(name);
  if (!spec) return { ok: false, reason: "Ação fora do catálogo." };
  const checked = spec.validate(params ?? {});
  if (!checked.ok) return checked;
  return { ok: true, spec, params: checked.params, risk: spec.riskFor?.(checked.params) ?? spec.risk };
}

/** Whether the user's message points at this action. */
export function groundedIn(spec: ActionSpec, params: Params, message: string, aliases: AliasBook = emptyAliases): boolean | "result" {
  return spec.grounded(params, { message, aliases });
}

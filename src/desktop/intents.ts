/**
 * Plain desktop commands the host recognizes by itself, before the model ("void, abre o bloco de notas", "volume 30",
 * "pareia o PC", "sim"), the way src/web/ui-intents.ts does for the interface. Only a short message that is nothing
 * but the command matches: anything longer, a negation or a different sentence goes to the model, which has the same
 * actions as tools. Interface commands ("abre o workspace", "fecha o painel") are matched first and never reach this.
 */
import { fold, knownFolders } from "./aliases.js";
import { digits, type SearchSite, secondsSaid, limits } from "./catalog.js";

export { fold };

export type DesktopCommand =
  | { kind: "pair" } | { kind: "pairPhone" } | { kind: "pause" } | { kind: "resume" }
  /** "sim" / "não": only meaningful while a confirmation is pending. */
  | { kind: "answer"; yes: boolean }
  | { kind: "alias"; alias: string; target: string } | { kind: "unalias"; alias: string } | { kind: "aliases" }
  /** "toca foco": a saved Spotify link, or a search when Spotify was named. */
  | { kind: "play"; name: string; spotify: boolean; saved: boolean }
  | { kind: "action"; name: string; params: Record<string, unknown> };

export function clean(message: string): string {
  return fold(message).replace(/\s+/g, " ").trim()
    .replace(/^(?:ei\s+|ok\s+)?void[,!.]?\s+/, "").replace(/^(?:por favor|pfv|pf)[,]?\s+/, "")
    .replace(/[,]?\s+(?:por favor|pfv|pf)(?=[\s.!?]*$)/, "").replace(/[\s.!]+$/, "")
    .replace(/\s+(?:ai|ae|agora|pra mim|para mim)(?=[?]?$)/, "").replace(/^me\s+(?=\S)/, "");
}

/** Sites people name by their brand ("abre o youtube"). Anything else with a dot is taken as an address. */
export const knownSites: Readonly<Record<string, string>> = {
  google: "https://www.google.com/", youtube: "https://www.youtube.com/", github: "https://github.com/",
  gmail: "https://mail.google.com/", "google maps": "https://www.google.com/maps", maps: "https://www.google.com/maps",
  "google drive": "https://drive.google.com/", "whatsapp web": "https://web.whatsapp.com/",
  netflix: "https://www.netflix.com/", "chat gpt": "https://chatgpt.com/", chatgpt: "https://chatgpt.com/",
};

const action = (name: string, params: Record<string, unknown> = {}): DesktopCommand => ({ kind: "action", name, params });
const pc = "(?:o\\s+|meu\\s+)?(?:pc|computador|notebook)";

/** "meu celular", "o telefone": the phone itself, not where a music plays. */
const ownPhone = "(?:o\\s+)?(?:meu\\s+)?(?:celular|telefone|smartphone|cel)";

const fixed: readonly [RegExp, DesktopCommand][] = [
  [/^(?:parear|pareia|pareie|parea|conectar|conecta|conecte|vincular|vincula|vincule)\s+(?:o\s+|meu\s+|um\s+)?(?:celular|telefone|android|smartphone)(?:\s+novo)?$/, { kind: "pairPhone" }],
  [/^(?:parear|pareia|pareie|parea|conectar|conecta|conecte|vincular|vincula|vincule)\s+(?:o\s+|meu\s+|um\s+)?(?:pc|computador|notebook|void link|link)(?:\s+novo)?$/, { kind: "pair" }],
  [/^(?:pausar|pausa|pause|desativar|desativa|desligar|desliga)\s+(?:o\s+)?(?:void\s+)?link$/, { kind: "pause" }],
  [/^(?:retomar|retoma|retome|despausar|despausa|reativar|reativa|religar|religa|ativar|ativa)\s+(?:o\s+)?(?:void\s+)?link$/, { kind: "resume" }],
  [/^(?:sim|s|pode|pode sim|pode ir|confirmo|confirma|confirmado|isso|isso mesmo|ok|manda|manda ver|faz|faz isso|claro)$/, { kind: "answer", yes: true }],
  [/^(?:nao|n|cancela|cancelar|deixa|deixa pra la|esquece|nao precisa|melhor nao|para)$/, { kind: "answer", yes: false }],
  [/^(?:quais sao |mostra |lista )?(?:os |meus )?apelidos(?: do pc)?$/, { kind: "aliases" }],
  // The phone (docs/research/android-link.md, section 3).
  [/^(?:liga|ligar|acende|acender|ativa|ativar)\s+(?:a\s+)?lanterna$/, action("flashlight.on")],
  [/^(?:desliga|desligar|apaga|apagar|desativa|desativar)\s+(?:a\s+)?lanterna$/, action("flashlight.off")],
  [new RegExp(`^(?:cade|onde (?:esta|ta|anda|foi parar|(?:eu )?(?:deixei|coloquei|botei))|(?:faz|faca|fazer)\\s+(?:tocar|apitar)|toca|tocar|toque|chama|chamar|` +
    `acha|achar|ache|encontra|encontrar|encontre|localiza|localizar|procura|procurar|(?:ajuda|ajude) a (?:achar|encontrar|procurar)|(?:eu )?perdi|` +
    `(?:eu )?nao (?:acho|encontro|sei onde (?:esta|ta|deixei)))\\s+${ownPhone}(?:\\s+(?:bem )?alto)?\\??$`), action("phone.ring")],
  [new RegExp(`^(?:faz|faca|fazer|bota|poe|coloca|manda)\\s+${ownPhone}\\s+(?:(?:pra|para)\\s+)?(?:tocar|apitar|chamar)(?:\\s+(?:bem )?alto)?$`), action("phone.ring")],
  [new RegExp(`^${ownPhone}\\s+(?:sumiu|desapareceu)$`), action("phone.ring")],
  [/^(?:minimiza|minimizar|minimize)\s+(?:tudo|todas as janelas)$|^mostra a area de trabalho$/, action("window.minimizeAll")],
  [/^(?:encaixa|joga|manda|coloca|poe)\s+(?:a\s+)?janela\s+(?:na|pra|para a|a)\s+esquerda$/, action("window.snap", { side: "esquerda" })],
  [/^(?:encaixa|joga|manda|coloca|poe)\s+(?:a\s+)?janela\s+(?:na|pra|para a|a)\s+direita$/, action("window.snap", { side: "direita" })],
  [/^maximiza(?:r)?\s+(?:a\s+)?janela$/, action("window.snap", { side: "maximizar" })],
  [/^(?:pausa|pause|play|despausa|toca|continua|retoma)(?:\s+(?:a\s+musica|o\s+video|o\s+som))?$/, action("media.playPause")],
  [/^(?:proxima|pula|pular|passa)(?:\s+(?:a\s+)?(?:musica|faixa))?$|^proxima (?:musica|faixa)$/, action("media.next")],
  [/^(?:musica|faixa) anterior$|^volta (?:a|uma) (?:musica|faixa)$/, action("media.previous")],
  [/^(?:aumenta|sobe|aumentar|subir)\s+(?:o\s+)?(?:volume|som)$/, action("volume.up")],
  [/^(?:abaixa|diminui|baixa|abaixar|diminuir)\s+(?:o\s+)?(?:volume|som)$/, action("volume.down")],
  [/^(?:muta|mutar|silencia|tira o som|tira do mudo|desmuta|desmutar|mudo)$/, action("volume.mute")],
  [new RegExp(`^(?:bloqueia|bloquear|trava|travar)\\s+(?:a\\s+tela|${pc})$`), action("system.lock")],
  [new RegExp(`^(?:suspende|suspender|hiberna|hibernar|poe para dormir|bota pra dormir)\\s+${pc}$`), action("system.sleep")],
  [new RegExp(`^(?:reinicia|reiniciar|reinicie)\\s+${pc}$`), action("system.restart")],
  [new RegExp(`^(?:desliga|desligar|desligue)\\s+${pc}$`), action("system.shutdown")],
  [/^(?:cancela|cancelar|aborta|abortar)\s+(?:o\s+|a\s+)?(?:desligamento|reinicio|suspensao|contagem)$/, action("system.cancel")],
  [/^(?:(?:meus\s+)?ultimos\s+downloads|o que (?:eu\s+)?baixei(?: por ultimo)?\??)$/, action("downloads.recent")],
  [new RegExp(`^(?:como (?:esta|ta) o ${pc.replace("(?:o\\s+|meu\\s+)?", "")}|como (?:esta|ta) o (?:meu\\s+)?(?:celular|telefone)|status do ${pc.replace("(?:o\\s+|meu\\s+)?", "")}|quanto (?:de\\s+)?bateria(?: tem| ainda tem)?)\\??$`), action("system.status")],
  [/^(?:quais|que) (?:apps|aplicativos|programas|janelas) (?:estao|tao|tem) abert[oa]s\??$|^o que (?:esta|ta) aberto(?: no pc)?\??$/, action("app.list")],
  [/^(?:o que (?:eu\s+)?copiei|(?:le|ler|leia) a area de transferencia|o que tem na area de transferencia)\??$/, action("clipboard.read")],
];

const searchSpotify = /^(?:pesquisa|procura|busca|pesquisar|procurar|buscar)\s+(?:(?:no|in)\s+spotify\s+(?:por\s+)?(.+)|(?:por\s+)?(.+?)\s+no\s+spotify)$/;
const play = /^(toca|tocar|toque|ouvir|bota|poe|coloca|abre|abrir|abra)\s+(?:(?:a|o|as|os|minha|meu)\s+)*(?:(playlist|album|disco|musica|artista|podcast)\s+)?(?:(?:de|do|da)\s+)?(.+?)(\s+no\s+spotify)?$/;
const open = /^(?:abr[aei]r?|abrir|inici[ae]r?|execut[ae]r?|rod[ae]r?)\s+(?:(?:o|a|os|as|meu|minha|meus|minhas)\s+)?(?:(site|pagina|app|aplicativo|programa|pasta)\s+(?:(?:do|da|de|dos)\s+)?)?(.+?)(?:\s+(?:no|do)\s+(?:meu\s+)?(?:pc|computador|notebook))?$/;
const search = /^(?:pesquisa|procura|busca|pesquisar|procurar|buscar)\s+(?:no|na|nas|em)\s+(google|youtube|maps|mapa|mapas|imagens)\s+(?:por\s+|sobre\s+)?(.+)$/;
const searchAfter = /^(?:pesquisa|procura|busca|pesquisar|procurar|buscar)\s+(?:por\s+)?(.+?)\s+(?:no|na|nas)\s+(google|youtube|maps|mapa|imagens)$/;
const volume = /^(?:(?:coloca|poe|deixa|bota|muda|ajusta)\s+)?(?:o\s+)?volume\s+(?:em|no|para|pra|a|ate)?\s*(\d{1,3})\s*(?:%|por cento)?$/;
const close = /^(?:fecha|fechar|feche|encerra|encerrar)\s+(?:o|a|os|as)\s+(.+?)(?:\s+(?:no|do)\s+(?:meu\s+)?(?:pc|computador))?$/;
const type = /^(?:void[,!.]?\s+)?(?:digita|digite|digitar|escreve|escreva)\s+(?:ai\s+)?/i;
// Only the explicit form: "chama o João de chato" is conversation, not an alias.
const addAlias = /^(?:salva|cria|grava|salve|crie|anota)\s+(?:o\s+|um\s+)?apelido\s+(.+?)\s+(?:para|pro|pra)\s+(?:o\s+|a\s+)?(.+)$/;
const removeAlias = /^(?:esquece|apaga|remove|esqueca|apague)\s+o\s+apelido\s+(.+)$/;
const addFolder = /^(?:cadastra|cadastre|salva|salve|adiciona|adicione)\s+a\s+pasta\s+([a-z]:\\\S*|[a-z]:\/\S*)\s+como\s+(.+)$/;

const clock = "(\\d{1,2})(?:\\s*(?::|h)\\s*(\\d{2})|\\s*(?:h|horas?))?(\\s+e\\s+meia)?(\\s+da\\s+(?:manha|tarde|noite|madrugada))?";
const alarm = new RegExp(`^(?:(?:coloca|poe|bota|cria|define|liga|programa|marca)\\s+)?(?:um\\s+)?(?:alarme|despertador)\\s+(?:para\\s+(?:as\\s+)?|pras\\s+|pra\\s+|as\\s+|a\\s+)?${clock}$|^acorda(?:r)?\\s+(?:as|a)\\s+${clock}$`);
const timer = /^(?:(?:coloca|poe|bota|cria|liga|inicia|comeca|marca)\s+)?(?:um\s+)?(?:timer|temporizador)\s+(?:de\s+)?((?:\d{1,5}\s*(?:h|horas?|min|minutos?|s|seg|segundos?)(?:\s+e\s+|\s+)?)+(?:e\s+meia)?|meia hora)$/;

/** "alarme às 7 e meia da noite" → 19:30. */
function alarmTime(match: RegExpExecArray): string | undefined {
  const [hour, minute, half, part] = match[1] !== undefined ? match.slice(1, 5) : match.slice(5, 9);
  let h = Number(hour);
  const m = minute !== undefined ? Number(minute) : half ? 30 : 0;
  if (part && /tarde|noite/.test(part) && h < 12) h += 12;
  return h <= 23 && m <= 59 ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}` : undefined;
}

const siteOf = (word: string): SearchSite => word.startsWith("map") ? "maps" : word === "imagens" ? "imagens" : word as SearchSite;

export const maxCommandWords = 8;

const statusWords = /^(?:(?:qual(?: e)?|como (?:esta|ta)|quanto(?: tem)?(?: de)?|me diz|diz|mostra|ve|ver)\s+)?(?:o\s+|a\s+)?(?:nivel (?:da|de)\s+)?(?:estado|status|bateria)\??$/;
const copyWords = /^(?:(?:ei|ok)\s+)?(?:void[,!.]?\s+)?(?:copia|copie|copiar)[,:]?\s+(.+)$/is;
/** What "copia" may point at instead of dictate: the model reads those. */
const pointed = /^(?:isso|isto|aquilo|ess[ea]s?|est[ea]s?|aquel[ea]s?|o que|(?:o|a|os|as|meu|minha)\s+(?:text|link|respost|mensag|ultim|codig|enderec|email|e-mail|numer|resum|list)\w*)\b/;

/** Commands read only when the message named the device ("copia no celular olá", "estado do celular"), without its words. */
export function placedCommand(message: string): DesktopCommand | undefined {
  if (message.length > 400) return undefined;
  if (statusWords.test(clean(message))) return action("system.status");
  const text = copyWords.exec(message.trim())?.[1]?.trim().replace(/^["“'](.+)["”']$/s, "$1");
  return text && !pointed.test(fold(text)) ? action("clipboard.write", { text }) : undefined;
}

export function desktopCommand(message: string): DesktopCommand | undefined {
  if (message.length > 120) return undefined;
  const raw = message.trim();
  // Dictation keeps the user's own spelling: "digita Olá, Mundo!" types exactly that.
  const typed = type.exec(raw.replace(/^(?:ei|ok)\s+/i, ""));
  if (typed) {
    const text = raw.replace(/^(?:ei|ok)\s+/i, "").slice(typed[0].length).trim();
    return text ? action("keyboard.type", { text }) : undefined;
  }
  const text = clean(message);
  if (!text || text.split(" ").length > maxCommandWords + 2) return undefined;
  for (const [pattern, command] of fixed) if (pattern.test(text)) return command;
  // Everything else is an order, never a question.
  if (text.includes("?")) return undefined;
  const folder = addFolder.exec(text);
  if (folder) return action("folder.add", { path: folder[1]!.replace(/\//g, "\\"), name: folder[2]!.trim() });
  const alias = addAlias.exec(text);
  if (alias) {
    const [name, target] = [alias[1]!, alias[2]!];
    return name.split(" ").length <= 4 && target.split(" ").length <= 5 ? { kind: "alias", alias: name.trim(), target: target.trim() } : undefined;
  }
  const forget = removeAlias.exec(text);
  if (forget) return { kind: "unalias", alias: forget[1]!.trim() };
  if (text.split(" ").length > maxCommandWords) return undefined;
  const wake = alarm.exec(text);
  if (wake) { const time = alarmTime(wake); return time ? action("alarm.set", { time, label: "" }) : undefined; }
  const countdown = timer.exec(text);
  if (countdown) {
    const seconds = secondsSaid(countdown[1]!);
    return seconds >= 1 && seconds <= limits.timerSeconds ? action("timer.set", { seconds, label: "" }) : undefined;
  }
  const level = volume.exec(digits(text));
  if (level) return Number(level[1]) <= 100 ? action("volume.set", { level: Number(level[1]) }) : undefined;
  const found = search.exec(text);
  if (found) return action("web.search", { where: siteOf(found[1]!), query: found[2]!.trim() });
  const after = searchAfter.exec(text);
  if (after) return action("web.search", { where: siteOf(after[2]!), query: after[1]!.trim() });
  const music = searchSpotify.exec(text);
  if (music) return action("spotify.search", { query: (music[1] ?? music[2])!.trim() });
  const song = play.exec(text);
  if (song) {
    const [, verb, noun, name, spotify] = song as unknown as [string, string, string | undefined, string, string | undefined];
    const saved = noun === "playlist";
    // "abre o chrome" and "coloca o volume…" are not music; "toca foco" and "abre a playlist foco" are.
    if (spotify || saved || noun === "album" || noun === "disco" || /^(?:toca|tocar|toque|ouvir)$/.test(verb)) return { kind: "play", name: name.trim(), spotify: !!spotify, saved };
  }
  const closing = close.exec(text);
  if (closing && closing[1]!.split(" ").length <= 4) return action("app.close", { name: closing[1]!.trim() });
  // "abre o chrome no github": a page, not an app called "chrome no github".
  const page = /^abr(?:e|a|ir)\s+(?:o\s+)?(?:chrome|google chrome|navegador|edge|firefox|brave)\s+(?:no|na|em)\s+(?:o\s+|a\s+)?(?:site\s+(?:do\s+|da\s+)?)?(.+)$/.exec(text);
  if (page) {
    const url = knownSites[page[1]!] ?? (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/.test(page[1]!) ? page[1]! : undefined);
    return url ? action("web.open", { url }) : undefined;
  }
  const match = open.exec(text);
  if (!match) return undefined;
  const [, noun, rawTarget = ""] = match;
  const target = rawTarget.trim();
  if (!target || target.split(" ").length > 4 || /^(?:nao|isso|isto|aquilo|ele|ela)$/.test(target)) return undefined;
  if (noun === "pasta" || (!noun && target in knownFolders)) return action("folder.open", { name: target });
  if (target === "spotify") return action("spotify.open");
  const site = knownSites[target];
  if (site && noun !== "app" && noun !== "aplicativo" && noun !== "programa") return action("web.open", { url: site });
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/.test(target)) return action("web.open", { url: target });
  if (noun === "site" || noun === "pagina") return undefined;
  return action("app.open", { name: target });
}

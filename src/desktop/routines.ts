/**
 * Routines made by talking (docs/research/desktop-agent.md, section 4): the phrases the host understands by itself and
 * how a list of phrases becomes a list of catalog steps. A routine never holds anything outside the catalog, and every
 * new step must be something the user said in this turn.
 */
import { type AliasBook, appMentioned, bareName, fold, hasPhrase, words } from "./aliases.js";
import { actionSpec, groundedIn, validateAction } from "./catalog.js";
import { desktopLimits, type Routine, type RoutineStep } from "./DesktopStore.js";
import { clean, desktopCommand } from "./intents.js";
import { mentionsSpotifyLink, takeSpotifyLink } from "./spotify.js";

export type RoutineCommand =
  | { kind: "create"; name: string; steps: string[] } | { kind: "list" } | { kind: "show"; name: string }
  | { kind: "rename"; name: string; to: string } | { kind: "delete"; name: string }
  | { kind: "nickname"; name: string; alias: string }
  /** "tira o chrome da modo trabalho": every way to split it, since both halves may hold "da". */
  | { kind: "drop"; splits: { what: string; name: string }[] }
  | { kind: "add"; name: string; step: string }
  /** `explicit`: the user said the word "rotina". */
  | { kind: "run"; name: string; explicit: boolean }
  | { kind: "link"; name: string; uri: string } | { kind: "linkHelp" } | { kind: "links" } | { kind: "unlink"; name: string };

/** Actions that make no sense, or are not safe, inside something that runs again later. */
const notInRoutines = new Set(["file.open", "clipboard.read", "folder.add", "system.cancel"]);

const saveVerb = "(?:salva|salve|salvar|guarda|guarde|guardar|cadastra|cadastre|grava|grave|anota|anote)";
const article = "(?:(?:a|o|as|os|um|uma|essa|esse|esta|este|minha|meu)\\s+)*";
const musicNoun = "(?:(?:playlist|album|disco|musica|artista|podcast|link)\\s+)?(?:do\\s+spotify\\s+)?";
const linkForms = [
  new RegExp(`^${saveVerb}\\s+.*?§\\s*(?:como|com o nome(?: de)?|chamad[ao])\\s+(.+)$`),
  new RegExp(`^${saveVerb}\\s+${article}${musicNoun}(?:como|com o nome(?: de)?|chamad[ao])\\s+(.+?)\\s*:?\\s*§$`),
  new RegExp(`^${saveVerb}\\s+${article}${musicNoun}(.+?)\\s*[,:-]?\\s*(?:(?:com|no|pelo|nesse|neste|com esse)\\s+)?(?:(?:o|esse|este)\\s+)?(?:link\\s*)?:?\\s*§$`),
];

/** A name of a routine or a link: short, plain words. */
export function plainName(value: string): string | undefined {
  const name = value.normalize("NFC").replace(/\s+/g, " ").trim();
  return name && name.length <= 40 && /^[\p{L}\p{N} _-]+$/u.test(name) && bareName(name) ? name : undefined;
}

function linkCommand(message: string): RoutineCommand | undefined {
  if (!mentionsSpotifyLink(message) || !new RegExp(`\\b${saveVerb}\\b`).test(fold(message))) return;
  const taken = takeSpotifyLink(message);
  if (!taken) return { kind: "linkHelp" };
  const text = clean(taken.rest);
  for (const form of linkForms) {
    const name = plainName(form.exec(text)?.[1] ?? "");
    if (name && words(name).length <= 4) return { kind: "link", name: bareName(name), uri: taken.uri };
  }
  return { kind: "linkHelp" };
}

const stepVerbs = "lig|acend|apag|cri|marc|abr|toc|paus|fech|coloc|p[oõ]e|bot|aument|abaix|diminu|baix|sob|minimiz|maximiz|pesquis|procur|busc|bloque|mut|silenci|encaix|jog|digit|escrev|copi|rod|inici|execut|pul|desliga|reinici|suspend|volume|pr[oó]xima";
const between = new RegExp(`\\s*(?:[;\\n]|,|\\s(?:e\\s+)?(?:depois|ent[aã]o)\\s|\\se\\s+(?=(?:${stepVerbs})))\\s*`, "iu");

/** "abre o VS Code, abre o chrome e toca foco" → its phrases. "rock e roll" is not two steps: "e" splits only before a verb. */
export const splitSteps = (text: string) => text.split(between)
  .map((part) => part.replace(/^\s*(?:\d+[.)]\s*)?(?:(?:e|depois|por fim|em seguida)\s+)*/i, "").replace(/[.!\s]+$/, "").trim()).filter(Boolean);

/** Why a question mark matters: "o que faz a rotina X?" shows it, never runs it. */
export function routineCommand(message: string): RoutineCommand | undefined {
  if (message.length > 800) return;
  const link = linkCommand(message);
  if (link) return link;
  const text = clean(message);
  const plain = text.replace(/\?$/, "").trim();
  if (/^(?:quais sao (?:as )?minhas rotinas|quais (?:as )?rotinas (?:eu )?tenho|(?:mostra|lista|ver) (?:as )?(?:minhas )?rotinas|minhas rotinas)$/.test(plain)) return { kind: "list" };
  if (/^(?:quais sao (?:as )?minhas playlists(?: salvas)?|(?:mostra|lista) (?:as )?(?:minhas )?playlists(?: salvas)?|minhas playlists(?: salvas)?)$/.test(plain)) return { kind: "links" };
  const show = /^(?:mostra|mostre|le|leia|descreve|o que (?:faz|tem n?))\s*(?:a\s+)?rotina\s+(.+)$/.exec(plain);
  if (show) return { kind: "show", name: show[1]! };
  if (text.includes("?")) return;
  // The name and the steps keep the user's own spelling.
  const create = /^(?:(?:ei\s+|ok\s+)?void[,!.]?\s+)?(?:por favor,?\s+)?(?:cria|crie|criar|salva|salve|grava|monta|monte)\s+(?:(?:a|uma|minha|nova)\s+)*rotina\s+(?:chamada\s+)?(.+?)\s*(?::|,?\s+que\s)\s*([\s\S]+)$/i.exec(message.trim());
  if (create) {
    const name = plainName(create[1]!);
    return name ? { kind: "create", name, steps: splitSteps(create[2]!) } : undefined;
  }
  if (text.length > 160) return;
  const rename = /^(?:renomeia|renomeie|renomear|muda o nome da)\s+(?:a\s+)?rotina\s+(.+?)\s+(?:para|pra|como)\s+(.+)$/.exec(text);
  if (rename) return { kind: "rename", name: rename[1]!, to: message.trim().replace(/[.!\s]+$/, "").slice(-rename[2]!.length) };
  const remove = /^(?:apaga|apague|apagar|exclui|exclua|remove|remova|deleta|esquece)\s+(?:a\s+|minha\s+)?rotina\s+(.+)$/.exec(text);
  if (remove) return { kind: "delete", name: remove[1]! };
  const unlink = /^(?:apaga|apague|remove|remova|esquece)\s+(?:a\s+|o\s+|minha\s+)?(?:playlist|album|link)\s+(?:salv[ao]\s+)?(.+)$/.exec(text);
  if (unlink) return { kind: "unlink", name: unlink[1]! };
  const nickname = /^(?:salva|cria|grava|salve|crie)\s+(?:o\s+|um\s+)?apelido\s+(.+?)\s+(?:para|pra|pro)\s+(?:a\s+)?rotina\s+(.+)$/.exec(text);
  if (nickname) return { kind: "nickname", alias: nickname[1]!, name: nickname[2]! };
  const add = /^(?:adiciona|adicione|inclui|inclua|acrescenta|coloca|poe)\s+(.+?)\s+(?:na|a)\s+rotina\s+(.+)$/.exec(text);
  if (add) return { kind: "add", step: add[1]!, name: add[2]! };
  const drop = /^(?:tira|tire|tirar|remove|remova|apaga)\s+(.+)$/.exec(text);
  if (drop) {
    const splits = [...drop[1]!.matchAll(/\s+(?:da|do|de|na|no)\s+(?:rotina\s+)?/g)].map((at) => ({
      what: drop[1]!.slice(0, at.index).trim(), name: drop[1]!.slice(at.index + at[0].length).trim() })).filter(({ what, name }) => what && name);
    return splits.length ? { kind: "drop", splits } : undefined;
  }
  const run = /^(?:roda|rode|rodar|executa|execute|executar|inicia|inicie|iniciar|ativa|ative|ativar|liga|comeca|comecar|faz|entra\s+(?:na|no|em))\s+(?:(?:o|a|minha|meu)\s+)?(rotina\s+)?(.+)$/.exec(text);
  if (run) return { kind: "run", name: run[2]!, explicit: !!run[1] };
  return undefined;
}

export const stepSummary = (step: RoutineStep) => actionSpec(step.action)?.summary(step.params) ?? step.action;
export const stepsText = (steps: readonly RoutineStep[]) => steps.map((step, index) => `${index + 1}. ${stepSummary(step)}`).join("; ");

/** One phrase as a catalog step, or why it cannot be one. `undefined`: the host does not understand the phrase. */
export function stepOf(phrase: string, book: AliasBook): { step: RoutineStep } | { reason: string } | undefined {
  if (/\brotinas?\b/.test(fold(phrase))) return { reason: "Uma rotina não chama outra rotina." };
  const command = desktopCommand(phrase);
  if (!command) return undefined;
  if (command.kind === "play") {
    const known = book.links?.includes(bareName(command.name));
    if (!known && command.spotify) return { step: { action: "spotify.search", params: { query: command.name } } };
    return known ? { step: { action: "spotify.play", params: { name: bareName(command.name) } } }
      : { reason: `Não há link salvo com o nome "${command.name}". Salve antes: "salva a playlist ${command.name} com o link …".` };
  }
  if (command.kind !== "action") return undefined;
  const checked = validateAction(command.name, command.params);
  if (!checked.ok) return { reason: checked.reason };
  if (notInRoutines.has(checked.spec.name)) return { reason: `"${checked.spec.summary(checked.params)}" não pode entrar numa rotina.` };
  return { step: { action: checked.spec.name, params: checked.params } };
}

/** The phrases as steps. `unknown`: one the host cannot read (the model may rephrase it). */
export function stepsOf(phrases: readonly string[], book: AliasBook): { steps: RoutineStep[] } | { reason: string; unknown?: true } {
  if (!phrases.length) return { reason: "Diga pelo menos um passo.", unknown: true };
  if (phrases.length > desktopLimits.routineSteps) return { reason: `Uma rotina tem no máximo ${desktopLimits.routineSteps} passos.` };
  const steps: RoutineStep[] = [];
  for (const phrase of phrases) {
    const found = stepOf(phrase, book);
    if (!found) return { reason: `Não entendi o passo "${phrase.slice(0, 80)}".`, unknown: true };
    if ("reason" in found) return found;
    steps.push(found.step);
  }
  return { steps };
}

/** Steps the user did not say in this turn. */
export const unsaid = (steps: readonly RoutineStep[], message: string, book: AliasBook) =>
  steps.filter((step) => groundedIn(actionSpec(step.action)!, step.params, message, book) !== true);

/** The steps that "o chrome" or "abre o chrome" points at. */
export function matchingSteps(steps: readonly RoutineStep[], what: string, book: AliasBook): number[] {
  const wanted = words(bareName(what)).filter((word) => !/^(?:o|a|os|as|de|do|da|passo)$/.test(word));
  if (!wanted.length) return [];
  return steps.flatMap((step, index) => {
    const have = new Set(words(stepSummary(step)));
    const named = typeof step.params.name === "string" && step.action.startsWith("app.") && appMentioned(step.params.name, what, book);
    // "abre o chrome no github" is kept as the page; the user may still call it "o chrome".
    const browser = step.action.startsWith("web.") && wanted.every((word) => /^(?:abre|chrome|google|navegador|edge|firefox|brave|site|pagina)$/.test(word));
    return named || browser || wanted.every((word) => have.has(word)) ? [index] : [];
  });
}

/** The user's words name this routine, by its name or an alias. */
export const routineSaid = (routine: Routine, message: string) =>
  [routine.name, ...routine.aliases].some((name) => hasPhrase(message, bareName(name)));

/** The user asks to start something: naming a routine ("o que faz a modo trabalho") is not enough for a model to run it. */
export const asksToRun = (message: string) => !message.includes("?") &&
  /\b(rod[ae]|rodar|execut\w*|inici\w*|ativ[ae]|ativar|lig[ae]|ligar|comec\w*|entra|faz|faca|bora|vamos|coloca|poe|bota|hora)\b/.test(fold(message));
export const asksToAdd = (message: string) => /\b(adicion\w*|inclu\w*|acrescent\w*|coloca|poe|bota)\b/.test(fold(message));

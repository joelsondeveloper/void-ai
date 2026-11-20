import type { BuiltinWindow, LocalUiToolCall } from "./ui-contracts.js";

/**
 * Plain interface commands the host runs by itself, before and instead of the model: "abre o workspace", "volta pro
 * anel", "abre as configurações", "fecha o painel". Reaching the interface must not depend on a free model emitting a
 * well-formed tool call; with real models the answer was often text, sometimes claiming to have opened what it had
 * not, and once the wrong panel.
 *
 * Only a short, imperative message that is nothing but the command matches. A question, a longer sentence, a
 * negation or anything about something else returns undefined and goes to the model, which still has the same
 * operations as tools.
 */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

export const interfaceCommandWords = 8;

const open = "(?:abr[aei]r?|abrir|mostr[ae]r?|exib[aei]r?|ativ[ae]r?|entr[ae]r?|vai|ir|volt[ae]r?|mud[ae]r?|troc[ae]r?|lev[ae]r?|quero(?: ver| ir| abrir| entrar)?)";
const close = "(?:fech[ae]r?|dispens[ae]r?|escond[ae]r?|ocult[ae]r?|sai[ar]?|sair)";
const article = "(?:(?:pr[ao]s?|para|para [oa]s?|n[oa]s?|a?[oa]s?|em|d[oa]s?|de|meu|minha|meus|minhas|painel|janela|tela|modo|a tela d[eoa]|o painel d[eoa]|a janela d[eoa]s?)\\s+)*";

const panels: readonly (readonly [BuiltinWindow, string])[] = [
  ["settings", "(?:configuracoes|configuracao|config|ajustes|preferencias|settings)"],
  ["usage", "(?:uso|uso e limites|limites|consumo|cotas?)"],
  ["sessions", "(?:sessoes|conversas|historico)"],
  ["operations", "(?:operacoes|execucoes|atividade dos agentes)"],
  ["memory", "(?:memoria|memorias|lembrancas)"],
  ["research", "(?:pesquisas|pesquisas guardadas|cofre de pesquisas|cofre)"],
];

const whole = (body: string) => new RegExp("^" + body + "$");
const workspace = whole(`(?:${open}\\s+)?${article}workspace`);
// "foco" and "anel" are ordinary words, so going back to the ring needs a verb or "modo" in front.
const focus = whole(`(?:${open}\\s+${article}|modo\\s+)(?:focus|foco|anel)`);
const reset = whole("(?:restaur[ae]r?|reset[ae]r?|reinici[ae]r?)\\s+(?:o\\s+|a\\s+)?(?:layout|disposicao(?: inicial)?|tela(?: inicial)?)");
// "fecha o painel", "fecha a janela", "fecha isso": whatever is open.
const closeCurrent = whole(`${close}\\s+(?:(?:o|a|esse|essa|este|esta)\\s+)?(?:painel|janela|isso|isto)`);

/** Edit distance with adjacent transpositions, so "worksapce" is two letters swapped, one edit away. */
function distance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const row = rows[i]!, previous = rows[i - 1]!;
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, rows[i - 2]![j - 2]! + 1);
    }
  }
  return rows[a.length]![b.length]!;
}

// Long words only: a slip of the finger or of the speech recognizer on them is still unmistakable. Short ones ("uso",
// "foco") are ordinary words and stay exact.
const fuzzyTargets = ["workspace", "configuracoes"];
// Letters only: "workspace?" keeps its question mark, and with it stays a question.
const corrected = (word: string) => word.length < 7 || !/^[a-z]+$/.test(word) ? word
  : fuzzyTargets.find((target) => Math.abs(target.length - word.length) <= 2 && distance(word, target) <= 2) ?? word;

/** Folded, without the polite and filler words around a command, with the slips above corrected. */
function clean(message: string): string {
  return fold(message).replace(/\s+/g, " ").trim()
    .replace(/^void[,!.]?\s+/, "").replace(/^(?:por favor|pfv|pf)[,]?\s+/, "").replace(/[,]?\s+(?:por favor|pfv|pf)(?=[\s.!?]*$)/, "")
    .replace(/[\s.!]+$/, "").replace(/\s+(?:ai|ae|agora|pra mim|para mim)$/, "")
    // "abre aí o workspace", "me mostra as sessões": fillers that carry no meaning in a command.
    .replace(/(?<=^\S+)\s+(?:ai|ae|pra mim|para mim)(?=\s)/, "").replace(/^me\s+(?=\S)/, "")
    // Speech recognition splits the word: "work space".
    .replace(/\bwork\s+space\b/g, "workspace")
    .split(" ").map(corrected).join(" ");
}

/** The operation a cleaned, single-clause text asks for, when the text is only that. */
function command(text: string): LocalUiToolCall | undefined {
  if (!text || text.split(" ").length > interfaceCommandWords) return undefined;
  // No separate check for negation: every pattern must match the whole text, so "não abre o workspace" and "se eu
  // abrir o workspace" never match.
  if (workspace.test(text)) return { name: "ui.switchMode", arguments: { mode: "workspace" } };
  if (focus.test(text)) return { name: "ui.switchMode", arguments: { mode: "focus" } };
  if (reset.test(text)) return { name: "ui.resetLayout", arguments: {} };
  if (closeCurrent.test(text)) return { name: "ui.closeWindow", arguments: { component: "current" } };
  for (const [component, names] of panels) {
    if (whole(`${open}\\s+${article}${names}`).test(text)) return { name: "ui.openWindow", arguments: { component } };
    if (whole(`${close}\\s+${article}${names}`).test(text)) return { name: "ui.closeWindow", arguments: { component } };
  }
  return undefined;
}

/** The interface operation a message asks for, when the message is only that. */
export function interfaceCommand(message: string): LocalUiToolCall | undefined {
  // A question is never a command, however polite: the question mark is not stripped, so "pode abrir o workspace?"
  // matches no pattern and goes to the model.
  if (message.length > 80) return undefined;
  return command(clean(message));
}

// "pode abrir o workspace?", "você consegue mostrar as sessões?": a polite request is still a request.
const polite = /^(?:(?:voce|vc|tu)\s+)?(?:pode(?:ria)?|consegue|da pra|tem como|quer)\s+(?:me\s+)?/;
const actionFirst = new RegExp(`^(?:${open}|${close}|restaur|reset|reinici)(?:\\s|$)`);

/**
 * True when the message clearly asks for something on the interface, even inside a longer request ("abre o workspace
 * e me diz que horas são") or as a polite question. Used only as evidence, never to act: when the model answers such
 * a message without calling an interface tool, the host asks it once more, now requiring a tool call. A question
 * about the interface ("como abre o workspace?", "o que é o workspace?"), a negation or a hypothesis is not one.
 */
export function interfaceIntent(message: string): boolean {
  if (message.length > 400) return false;
  const request = (text: string) => command(clean(clean(text).replace(/[?]+$/, "").replace(polite, "")));
  if (request(message)) return true;
  // Split before folding: "o que é o workspace" must not become the clauses "o que" and "o workspace". Inside a longer
  // request a clause counts only when it starts with the action itself, never a bare "workspace".
  const clauses = message.split(/\s*[,;]\s*|\s+(?:e depois|e também|e tambem|depois|também|tambem|e)\s+/i);
  return clauses.length > 1 && clauses.some((clause) => actionFirst.test(clean(clause).replace(polite, "")) && !!request(clause));
}

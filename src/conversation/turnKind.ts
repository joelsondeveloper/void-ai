/**
 * Free conversation or a request? Decided by the host before any model runs, with fixed rules: "talk" goes to the
 * strong conversation model with the conversation mode (conversationMode.ts), "task" to the cheap one with the short
 * voice. A wrong guess is mild either way: both models have the same tools, and only the length and the cost change.
 */
import { situationsOf } from "./dialogExamples.js";

export type TurnKind = "talk" | "task";

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

// What people put around a request: a greeting, the name, politeness.
const opening = /^(?:(?:oi|ola|opa|ei|e ai|bom dia|boa tarde|boa noite|void|por favor|pfv|pf|agora|entao|ai|me|voce|vc|tu|pode(?:ria)?|consegue|da pra|tem como|quero que (?:voce|vc)|preciso que (?:voce|vc))[\s,!.]+)+/;

// Imperatives of the things VOID does: interface, PC and phone, music, routines, memory, research, quick chores.
const action = new RegExp("^(?:" + [
  "abr[aei]r?", "fech[ae]r?", "minimiz[ae]r?", "maximiz[ae]r?", "mostr[ae]r?", "exib[aei]r?", "volt[ae]r? (?:pr[ao]|para|ao?)", "troc[ae]r? (?:de|pr[ao]|para|o|a)",
  "toc(?:a|ar)", "toque", "paus[ae]r?", "par[ae]r? (?:a|o|de)", "pul(?:a|ar|e)", "aument[ae]r?", "abaix[ae]r?", "diminu[ai]r?", "mut[ae]r?",
  "lig(?:a|ar|ue)", "deslig(?:a|ar|ue)", "bloquei[ae]", "bloquear", "reinici[ae]r?", "ativ[ae]r?", "desativ[ae]r?",
  "bot(?:a|ar|e)", "coloc(?:a|ar)", "coloque", "poe", "por (?:um|uma|o|a)", "cri(?:a|ar|e) (?:um|uma|a|o) (?:alarme|timer|rotina|lembrete|evento|nota|painel|componente|grafico|tabela)",
  "rod(?:a|ar|e)", "execut[ae]r?", "copi(?:a|ar|e)", "col(?:a|ar|e) (?:o|a|isso)", "digit[ae]r?", "envi(?:a|ar|e)", "mand(?:a|ar|e)", "avis[ae]r?", "notific(?:a|ar)",
  "lembr[ae]r? (?:que|de|disso|d[oa])", "anot[ae]r?", "guard[ae]r?", "salv[ae]r?", "esquec[ae]r?", "atualiz[ae]r?",
  "pesquis[ae]r?", "procur[ae]r?", "busc(?:a|ar)", "busque", "ve(?:ja|r)? (?:na (?:web|internet)|a previsao|o clima)",
  "calcul[ae]r?", "convert[ae]r?", "traduz(?:a|ir)?", "revis[ae]r?", "corrij[ae]", "corrigir", "corrige",
].join("|") + ")(?![a-z])");

// A short factual question has a short answer: no conversation in it.
const lookup = /^(?:que (?:horas|dia)|quant[oa]s? (?:e|sao|da|dao|dias|horas|gramas|metros)|qual (?:e )?a (?:capital|data|hora|versao|previsao)|quando (?:e|cai) )/;

export function turnKind(message: string): TurnKind {
  const text = fold(message).replace(/\s+/g, " ").trim();
  if (/```/.test(message)) return "task";
  const request = text.replace(opening, "");
  // Something that weighs on the user is never a request, however it opens.
  if (situationsOf(message).includes("noticia_ruim")) return "talk";
  if (request.length <= 200 && (action.test(request) || lookup.test(request))) return "task";
  return "talk";
}

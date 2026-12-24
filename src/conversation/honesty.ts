/**
 * The honesty lock: a reply must not say something was saved, forgotten, opened or closed when nothing of the kind
 * happened in the turn. Small models write "Anotei." or "Workspace aberto." as a matter of style. The host knows
 * what actually happened, so it removes the claim and says so.
 */
const boundary = "(?![\\p{L}\\p{N}])";
const start = "(?<![\\p{L}\\p{N}])";

// "lembrei" and "esqueci" are claims only in the shape of a confirmation: "Pronto, lembrei." stores something, while
// "Agora lembrei: você trabalha na Florarte" is a recall and "esqueci de dizer" is an aside. Measured with real models:
// answers read from the memory were being flagged.
const memoryClaim = new RegExp(start + "(?:anotei|anotad[oa]|salvei|salv[oa] na mem[óo]ria|guardei|guardad[oa]|gravei|gravad[oa]|memorizei|registrei|registrad[oa]|" +
  "(?:pronto|ok|certo|feito|beleza|combinado)[,!.]?\\s+lembrei|vou (?:me )?lembrar|vou guardar|ficou (?:anotado|salvo|guardado|registrado|gravado)|" +
  "atualizei|atualizad[oa] na mem[óo]ria|esqueci(?!\\s+(?:de|que|o|a|do|da|disso|completamente|totalmente))|apaguei|removi da mem[óo]ria|j[áa] esqueci)" + boundary, "iu");
// "não anotei", "nunca guardei", "não tenho isso guardado", "não há nenhum restaurante anotado": telling the user nothing
// was kept is honest. Up to six words in between, never across a comma ("não se preocupe, anotei" is a claim).
const negated = new RegExp(start + "(?:n[ãa]o|nunca|jamais|nem)(?:\\s+(?!que\\s)\\p{L}+){0,6}\\s+$", "iu");

function claims(pattern: RegExp, sentence: string): boolean {
  for (const match of sentence.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g"))) {
    if (!negated.test(sentence.slice(0, match.index))) return true;
  }
  return false;
}

const interfaceVerb = new RegExp(start + "(?:abri|abrindo|abert[oa]s?|fechei|fechando|fechad[oa]s?|troquei|mudei|ativei|ativad[oa]|restaurei|restaurad[oa]|" +
  "(?:est[áa]|est[ãa]o|t[áa]|t[ãa]o|ficou|ficaram) na tela)" + boundary, "iu");
const interfaceNoun = new RegExp(start + "(?:workspace|painel|pain[ée]is|janela|configura[çc][õo]es|sess[õo]es|opera[çc][õo]es|focus|anel|layout|interface|tela|modo)" + boundary, "iu");

const sentences = (reply: string) => reply.split(/(?<=[.!?…])\s+/);

/** True when the reply says something was saved, updated or forgotten in the memory. */
export const claimsMemoryChange = (reply: string) => sentences(reply).some((sentence) => claims(memoryClaim, sentence));

// "Encerrei a escuta", "desliguei o microfone", "vou parar de te ouvir", "volto a esperar a palavra VOID", "vou descansar":
// true only when ui.voiceSleep ran in the turn. A verb alone ("encerrei a execução") is not about listening.
const listeningVerb = new RegExp(start + "(?:encerr(?:ei|ando|ad[oa])|deslig(?:uei|ando|ad[oa])|par(?:ei|ando) de (?:te )?(?:ouvir|escutar)|" +
  "vou (?:encerrar|desligar|parar de (?:te )?(?:ouvir|escutar))|volt(?:o|ei|ando) a (?:esperar|aguardar)|fico (?:em espera|aguardando))" + boundary, "iu");
const listeningNoun = new RegExp(start + "(?:escuta|escutar|ouvir|microfone|palavra de ativa[çc][ãa]o|void|modo de espera)" + boundary, "iu");
const restClaim = new RegExp(start + "(?:vou (?:dormir|descansar|me desligar)|(?:estou|t[ôo]) indo (?:dormir|descansar))" + boundary, "iu");

/** True when the reply says VOID stopped (or is stopping) listening. */
export const claimsListeningStop = (reply: string) => sentences(reply).some((sentence) =>
  claims(restClaim, sentence) || (claims(listeningVerb, sentence) && listeningNoun.test(sentence)));

/** True when the reply says something on the screen was opened, closed or switched. */
export const claimsInterfaceChange = (reply: string) =>
  sentences(reply).some((sentence) => claims(interfaceVerb, sentence) && interfaceNoun.test(sentence));

// "Pronto.", "Feito!", "Claro, ": acknowledgements that carry no content of their own.
const acknowledgement = new RegExp("^(?:(?:pronto|feito|ok|okay|certo|claro|beleza|combinado|perfeito|tudo certo|aqui est[áa]|prontinho|t[áa] na m[ãa]o)" +
  "(?:[,!.…]+\\s*|\\s+|$))+", "iu");
const normalized = (text: string) => text.toLocaleLowerCase("pt-BR").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * True when the reply only confirms the interface actions of the turn: every sentence is an acknowledgement, an
 * interface claim ("Abri o workspace.") or one of the host's confirmations ("Modo Workspace ativado."). Anything
 * else (the time, an answer, a question) makes it a conversation turn, shown and spoken.
 */
export function onlyConfirmsInterface(reply: string, confirmations: readonly string[]): boolean {
  const known = new Set(confirmations.map(normalized));
  return sentences(reply.trim()).every((sentence) => {
    const rest = sentence.replace(acknowledgement, "").trim();
    const words = normalized(rest);
    // A claim with more in the same sentence ("Abri o workspace e são 14h32.") is content: short and without numbers only.
    return !words || known.has(words) || (claimsInterfaceChange(rest) && !/\p{N}/u.test(words) && words.split(" ").length <= 8);
  });
}

// "Pesquisei", "busquei na web", "segundo a minha pesquisa": claims that the web was consulted in this turn. Phrases
// about "as fontes" or "a página" are left out on purpose: the user may have pasted them into the message.
const researchClaim = new RegExp(start + "(?:pesquisei|pesquisamos|fiz (?:uma|a) (?:pesquisa|busca)|" +
  "(?:busquei|procurei|pesquisei|verifiquei|chequei|encontrei|vi)\\s+(?:na|pela|em|online|nos)\\s*(?:web|internet|rede|google|online|sites)?|" +
  "consultei (?:a web|a internet|sites|os sites)|" +
  "(?:segundo|conforme|de acordo com) (?:a|minha|minhas|as) (?:pesquisa|pesquisas|busca|buscas)(?! (?:que|do|da) (?:voc[êe]|o usu[áa]rio)))" + boundary, "iu");
const researchPlace = /(?:web|internet|rede|google|online|sites|pesquis|busca)/iu;

/** True when the reply says the web was searched or read in this turn. */
export const claimsResearch = (reply: string) => sentences(reply).some((sentence) => {
  for (const match of sentence.matchAll(new RegExp(researchClaim.source, researchClaim.flags + "g"))) {
    if (negated.test(sentence.slice(0, match.index))) continue;
    // "busquei na memória" or "vi no seu histórico" are not web claims; the bare verbs "pesquisei" and "fiz uma pesquisa" are.
    if (/^(?:pesquisei|pesquisamos|fiz)/iu.test(match[0]) || researchPlace.test(match[0])) return true;
  }
  return false;
});

/** The reply without the sentences that make the claim, opened by a short true statement of what happened. */
export function honestReply(reply: string, claims: (sentence: string) => boolean, truth: string): string {
  const kept = sentences(reply).filter((sentence) => !claims(sentence)).join(" ").trim();
  return kept ? truth + " " + kept : truth;
}

export const honesty = Object.freeze({
  memory: "Não consegui gravar isso na memória.",
  secret: "Não guardo esse tipo de dado na memória.",
  interface: "Não consegui fazer isso na interface.",
  listening: "A escuta continua ligada.",
  research: "Não pesquisei na web nesta resposta.",
});

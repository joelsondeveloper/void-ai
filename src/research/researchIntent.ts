/**
 * Plain-Portuguese rules the host applies before any model runs: is this message an explicit research request, is
 * it a follow-up about the research already stored, how volatile is the subject, and what is the question's key for
 * reuse. Rules, not a model: the same message always takes the same path.
 */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();

const edges = (text: string) => fold(text).replace(/\s+/g, " ").trim()
  .replace(/^void[,!.:]?\s+/, "").replace(/^(?:por favor|pfv|pf)[,]?\s+/, "").replace(/[,]?\s+(?:por favor|pfv|pf)(?=[\s.!?]*$)/, "")
  .replace(/[\s.!?…]+$/, "");

// ---------- freshness ----------

export type Freshness = "volatile" | "stable";

// Subjects that change in days: versions, prices, news, anything asked "today".
const volatile = new RegExp("(?<![a-z])(?:" + [
  "versao", "versoes", "release", "releases", "lancamento", "lancou", "lancad[oa]s?", "changelog", "atualizac(?:ao|oes)", "update",
  "preco", "precos", "custa", "custam", "custo", "quanto (?:ta|esta|e|sai|fica)", "valor", "mensalidade", "plano", "planos", "promocao", "oferta",
  "cotacao", "dolar", "euro", "bitcoin", "acoes", "bolsa", "juros", "selic", "inflacao",
  "noticia", "noticias", "novidade", "novidades", "o que ha de novo", "aconteceu", "anunci(?:ou|ado|o)",
  "hoje", "agora", "atual", "atuais", "atualmente", "mais recente", "mais recentes", "mais nov[oa]s?", "ultim[oa]s?", "recente", "recentes",
  "esta semana", "este mes", "neste mes", "este ano", "neste ano", "ontem", "amanha", "20[2-9][0-9]",
  "placar", "resultado do jogo", "previsao do tempo", "clima", "temperatura", "eleic(?:ao|oes)", "ranking", "disponivel", "estoque", "status",
].join("|") + ")(?![a-z])");

/** "volatile" for versions, prices, news and anything dated; "stable" for the rest (concepts, history, how-to). */
export function freshnessOf(query: string): Freshness {
  return volatile.test(fold(query)) ? "volatile" : "stable";
}

// ---------- the question's key ----------

const filler = new Set(("pesquisa pesquise pesquisar pesquisem procura procure procurar busca busque buscar faz faca fazer uma um " +
  "sobre a o as os de do da dos das no na nos nas em pra para por que e me mim ai aqui la voce vc void pode poderia consegue " +
  "favor pfv com fontes fonte links hoje agora atualmente web internet online google qual quais é e").split(" "));

/** Accent-free, lowercase, no punctuation, no request words: "Pesquisa o preço do X, por favor" and "preço do X?" share a key. */
export function normalizeQuery(text: string): string {
  const words = fold(text).split(/[^\p{L}\p{N}.+#-]+/u).map((word) => word.replace(/^[.+#-]+|[.-]+$/g, "")).filter(Boolean);
  const kept = words.filter((word) => !filler.has(word));
  return (kept.length ? kept : words).join(" ").slice(0, 300);
}

/** Share of words two normalized questions have in common (Jaccard). */
export function querySimilarity(a: string, b: string): number {
  const left = new Set(a.split(" ").filter(Boolean));
  const right = new Set(b.split(" ").filter(Boolean));
  if (!left.size || !right.size) return 0;
  let common = 0;
  for (const word of left) if (right.has(word)) common++;
  return common / (left.size + right.size - common);
}

// ---------- explicit research requests ----------

const lead = "(?:(?:voce |vc )?(?:pode|poderia|consegue)(?: me)? |da pra (?:voce |vc )?|tem como (?:voce |vc )?|quero que (?:voce |vc )|preciso que (?:voce |vc )|me |ai |agora |entao )?";
const verbs = "(?:pesquis(?:a|e|ar|em)|procur(?:a|e|ar)|busc(?:a|ar)|busque|faz(?:er)? uma (?:pesquisa|busca)|faca uma (?:pesquisa|busca)|da uma (?:pesquisada|buscada|olhada na (?:web|internet)))";
const command = new RegExp(`^${lead}${verbs}(?![a-z])\\s*(.*)$`);
// Nouns, not requests: "pesquisa de mercado é importante?", "busca binária", "procura-se".
const nounUse = /^(?:pesquisa (?:de (?:mercado|opiniao|campo|satisfacao|doutorado|mestrado|iniciacao|clima)|cientifica|academica|eleitoral|qualitativa|quantitativa|operacional|binaria)|busca (?:binaria|linear|sequencial|em (?:largura|profundidade)|semantica|vetorial|ativa|e apreensao)|procura-se)(?![a-z])/;
// Not the web: the user's own memory, this conversation, a file.
const elsewhere = /(?<![a-z])(?:na|da|em|pela) (?:(?:sua|tua|minha) )?(?:memoria|conversa|sessao)|no (?:historico|codigo|arquivo|texto|documento)|nas (?:suas |minhas )?(?:memorias|anotacoes)(?![a-z])/;
const anywhere: readonly RegExp[] = [
  /(?<![a-z])com (?:as )?(?:fontes|links|referencias)(?![a-z])/,
  /(?<![a-z])cit(?:e|a|ando) (?:as )?fontes(?![a-z])/,
  /(?<![a-z])(?:o que|oq) (?:ha|tem|teve|saiu|rolou) de (?:novo|novidade)s? (?:em|no|na|nos|nas|com|sobre|d[eoa]s?)(?![a-z])/,
  /(?<![a-z])quais (?:sao )?as (?:novidades|ultimas noticias) (?:d[eoa]s?|em|no|na|sobre)(?![a-z])/,
  /(?<![a-z])qual (?:e |eh |foi )?a (?:(?:versao|release) (?:mais recente|mais nova|atual|estavel(?: mais recente)?|lts(?: atual)?)|ultima (?:versao|release))(?![a-z])/,
  /(?<![a-z])(?:ultima|nova) versao d[eoa](?![a-z])/,
  /(?<![a-z])(?:ve|veja|olha|olhe|confere|confira|checa|cheque|verifica|verifique) (?:pra mim |ai )?(?:na|pela) (?:web|internet)(?![a-z])/,
];
const compareToday = /^(?:me )?compar(?:a|e|ar|acao)(?![a-z]).*(?<![a-z])(?:hoje|atualmente|agora|em 20[2-9][0-9]|neste ano|este ano)(?![a-z])/;
const negated = /^(?:nao|nunca|nem|sem|para de|pare de|chega de)(?![a-z])/;

export interface ResearchRequest {
  /** What to research: the message without the request words. */
  readonly query: string;
  /** True when the message leans on the conversation ("pesquisa isso"), so the task needs recent context. */
  readonly needsContext: boolean;
}

const anaphora = /(?<![a-z])(?:isso|isto|aquilo|ele|ela|eles|elas|esse|essa|esses|essas|este|esta|dele|dela|nisso|disso|o mesmo|a mesma|la)(?![a-z])/;

/**
 * An explicit request to research on the web, by the user's own words. Casual talk, questions about the user's
 * memory and the nouns "pesquisa" and "busca" do not count. The model can still call ask_research on its own for
 * anything else.
 */
export function researchRequest(message: string): ResearchRequest | undefined {
  if (message.length > 2_000) return undefined;
  const text = edges(message);
  if (!text || negated.test(text) || nounUse.test(text) || elsewhere.test(text)) return undefined;
  const ordered = command.exec(text);
  const subject = ordered ? (ordered[1] ?? "").replace(/^(?:sobre|por|a respeito d[eoa]s?|acerca d[eoa]s?|na (?:web|internet)|pra mim|ai)\s+/, "").trim() : undefined;
  if (ordered === null && !compareToday.test(text) && !anywhere.some((pattern) => pattern.test(text))) return undefined;
  // "pesquisa" alone, or "pesquisa de novo" (a vault command, handled before this), asks for nothing new.
  if (subject !== undefined && (!subject || /^(?:de novo|novamente|outra vez|mais|melhor)$/.test(subject))) return undefined;
  const words = normalizeQuery(subject ?? text).split(" ").filter(Boolean);
  const original = message.trim().replace(/\s+/g, " ");
  return { query: original, needsContext: words.length < 2 || anaphora.test(subject ?? text) };
}

// ---------- follow-ups about the stored research ----------

export type VaultCommand =
  | { kind: "sources" | "details" | "method"; /** Only acts when the last turn was about a research. */ generic: boolean }
  | { kind: "redo"; generic: boolean; query?: string };

const vocabulary = ["mostra", "mostre", "mostrar", "fontes", "fonte", "links", "detalha", "detalhe", "detalhes", "detalhar", "explica", "explique",
  "melhor", "pesquisou", "pesquisa", "pesquise", "pesquisar", "atualiza", "atualize", "atualizar", "quais", "novo", "onde", "como", "referencias"];

/** Damerau-Levenshtein distance up to 1: one letter wrong, missing, extra or swapped. */
function oneTypoAway(word: string, target: string): boolean {
  if (word === target) return true;
  const difference = word.length - target.length;
  if (Math.abs(difference) > 1) return false;
  let start = 0;
  while (start < word.length && start < target.length && word[start] === target[start]) start++;
  const rest = (a: string, b: string) => a === b;
  if (difference === 0) {
    // One substitution, or two neighbours swapped.
    return rest(word.slice(start + 1), target.slice(start + 1)) ||
      (word[start] === target[start + 1] && word[start + 1] === target[start] && rest(word.slice(start + 2), target.slice(start + 2)));
  }
  return difference > 0 ? rest(word.slice(start + 1), target.slice(start)) : rest(word.slice(start), target.slice(start + 1));
}

/** Folds the message and brings a word one typo away from a known command word back to it ("fontse" → "fontes"). */
function canonical(message: string): string {
  return edges(message).split(" ").map((word) => {
    if (word.length < 5 || vocabulary.includes(word)) return word;
    return vocabulary.find((known) => known.length >= 5 && oneTypoAway(word, known)) ?? word;
  }).join(" ");
}

const show = "(?:(?:me )?(?:mostr[ae]r?|exib[aei]r?|ve|ver|veja|lista|liste|listar|manda|mande|passa|passe|da|de|quero(?: ver)?|cade|quais(?: sao| foram)?|qual(?: e| foi)?)(?: ai| pra mim)? )?";
const whole = (body: string) => new RegExp("^" + body + "$");
const patterns: readonly (readonly [VaultCommand["kind"], boolean, RegExp])[] = [
  ["sources", false, whole(`${show}(?:as |a |suas |tuas )?(?:fontes?|referencias)(?: da pesquisa| disso| dessa pesquisa| que (?:voce |vc )?usou)?`)],
  ["sources", false, whole("(?:de )?(?:quais|que) fontes (?:voce |vc )?(?:usou|consultou|tirou isso)")],
  ["sources", true, whole(`${show}(?:os |uns )?links(?: disso| da pesquisa)?`)],
  ["sources", true, whole("de onde (?:voce |vc )?(?:veio|tirou|saiu|pegou) (?:isso|essa informacao|esses dados)")],
  ["details", true, whole("(?:me )?(?:detalh[ae]r?|aprofund[ae]r?|elabor[ae]r?)(?: mais| isso| melhor| ai)*")],
  ["details", true, whole("(?:quero |me da |manda |mostra |ver )?(?:mais detalhes?|os detalhes|a resposta completa|a versao completa|o texto completo)(?: disso| da pesquisa)?")],
  ["details", true, whole("(?:me )?expli(?:ca|que) (?:isso )?melhor")],
  ["method", false, whole("como (?:foi que )?(?:voce |vc )?(?:pesquisou|buscou|procurou|fez (?:a|essa) pesquisa)(?: isso)?")],
  ["method", false, whole("(?:o que|oq|onde) (?:foi que )?(?:voce |vc )?(?:pesquisou|buscou|procurou)(?: exatamente)?")],
  ["method", false, whole("(?:qual|como) foi (?:o metodo|a metodologia)(?: da pesquisa)?")],
  ["redo", false, whole("(?:pesquis[ae]r?|busc(?:a|ar)|busque|procur[ae]r?) (?:isso )?(?:de novo|novamente|outra vez)")],
  ["redo", false, whole("(?:refaz|refaca|refazer|repete|repita|atualiz[ae]r?) (?:a |essa |esta )?pesquisa")],
  ["redo", true, whole("atualiz[ae]r?(?: isso| ai| os dados| a resposta)?")],
];

/** A message that is nothing but a follow-up about the stored research, with one typo per word forgiven. */
export function vaultCommand(message: string): VaultCommand | undefined {
  if (message.length > 320) return undefined;
  const explicit = /^\s*(?:void[,!.:]?\s+)?pesquis[ae]r?\s+de\s+novo\s*[:,-]\s*(\S[\s\S]*)$/i.exec(message.normalize("NFC"));
  if (explicit?.[1]) return { kind: "redo", generic: false, query: explicit[1].trim().slice(0, 300) };
  const text = canonical(message);
  if (!text || text.split(" ").length > 9) return undefined;
  for (const [kind, generic, pattern] of patterns) if (pattern.test(text)) return { kind, generic };
  return undefined;
}

// ---------- reuse windows ----------

export interface ReuseWindows {
  /** An explicit request researches again unless the same question was researched this recently. */
  readonly explicitMs: number;
  readonly volatileMs: number;
  readonly stableMs: number;
}

const hour = 3_600_000;

/** VOID_RESEARCH_REUSE_HOURS sets the window for volatile subjects (default 24); stable ones get seven times that. */
export function reuseWindows(env: NodeJS.ProcessEnv = process.env): ReuseWindows {
  const configured = Number(env.VOID_RESEARCH_REUSE_HOURS);
  const hours = Number.isFinite(configured) && configured > 0 && configured <= 24 * 30 ? configured : 24;
  return { explicitMs: 15 * 60_000, volatileMs: hours * hour, stableMs: hours * 7 * hour };
}

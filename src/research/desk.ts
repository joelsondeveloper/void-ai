import { ToolInputError, type LoopTool } from "../conversation/toolLoop.js";
import type { ResearchReport, ResearchSource } from "../types/research.js";
import { gapsLine, keyFacts } from "./answerParts.js";
import { renderSources } from "./citations.js";
import { fold, type Freshness } from "./researchIntent.js";
import { untrusted } from "./researchTools.js";
import { isNoteId, type ResearchNote, type ResearchVault } from "./ResearchVault.js";
import { domainOf } from "./urlGuard.js";

/**
 * What the host writes itself around a research, so none of it depends on a model: the compact result handed to
 * the conversation, the fixed sources line under the reply, the lists and the method section read from the vault,
 * the tool that consults the vault, and the check for search methods a reply describes without any event behind them.
 */
const day = 86_400_000;
export const brDate = (iso: string) => new Date(iso).toLocaleDateString("pt-BR");
const daysOld = (iso: string, now: number) => Math.floor((now - Date.parse(iso)) / day);

// ---------- what the conversation receives ----------

export interface CompactInput {
  readonly noteId?: string | undefined;
  readonly researchedAt: string;
  readonly freshness: Freshness;
  readonly summary: string;
  readonly details: string;
  readonly sourceCount: number;
  /** Set when a stored note answered and nothing was searched now. */
  readonly reusedAt?: number;
  /** True when there is a vault and the write failed (not when there is no vault at all). */
  readonly storeFailed?: boolean;
}

/** The short result the conversation model gets instead of the full text: never the essay. */
export function compactResult(input: CompactInput): string {
  const facts = keyFacts(input.details);
  const gaps = gapsLine(input.details);
  const date = brDate(input.researchedAt);
  const age = input.reusedAt === undefined ? 0 : Math.max(0, daysOld(input.researchedAt, input.reusedAt));
  const theme = input.freshness === "volatile" ? "tema que muda rápido" : "tema estável";
  const head = input.reusedAt !== undefined
    ? `Pesquisa já guardada (nota ${input.noteId}), feita em ${date}${age >= 1 ? `, há ${age} dia${age > 1 ? "s" : ""}` : ""}; ${theme}. Nada foi pesquisado agora: não diga que pesquisou agora.`
    : input.noteId ? `Pesquisa concluída e guardada (nota ${input.noteId}, ${date}; ${theme}).`
      : `Pesquisa concluída em ${date} (${theme}).${input.storeFailed ? " Não foi possível guardar os detalhes." : ""}`;
  return [head, "RESUMO:", input.summary,
    ...(facts.length ? ["Fatos-chave:", ...facts.map((fact) => "- " + fact)] : []),
    ...(gaps ? ["Lacunas: " + gaps] : []),
    `Fontes guardadas: ${input.sourceCount}.`,
    "Como responder: curto e direto (2 a 5 frases), com as suas palavras. Não liste fontes, não escreva [n] nem links e não descreva como a pesquisa foi feita: " +
      "o sistema anexa a linha de fontes e responde a \"como você pesquisou\"." +
      (input.noteId ? " Para fontes, detalhes ou uma página desta pesquisa, use consultar_pesquisa com o id da nota." : ""),
  ].join("\n");
}

// ---------- what the user reads, written by the code ----------

/** The one line under a reply that rests on a stored research. The interface turns it into a link to the note. */
export function sourcesLine(sourceCount: number, researchedAt: string): string {
  return `Fontes: ${sourceCount} · pesquisa de ${brDate(researchedAt)}. ` +
    (sourceCount > 0 ? "Peça para ver as fontes ou os detalhes." : "Peça para ver os detalhes ou como pesquisei.");
}
export const sourcesLinePattern = /^Fontes: \d+ · pesquisa de \d{2}\/\d{2}\/\d{4}\.[^\n]*$/mu;

/** For a note older than a day: how old it is, and the offer to refresh. */
export function ageNotice(researchedAt: string, now: number): string | undefined {
  const days = daysOld(researchedAt, now);
  return days >= 1 ? `Esta pesquisa é de há ${days} dia${days > 1 ? "s" : ""}. Diga "atualiza" para pesquisar de novo.` : undefined;
}

export const noResearchYet = "Ainda não fiz nenhuma pesquisa nesta sessão. Peça, por exemplo: \"pesquisa o preço do X\".";

const quote = (text: string) => "“" + (text.length > 120 ? text.slice(0, 119).trimEnd() + "…" : text) + "”";

export function renderNoteSources(note: ResearchNote): string {
  if (!note.sources.length) {
    return `A pesquisa de ${brDate(note.createdAt)} sobre ${quote(note.query)} não encontrou fontes sobre o assunto. Peça os detalhes para ver o que a busca devolveu.`;
  }
  return renderSources(note.sources, `Fontes da pesquisa de ${brDate(note.createdAt)} sobre ${quote(note.query)}:`);
}

export function renderNoteDetails(note: ResearchNote): string {
  return `Detalhes da pesquisa de ${brDate(note.createdAt)} sobre ${quote(note.query)}:\n\n${note.details}`;
}

const providers: Record<string, string> = { tavily: "Tavily", brave: "Brave Search" };

/** "O que foi pesquisado": built only from the events recorded during the research. */
export function renderMethod(note: ResearchNote): string {
  const { events } = note;
  const at = new Date(note.createdAt);
  const provider = events.provider ? providers[events.provider] ?? events.provider : undefined;
  const queries = events.queries.length;
  return [
    `O que foi pesquisado em ${at.toLocaleDateString("pt-BR")}, às ${at.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}, sobre ${quote(note.query)}:`,
    !events.searchAvailable ? "- Busca na web: não está configurada neste servidor; nenhuma busca foi feita."
      : queries ? `- Busca${provider ? ` (${provider})` : ""}: ${queries} consulta${queries > 1 ? "s" : ""}: ${events.queries.map(quote).join("; ")}.`
        : "- Busca: nenhuma consulta foi feita.",
    events.opened.length ? `- Páginas lidas (${events.opened.length}): ${events.opened.map(({ url }) => url).join("; ")}.`
      : queries ? "- Páginas lidas: nenhuma; a resposta usou só os trechos que a busca devolveu." : "- Páginas lidas: nenhuma.",
    ...(events.refused.length ? [`- Endereços recusados (${events.refused.length}): ${events.refused.map(({ url, reason }) => `${url} (${reason})`).join("; ")}.`] : []),
    `- Fontes que sustentam a resposta: ${note.sources.length}.`,
    "Nada além disso foi consultado.",
  ].join("\n");
}

// ---------- the tool that reads the vault ----------

const aspects = ["resumo", "fontes", "detalhes", "pagina", "metodo"] as const;
const consultLimit = 6_000;

/**
 * consultar_pesquisa: reads a stored research for follow-up questions, without researching again. What it returns
 * is stored web text, so it comes back as untrusted data, exactly like a page that was just fetched.
 */
export function consultTool(input: { vault: ResearchVault; sessionId: string; onUse: (note: ResearchNote) => void }): LoopTool {
  return {
    label: "Pesquisas guardadas",
    status: "Consultando a pesquisa guardada…",
    spec: {
      name: "consultar_pesquisa",
      description: "Lê uma pesquisa já feita e guardada, sem pesquisar de novo: o resumo, as fontes, os detalhes completos, uma página lida ou o que foi buscado. " +
        "Use para perguntas de acompanhamento sobre uma pesquisa anterior. Passe o id da nota ou, sem id, uma consulta parecida; sem nenhum dos dois, vale a pesquisa mais recente desta sessão.",
      parameters: {
        type: "object", additionalProperties: false, required: ["aspecto"],
        properties: {
          id: { type: "string", description: "O id da nota, como ask_research devolveu." },
          consulta: { type: "string", maxLength: 300, description: "Palavras da pergunta original, quando não souber o id." },
          aspecto: { type: "string", enum: aspects, description: "resumo, fontes, detalhes, pagina (texto de uma página lida; exige url) ou metodo (o que foi buscado e aberto)." },
          url: { type: "string", maxLength: 2_048, description: "Só para aspecto pagina: a URL exata de uma das fontes." },
        },
      },
    },
    async run(args) {
      const record = args && typeof args === "object" ? args as Record<string, unknown> : undefined;
      const aspect = aspects.find((name) => name === record?.aspecto);
      if (!record || !aspect || Object.keys(record).some((key) => !["id", "consulta", "aspecto", "url"].includes(key)) ||
          (record.id !== undefined && typeof record.id !== "string") || (record.consulta !== undefined && typeof record.consulta !== "string") ||
          (record.url !== undefined && typeof record.url !== "string")) {
        throw new ToolInputError("Envie aspecto (resumo, fontes, detalhes, pagina ou metodo) e, se quiser, id ou consulta. Para pagina, envie também url.");
      }
      const { vault } = input;
      const byId = typeof record.id === "string" && isNoteId(record.id.trim()) ? await vault.get(record.id.trim()) : undefined;
      const found = typeof record.consulta === "string" && record.consulta.trim() ? (await vault.search(record.consulta.slice(0, 300), 1))[0] : undefined;
      const note = byId ?? (found ? await vault.get(found.id) : undefined) ??
        (record.id === undefined && !record.consulta ? await vault.latest(input.sessionId) : undefined);
      if (!note) throw new ToolInputError("Nenhuma pesquisa guardada corresponde a isso. Para pesquisar agora, use ask_research.");
      input.onUse(note);
      const head = `Pesquisa guardada (nota ${note.id}) de ${brDate(note.createdAt)} sobre ${quote(note.query)}.`;
      let body: string;
      if (aspect === "resumo") body = note.summary;
      else if (aspect === "fontes") body = note.sources.length ? renderSources(note.sources) : "Esta pesquisa não encontrou fontes sobre o assunto.";
      else if (aspect === "metodo") body = renderMethod(note);
      else if (aspect === "detalhes") body = note.details;
      else {
        const pages = await vault.pages(note.id);
        const wanted = typeof record.url === "string" ? record.url.trim() : "";
        const page = pages.find(({ url }) => url === wanted) ?? pages.find(({ url }) => wanted && (url.startsWith(wanted) || wanted.startsWith(url)));
        if (!page) {
          throw new ToolInputError(pages.length ? "Essa URL não está entre as páginas guardadas desta pesquisa. Guardadas: " + pages.map(({ url }) => url).join(", ")
            : "Esta pesquisa não guardou nenhuma página (só os trechos da busca).");
        }
        body = `Título: ${page.title}\nURL: ${page.url}\nLida em: ${brDate(page.fetchedAt)}\n${page.text}`;
      }
      const cut = body.length > consultLimit ? body.slice(0, consultLimit) + "\n[cortado: o restante fica no painel Pesquisas]" : body;
      return head + "\n" + untrusted("cofre", cut);
    },
  };
}

// ---------- method honesty ----------

export interface MethodEvidence {
  readonly providers: readonly string[];
  readonly domains: readonly string[];
}

export function evidenceOf(reports: readonly ResearchReport[]): MethodEvidence {
  return { providers: reports.flatMap(({ evidence }) => evidence?.provider ? [evidence.provider] : []),
    domains: [...new Set(reports.flatMap(({ evidence }) => evidence?.domains ?? []))] };
}

export function noteEvidence(note: ResearchNote, extra: readonly ResearchSource[] = []): NonNullable<ResearchReport["evidence"]> {
  return { ...(note.events.provider ? { provider: note.events.provider } : {}), queries: note.events.queries,
    domains: [...new Set([...note.events.opened.map(({ url }) => domainOf(url)), ...note.sources.map(({ url }) => domainOf(url)), ...extra.map(({ url }) => domainOf(url))])] };
}

interface Service { readonly label: string; readonly pattern: RegExp; readonly domains: readonly string[]; readonly provider?: string; readonly generic?: true }

// Places a reply may claim to have searched. Named services, then kinds of registry ("patentes", "domínios").
const services: readonly Service[] = [
  { label: "Google", pattern: /(?<![a-z])google(?! (?:play|cloud|drive|docs|maps|chrome|analytics|workspace|pixel))(?![a-z])/, domains: ["google."] },
  { label: "Bing", pattern: /(?<![a-z])bing(?![a-z])/, domains: ["bing.com"] },
  { label: "DuckDuckGo", pattern: /duckduckgo|duck duck go/, domains: ["duckduckgo.com"] },
  { label: "Yahoo", pattern: /(?<![a-z])yahoo(?![a-z])/, domains: ["yahoo."] },
  { label: "Tavily", pattern: /(?<![a-z])tavily(?![a-z])/, domains: ["tavily.com"], provider: "tavily" },
  { label: "Brave", pattern: /(?<![a-z])brave(?: search)?(?![a-z])/, domains: ["brave.com"], provider: "brave" },
  { label: "WHOIS", pattern: /(?<![a-z])whois(?![a-z])|registro\.br/, domains: ["whois", "who.is", "registro.br", "icann.org"] },
  { label: "USPTO", pattern: /(?<![a-z])uspto(?![a-z])/, domains: ["uspto.gov"] },
  { label: "EUIPO", pattern: /(?<![a-z])euipo(?![a-z])/, domains: ["euipo.europa.eu"] },
  { label: "INPI", pattern: /(?<![a-z])inpi(?![a-z])/, domains: ["inpi.gov.br"] },
  { label: "WIPO", pattern: /(?<![a-z])(?:wipo|ompi)(?![a-z])/, domains: ["wipo.int"] },
  { label: "Crunchbase", pattern: /crunchbase/, domains: ["crunchbase.com"] },
  { label: "LinkedIn", pattern: /linkedin/, domains: ["linkedin.com"] },
  { label: "GitHub", pattern: /(?<![a-z])github(?![a-z])/, domains: ["github.com", "github.io", "githubusercontent.com"] },
  { label: "GitLab", pattern: /(?<![a-z])gitlab(?![a-z])/, domains: ["gitlab.com"] },
  { label: "npm", pattern: /(?<![a-z])npm(?:js)?(?![a-z])/, domains: ["npmjs.com", "npmjs.org"] },
  { label: "PyPI", pattern: /(?<![a-z])pypi(?![a-z])/, domains: ["pypi.org"] },
  { label: "Docker Hub", pattern: /docker ?hub/, domains: ["hub.docker.com"] },
  { label: "Reddit", pattern: /(?<![a-z])reddit(?![a-z])/, domains: ["reddit.com"] },
  { label: "Twitter/X", pattern: /(?<![a-z])twitter(?![a-z])|(?<![a-z.])x\.com(?![a-z])/, domains: ["twitter.com", "x.com"] },
  { label: "Stack Overflow", pattern: /stack ?overflow/, domains: ["stackoverflow.com", "stackexchange.com"] },
  { label: "Wikipedia", pattern: /wikipedia/, domains: ["wikipedia.org"] },
  { label: "YouTube", pattern: /youtube/, domains: ["youtube.com", "youtu.be"] },
  { label: "Product Hunt", pattern: /product ?hunt/, domains: ["producthunt.com"] },
  { label: "Hacker News", pattern: /hacker ?news/, domains: ["news.ycombinator.com"] },
  { label: "Wayback Machine", pattern: /wayback|archive\.org/, domains: ["archive.org"] },
  { label: "patentes", pattern: /(?<![a-z])patentes?(?![a-z])/, domains: ["patents.google.com", "uspto.gov", "inpi.gov.br", "epo.org", "wipo.int", "espacenet"], generic: true },
  { label: "registros de domínio", pattern: /(?<![a-z])(?:dominios?(?: registrados?)?|registros? de dominio)(?![a-z])/, domains: ["whois", "who.is", "registro.br", "icann.org"], generic: true },
  { label: "bases de CNPJ", pattern: /(?<![a-z])cnpj(?![a-z])|receita federal/, domains: ["receita.fazenda.gov.br", "gov.br", "cnpj"], generic: true },
  { label: "marcas registradas", pattern: /(?<![a-z])(?:marcas? registradas?|registros? de marca|trademarks?)(?![a-z])/, domains: ["uspto.gov", "euipo.europa.eu", "inpi.gov.br", "wipo.int"], generic: true },
  { label: "redes sociais", pattern: /(?<![a-z])redes sociais(?![a-z])/, domains: ["facebook.com", "instagram.com", "twitter.com", "x.com", "linkedin.com", "tiktok.com", "threads.net", "reddit.com", "youtube.com"], generic: true },
  { label: "lojas de aplicativos", pattern: /(?<![a-z])(?:app store|google play|play store|lojas? de (?:apps?|aplicativos?))(?![a-z])/, domains: ["apps.apple.com", "play.google.com"], generic: true },
];

const methodWord = /(?<![a-z])(?:pesquis(?:ei|amos|a|as|ou|ando|ado|ada)|busc(?:a|as|ou|uei|amos|ando|ado|ada)|busquei|procur(?:a|ei|ou|amos|ando|ado)|consult(?:a|as|ei|ou|amos|ando|ado|ada|adas|ados)|verifi(?:quei|cou|camos|cando|cado|cacao|cacoes)|chequei|checagem|varr(?:i|eu|emos|endo|edura)|vasculh(?:ei|ou|amos|ando)|rastre(?:ei|ou|amos|ando)|levantamento|exaustiv[oa]|queries|query|indexad[oa]s?|aparece em)(?![a-z])/;
const resultWord = /(?<![a-z])(?:nenhum|nenhuma|nada|zero|sem (?:resultado|registro|ocorrencia|mencao)s?|nao (?:encontr|ha|existe|aparece|consta|retorn))/;
const listItem = /^\s*(?:[-*•]|\d+[.)])\s/;

/** Units of a reply: every line, and inside a line every sentence. */
function units(reply: string): string[] {
  return reply.split("\n").flatMap((line) => listItem.test(line) ? [line] : line.split(/(?<=[.!?…])\s+/));
}

function unbackedIn(unit: string, evidence: MethodEvidence): string[] {
  const text = fold(unit);
  const method = methodWord.test(text);
  const listed = listItem.test(unit) && resultWord.test(text);
  if (!method && !listed) return [];
  return services.filter((service) => {
    if (service.generic && !method) return false;
    if (!service.pattern.test(text)) return false;
    if (service.provider && evidence.providers.includes(service.provider)) return false;
    return !evidence.domains.some((domain) => service.domains.some((known) => domain.includes(known)));
  }).map(({ label }) => label);
}

/** Places the reply says were searched or checked with no search or page event behind them. */
export function inventedMethod(reply: string, evidence: MethodEvidence): string[] {
  return [...new Set(units(reply).flatMap((unit) => unbackedIn(unit, evidence)))];
}

/** The reply without the lines and sentences that describe a search that left no event. */
export function withoutInventedMethod(reply: string, evidence: MethodEvidence): string {
  return reply.split("\n").map((line) => {
    if (listItem.test(line)) return unbackedIn(line, evidence).length ? undefined : line;
    const kept = line.split(/(?<=[.!?…])\s+/).filter((sentence) => !unbackedIn(sentence, evidence).length).join(" ");
    return line.trim() && !kept.trim() ? undefined : kept;
  }).filter((line) => line !== undefined).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** What really happened, for the one rewrite the model gets. */
export function methodCorrection(invented: readonly string[], reports: readonly ResearchReport[]): string {
  const queries = reports.flatMap(({ evidence }) => evidence?.queries ?? []);
  const provider = reports.flatMap(({ evidence }) => evidence?.provider ? [providers[evidence.provider] ?? evidence.provider] : [])[0];
  const pages = reports.reduce((sum, { pagesRead }) => sum + pagesRead, 0);
  return [`Sua resposta descreve buscas ou consultas que não aconteceram (${invented.join(", ")}).`,
    queries.length || pages
      ? `O que aconteceu de verdade: ${queries.length} busca${queries.length === 1 ? "" : "s"}${provider ? ` pela ${provider}` : ""} e ${pages} página${pages === 1 ? "" : "s"} lida${pages === 1 ? "" : "s"}.`
      : "Nesta resposta nada foi buscado nem lido na web.",
    "Reescreva a resposta inteira sem descrever como a pesquisa foi feita e sem citar lugares que não foram consultados. Diga só o que foi encontrado ou não, em até 5 frases."].join(" ");
}

// ---------- brevity ----------

export const replyLimit = 900;
const detailAsked = /(?<![a-z])(?:detalh|complet[oa]|aprofund|a fundo|em profundidade|passo a passo|tutorial|tabela|lista(?:r|gem)?|pros e contras|vantagens e desvantagens|explica|explique|relatorio|resum(?:o|a|e) (?:longo|completo)|codigo|script|exemplo|tudo sobre|tudo o que|todas as|todos os)/;

/**
 * True when the user asked for something long: detail, a table, a list, code. A plain "compara X e Y" is not one:
 * measured live, it came back as a 3,000-character essay with a table, the very thing the guard is for.
 */
export const wantsLongAnswer = (message: string) => detailAsked.test(fold(message));

/** A reply after research that runs long although the user asked for nothing long. Code blocks are left alone. */
export function tooLong(reply: string, message: string): boolean {
  return reply.length > replyLimit && !wantsLongAnswer(message) && !reply.includes("```");
}

export const shortenPrompt = "Sua resposta ficou longa. Reescreva em até 5 frases, direto ao ponto, sem tabela, sem cabeçalhos e sem lista de fontes. " +
  "No máximo uma frase oferecendo detalhar. Os detalhes ficam guardados: o usuário pode pedir.";

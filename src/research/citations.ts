import type { ResearchSource } from "../types/research.js";
import { canonicalUrl } from "./urlGuard.js";

/**
 * Sources are numbered by the code as the tools return them. The model cites those numbers; it never writes the
 * source list or a URL, the code does. So an invented URL cannot reach the user through the source list, and a
 * citation is valid only when its number exists in this registry.
 */
export class SourceRegistry {
  private readonly byKey = new Map<string, ResearchSource>();
  private readonly ordered: ResearchSource[] = [];

  constructor(private readonly accessed: string) {}

  add(input: { title: string; url: string; published?: string | undefined }, read: boolean, alias?: string): ResearchSource {
    const key = canonicalUrl(input.url);
    const aliasKey = alias ? canonicalUrl(alias) : undefined;
    const existing = this.byKey.get(key) ?? (aliasKey ? this.byKey.get(aliasKey) : undefined);
    if (existing) {
      const merged: ResearchSource = { ...existing, read: existing.read || read,
        ...(input.title && read ? { title: input.title } : {}),
        ...(!existing.published && input.published ? { published: input.published } : {}) };
      this.replace(existing, merged);
      this.byKey.set(key, merged);
      if (aliasKey) this.byKey.set(aliasKey, merged);
      return merged;
    }
    const source: ResearchSource = { n: this.ordered.length + 1, title: input.title.slice(0, 200) || input.url, url: input.url,
      accessed: this.accessed, ...(input.published ? { published: input.published } : {}), read };
    this.ordered.push(source);
    this.byKey.set(key, source);
    if (aliasKey) this.byKey.set(aliasKey, source);
    return source;
  }

  private replace(old: ResearchSource, next: ResearchSource) {
    const index = this.ordered.indexOf(old);
    if (index >= 0) this.ordered[index] = next;
    for (const [key, value] of this.byKey) if (value === old) this.byKey.set(key, next);
  }

  find(url: string): ResearchSource | undefined { return this.byKey.get(canonicalUrl(url)); }
  get(n: number): ResearchSource | undefined { return this.ordered[n - 1]; }
  all(): readonly ResearchSource[] { return this.ordered; }
  get size(): number { return this.ordered.length; }
}

const markerPattern = /\[(\d{1,3}(?:\s*[,;–-]\s*\d{1,3})*)\](?!\()/g;
const urlPattern = /https?:\/\/(?:\[[0-9a-fA-F:.]+\])?[^\s<>"'`\])]*/g;
// A heading on its own line ("Fontes:", "## Referências"), or a list written on the same line ("Fontes: [1] https://…").
const sourcesHeading = /^[ \t]*(?:#{1,6}[ \t]*)?(?:\*\*|__)?[ \t]*(?:fontes(?:[ \t]+consultadas)?|refer[êe]ncias|sources|links)[ \t]*(?::?[ \t]*(?:\*\*|__)?[ \t]*:?[ \t]*$|(?:\*\*|__)?[ \t]*:[ \t]*(?:\*\*|__)?[ \t]*(?=\[\d|https?:\/\/|[-*•] |\d+\. ))/im;
const nextHeading = /^[ \t]*(?:#{1,6}[ \t]*|\*\*|__)?[ \t]*(?:o que n[ãa]o consegui confirmar|lacunas|limita[çc][õo]es)\b/im;

const trimUrl = (url: string) => url.replace(/[.,;:!?…]+$/, "");

/** Removes a source list the model wrote on its own; the code writes the real one. Keeps the gaps section after it. */
export function stripSourcesSection(text: string): string {
  const start = sourcesHeading.exec(text);
  if (!start) return text;
  const before = text.slice(0, start.index);
  const after = text.slice(start.index + start[0].length);
  const next = nextHeading.exec(after);
  return (before.trimEnd() + (next ? "\n\n" + after.slice(next.index) : "")).trim();
}

function numbers(group: string): number[] {
  const found: number[] = [];
  for (const part of group.split(/\s*[,;]\s*/)) {
    const range = /^(\d+)\s*[–-]\s*(\d+)$/.exec(part);
    if (range) {
      const from = Number(range[1]); const to = Number(range[2]);
      if (to >= from && to - from < 20) for (let n = from; n <= to; n++) found.push(n);
    } else if (/^\d+$/.test(part)) found.push(Number(part));
  }
  return found;
}

export interface CitationCheck {
  /** Numbers cited that exist in the registry, in order of first use. */
  cited: number[];
  /** Numbers cited that do not exist. */
  invalid: number[];
  /** URLs written in the text that no tool returned. */
  foreignUrls: string[];
  /** Sources exist and the answer has substance, but nothing is cited. */
  uncited: boolean;
}

export function checkCitations(text: string, registry: SourceRegistry): CitationCheck {
  const cited: number[] = [];
  const invalid: number[] = [];
  for (const match of text.matchAll(markerPattern)) {
    for (const n of numbers(match[1] ?? "")) {
      const list = registry.get(n) ? cited : invalid;
      if (!list.includes(n)) list.push(n);
    }
  }
  const foreignUrls = [...new Set([...text.matchAll(urlPattern)].map(([url]) => trimUrl(url)))]
    .filter((url) => !registry.find(url));
  const uncited = registry.size > 0 && cited.length === 0 && text.replace(/\s+/g, " ").length > 120;
  return { cited, invalid, foreignUrls, uncited };
}

export const citationsOk = (check: CitationCheck) => !check.invalid.length && !check.foreignUrls.length && !check.uncited;

/** What to tell the model when its answer fails the check. */
export function correctionPrompt(check: CitationCheck, registry: SourceRegistry): string {
  const valid = registry.all().map(({ n }) => n);
  return ["Sua resposta não passou na checagem de citações. Reescreva a resposta inteira corrigindo:",
    ...(check.invalid.length ? [`- Os números ${check.invalid.map((n) => `[${n}]`).join(", ")} não existem. Use só: ${valid.map((n) => `[${n}]`).join(", ") || "nenhum"}.`] : []),
    ...(check.foreignUrls.length ? ["- Não escreva URLs no texto. O sistema monta a lista de fontes; cite só pelo número."] : []),
    ...(check.uncited ? ["- Toda afirmação factual relevante precisa do número da fonte entre colchetes, como [1]. Sem fonte, marque como suposição ou tire."] : []),
    "Não chame ferramentas. Não escreva a seção Fontes."].join("\n");
}

/** Last resort after a failed correction: drops invalid numbers and foreign URLs, and says so. */
export function repairCitations(text: string, check: CitationCheck): { text: string; notes: string[] } {
  const notes: string[] = [];
  let repaired = text;
  if (check.invalid.length) {
    const bad = new Set(check.invalid);
    repaired = repaired.replace(markerPattern, (whole, group: string) => {
      const kept = numbers(group).filter((n) => !bad.has(n));
      return kept.length ? `[${kept.join(", ")}]` : "";
    }).replace(/ +([.,;:!?])/g, "$1");
    notes.push("Removi citações que apontavam para fontes inexistentes.");
  }
  if (check.foreignUrls.length) {
    for (const url of check.foreignUrls) repaired = repaired.split(url).join("[link removido]");
    notes.push("Removi links que não vieram da busca nem das páginas lidas.");
  }
  if (check.uncited) notes.push("Atenção: esta resposta não indica qual fonte sustenta cada afirmação; confira as fontes listadas.");
  return { text: repaired.trim(), notes };
}

/** 【2】, ［2］, 〔2〕, ⟦2⟧ and [^2] become [2]: the one marker the checks, the renumbering and the reader know. */
export function normalizeMarkers(text: string): string {
  return text
    .replace(/[【［〔⟦〖]\s*(\d{1,3}(?:\s*[,;–-]\s*\d{1,3})*)\s*[】］〕⟧〗]/g, "[$1]")
    .replace(/\[\^(\d{1,3})\]/g, "[$1]");
}

/**
 * Renumbers the listed sources 1, 2, 3… in the order given and rewrites the markers to match. Markers that point
 * to a source left out of the list are removed, so every [n] in the text has its line under Fontes.
 */
export function renumberSources(text: string, listed: readonly ResearchSource[]): { text: string; sources: ResearchSource[] } {
  const next = new Map(listed.map((source, index) => [source.n, index + 1]));
  const rewritten = text.replace(markerPattern, (_whole, group: string) => {
    const kept = [...new Set(numbers(group).flatMap((n) => next.has(n) ? [next.get(n) as number] : []))];
    return kept.length ? `[${kept.join(", ")}]` : "";
  }).replace(/ +([.,;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ");
  return { text: rewritten.trim(), sources: listed.map((source, index) => ({ ...source, n: index + 1 })) };
}

/** The answer's own conclusion is that nothing was found (the prompt asks it to open with "Não encontrei"). */
export function concludesNotFound(text: string): boolean {
  const first = text.trim().split(/(?<=[.!?…])\s+|\n/)[0] ?? "";
  if (!/^[\s*_#>"“-]*(?:n[ãa]o (?:encontrei|localizei|achei)|nenhuma (?:das )?fontes?\b|nenhum (?:dos )?resultados?\b)/iu.test(first)) return false;
  // "Não encontrei a data, mas o preço é R$ 20 [1]": something was found.
  // JavaScript's \b is ASCII-only even with the u flag ("só" would never match), hence the letter lookarounds.
  return !/(?<!\p{L})(?:mas|por[ée]m|contudo|entretanto|todavia|s[óo]|apenas|exceto)(?!\p{L})/iu.test(first);
}

export const unrelatedHeading = "O que a busca devolveu (sem relação):";
export const maxUnrelated = 3;

export function sourceLine(source: ResearchSource): string {
  const details = [source.published ? `publicado em ${source.published}` : undefined,
    source.read ? undefined : "só o trecho da busca", `acesso em ${source.accessed}`].filter(Boolean).join("; ");
  return `[${source.n}] ${source.title.replace(/\s+/g, " ")} — ${source.url} (${details})`;
}

export function renderSources(sources: readonly ResearchSource[], heading = "Fontes:"): string {
  return sources.length ? [heading, ...sources.map(sourceLine)].join("\n") : "";
}

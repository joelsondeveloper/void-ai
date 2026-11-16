/**
 * The researcher answers in two parts: RESUMO (a few lines that answer the question) and DETALHES (the full text with
 * [n] citations). The conversation only ever gets the first; the second goes to the vault. Free models do not always
 * keep a format, so the split is tolerant and the code writes the summary itself when the model wrote none.
 */
export interface AnswerParts {
  /** What the model wrote under RESUMO, when it wrote one. */
  readonly summary?: string;
  readonly details: string;
}

const heading = (name: string) =>
  new RegExp(`^[ \\t]*(?:#{1,6}[ \\t]*)?(?:\\*\\*|__)?[ \\t]*${name}[ \\t]*(?:\\*\\*|__)?[ \\t]*[:：]?[ \\t]*(?:\\*\\*|__)?[ \\t]*`, "imu");
const summaryHeading = heading("RESUMO(?: CURTO| DIRETO)?");
const detailsHeading = heading("DETALHES?(?: COMPLETOS?)?");

export function splitAnswer(text: string): AnswerParts {
  const whole = text.trim();
  const summaryAt = summaryHeading.exec(whole);
  const detailsAt = detailsHeading.exec(whole);
  const after = (match: RegExpExecArray, end = whole.length) => whole.slice(match.index + match[0].length, end).trim();
  if (summaryAt && detailsAt) {
    const [summary, details] = summaryAt.index < detailsAt.index
      ? [after(summaryAt, detailsAt.index), after(detailsAt)]
      : [after(summaryAt), after(detailsAt, summaryAt.index)];
    if (summary && details) return { summary, details };
    return summary || details ? { ...(summary ? { summary } : {}), details: details || summary } : { details: whole };
  }
  if (summaryAt) {
    const rest = after(summaryAt);
    const [first = "", ...others] = rest.split(/\n[ \t]*\n/);
    const summary = first.trim();
    // Everything stays in the details: with no DETALHES heading, the first block may be all there is.
    return summary ? { summary, details: others.join("\n\n").trim() ? rest : summary } : { details: whole };
  }
  if (detailsAt) {
    const before = whole.slice(0, detailsAt.index).trim();
    const details = after(detailsAt);
    return details ? { ...(before ? { summary: before } : {}), details } : { details: before || whole };
  }
  return { details: whole };
}

const gapsHeading = /^[ \t]*(?:#{1,6}[ \t]*|\*\*|__)?[ \t]*(?:o que n[ãa]o consegui confirmar|o que a pesquisa n[ãa]o confirmou|lacunas|limita[çc][õo]es)[^\n]*$/imu;
const sourceListHeading = /^[ \t]*(?:fontes(?: consultadas)?|o que a busca devolveu[^\n:]*):[ \t]*$/imu;
const markers = /\s*(?:\[\d{1,3}(?:\s*[,;–-]\s*\d{1,3})*\]|【[^】\n]{0,12}】)/g;
const urls = /\(?https?:\/\/[^\s<>"'`\])]+\)?/g;

/** Citation markers and URLs out: the short forms never carry them, the stored details do. */
export function withoutMarkers(text: string): string {
  return text.replace(markers, "").replace(urls, "").replace(/[ \t]+([.,;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
}

const plain = (line: string) => line.replace(/^[ \t]*(?:#{1,6}[ \t]+|[-*•][ \t]+|\d+[.)][ \t]+|>[ \t]*)/, "").replace(/\*\*|__/g, "").trim();
const isTable = (line: string) => /^[ \t]*\|/.test(line) || /^[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*$/.test(line);

/**
 * At most five short lines, no table, no headings, no citations, no source list. From the model's RESUMO when there
 * is one, otherwise from the start of the details.
 */
export function shortSummary(parts: AnswerParts, maxLines = 5, maxChars = 700): string {
  const source = (parts.summary?.trim() || parts.details).split(gapsHeading)[0] ?? "";
  const lines: string[] = [];
  let size = 0;
  for (const raw of source.split("\n")) {
    if (isTable(raw) || /^[ \t]*(?:fontes|refer[êe]ncias)\b/iu.test(raw)) continue;
    const line = withoutMarkers(plain(raw));
    if (!line || !/[\p{L}\p{N}]/u.test(line)) continue;
    if (lines.length >= maxLines || size + line.length > maxChars) {
      if (!lines.length) lines.push(cut(line, maxChars));
      break;
    }
    lines.push(line);
    size += line.length;
  }
  return lines.join("\n");
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const stop = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  return stop > max / 2 ? head.slice(0, stop + 1) : head.slice(0, head.lastIndexOf(" ")).trimEnd() + "…";
}

/** Up to five statements of the details that carry a citation, without the markers. */
export function keyFacts(details: string, max = 5): string[] {
  // The answer only: not the gaps section, not the code-written source list under it.
  const body = (details.split(gapsHeading)[0] ?? "").split(sourceListHeading)[0] ?? "";
  const facts: string[] = [];
  for (const raw of body.split("\n")) {
    if (isTable(raw) || /^\s*\[\d{1,3}\]\s/.test(raw)) continue;
    for (const sentence of raw.split(/(?<=[.!?…])\s+(?=[\p{Lu}\p{N}*"“(])/u)) {
      if (!/\[\d{1,3}/.test(sentence)) continue;
      const fact = cut(withoutMarkers(plain(sentence)), 220);
      if (fact.length >= 8 && !facts.includes(fact)) facts.push(fact);
      if (facts.length >= max) return facts;
    }
  }
  return facts;
}

/** The "O que não consegui confirmar" section on one line, or undefined when there is none. */
export function gapsLine(details: string): string | undefined {
  const match = gapsHeading.exec(details);
  if (!match) return undefined;
  const own = match[0].replace(/^[^:]*:?/, "");
  const rest = details.slice(match.index + match[0].length).split(/\n[ \t]*\n(?=[ \t]*(?:#{1,6}|fontes|o que a busca))/iu)[0] ?? "";
  const text = withoutMarkers([own, ...rest.split("\n")].map(plain).filter(Boolean).join("; ")).replace(/^[;:\s]+/, "");
  return text ? cut(text, 240) : undefined;
}

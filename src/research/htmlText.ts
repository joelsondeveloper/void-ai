/**
 * Turns an HTML page into the plain text a reader sees. Everything a reader does not see is dropped before the text
 * reaches a model: scripts, styles, comments, templates, forms' hidden fields, elements marked hidden or styled
 * invisible, and zero-width or direction-control characters. Hidden text is the usual carrier of prompt injection.
 *
 * A small tolerant tokenizer, not a full parser: unclosed elements are closed by their parent, stray end tags are
 * ignored, and an unterminated hidden element hides the rest of the page (the safe direction).
 */

export interface PageText {
  title?: string;
  /** ISO date when the page states when it was published or updated. */
  published?: string;
  text: string;
}

const dropped = new Set(["script", "style", "noscript", "template", "svg", "math", "iframe", "object", "embed", "canvas",
  "head", "select", "textarea", "button", "dialog", "audio", "video", "map"]);
const voids = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const blocks = new Set(["p", "div", "section", "article", "main", "header", "footer", "aside", "nav", "li", "ul", "ol", "table",
  "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "figure", "figcaption", "dd", "dt", "dl", "br", "hr", "address", "summary", "details"]);
const rawText = new Set(["script", "style", "textarea", "title", "noscript", "template", "xmp"]);

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", laquo: "«", raquo: "»", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", copy: "©", reg: "®", trade: "™",
  euro: "€", deg: "°", middot: "·", bull: "•", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", atilde: "ã",
  otilde: "õ", ccedil: "ç", agrave: "à", acirc: "â", ecirc: "ê", ocirc: "ô", Aacute: "Á", Eacute: "É", Iacute: "Í",
  Oacute: "Ó", Uacute: "Ú", Atilde: "Ã", Otilde: "Õ", Ccedil: "Ç", Agrave: "À", Acirc: "Â", Ecirc: "Ê", Ocirc: "Ô", uuml: "ü" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);?/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    }
    return named[body] ?? named[body.toLowerCase()] ?? whole;
  });
}

/** Zero-width characters, bidirectional controls and other format characters that hide or reorder text. */
const invisible = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ\u{e0000}-\u{e007f}]/gu;

export function stripInvisible(text: string): string {
  return text.replace(invisible, "");
}

function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of tag.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = (match[1] ?? "").toLowerCase();
    if (!found.has(name)) found.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""));
  }
  return found;
}

function hiddenByAttributes(name: string, attrs: Map<string, string>): boolean {
  if (attrs.has("hidden") || attrs.get("aria-hidden")?.toLowerCase() === "true") return true;
  if (name === "input" && attrs.get("type")?.toLowerCase() === "hidden") return true;
  const style = (attrs.get("style") ?? "").toLowerCase().replace(/\s+/g, "");
  if (/display:none|visibility:hidden|visibility:collapse|opacity:0(?![.\d])|opacity:0?\.0+(?!\d)|font-size:0(?![.\d])|font-size:0(?:px|em|rem|%)|(?:^|;)(?:width|height):0(?:px)?(?:;|$)|clip:rect\(0|clip-path:inset\(50%|text-indent:-\d{3,}|left:-\d{3,}|top:-\d{3,}|color:transparent/.test(style)) return true;
  const classes = ` ${(attrs.get("class") ?? "").toLowerCase()} `;
  return /\s(?:hidden|d-none|sr-only|visually-hidden|screen-reader-text|invisible)\s/.test(classes);
}

function isoDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value.trim());
  if (!Number.isFinite(time)) return undefined;
  const year = new Date(time).getUTCFullYear();
  return year >= 1990 && year <= 2100 ? new Date(time).toISOString().slice(0, 10) : undefined;
}

const dateMeta = new Set(["article:published_time", "article:modified_time", "og:updated_time", "date", "dc.date", "dc.date.issued",
  "dcterms.created", "dcterms.modified", "pubdate", "publishdate", "publish-date", "datepublished", "datemodified", "last-modified"]);

export function htmlToText(html: string): PageText {
  // Comments and CDATA go first: their content is never shown, and a comment may contain fake tags.
  const source = html.replace(/<!--[\s\S]*?(?:-->|$)/g, " ").replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/g, " ");
  const out: string[] = [];
  let title: string | undefined;
  let published: string | undefined;
  /** Open elements, and whether each one hides its content. */
  const stack: { name: string; hidden: boolean }[] = [];
  const hidden = () => stack.length > 0 && stack[stack.length - 1]?.hidden === true;
  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>|<![^>]*>|<\?[^>]*>/g;
  let cursor = 0;
  const text = (chunk: string) => { if (!hidden() && chunk) out.push(chunk); };

  for (let match = tagPattern.exec(source); match; match = tagPattern.exec(source)) {
    text(source.slice(cursor, match.index));
    cursor = tagPattern.lastIndex;
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    const closing = match[0][1] === "/";
    if (closing) {
      const index = stack.map(({ name: open }) => open).lastIndexOf(name);
      if (index >= 0) stack.length = index;
      if (blocks.has(name)) text("\n");
      continue;
    }
    const attrs = attributes(match[2] ?? "");
    if (name === "meta") {
      const key = (attrs.get("property") ?? attrs.get("name") ?? attrs.get("itemprop") ?? "").toLowerCase();
      if (!published && dateMeta.has(key)) published = isoDate(attrs.get("content"));
      continue;
    }
    if (name === "time" && !published) published = isoDate(attrs.get("datetime"));
    if (rawText.has(name)) {
      // Raw text runs to its own end tag; nothing inside is markup.
      const end = new RegExp(`</${name}\\s*>`, "i");
      const rest = source.slice(cursor);
      const found = end.exec(rest);
      const body = found ? rest.slice(0, found.index) : rest;
      cursor += found ? found.index + found[0].length : rest.length;
      tagPattern.lastIndex = cursor;
      if (name === "title" && !title) title = stripInvisible(decodeEntities(body)).replace(/\s+/g, " ").trim().slice(0, 300) || undefined;
      continue;
    }
    if (blocks.has(name)) text("\n");
    if (name === "img") {
      const alt = attrs.get("alt")?.trim();
      if (alt && !hiddenByAttributes(name, attrs)) text(` ${alt} `);
      continue;
    }
    if (voids.has(name) || match[0].endsWith("/>")) continue;
    stack.push({ name, hidden: hidden() || dropped.has(name) || hiddenByAttributes(name, attrs) });
  }
  text(source.slice(cursor));

  const body = stripInvisible(decodeEntities(out.join("")))
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { ...(title ? { title } : {}), ...(published ? { published } : {}), text: body };
}

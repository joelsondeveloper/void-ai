import type { ModelToolSpec } from "../types/model.js";

/**
 * Free models sometimes write a tool call as text instead of making it, in several shapes seen live:
 *
 *   <tool_call>{"name": "ask_research", "arguments": {"task": "..."}}</tool_call>
 *   <tool_call><function=ask_research><parameter=task>...</parameter></function></tool_call>
 *   <function=fetch_page><parameter=url>https://...</parameter></function>
 *   {"name": "web_search", "arguments": {"query": "..."}}            (bare, or in a ```json fence)
 *   [remember "Prefere TypeScript", "profile"] Anotei.                 (bracket echo)
 *
 * This module turns them back into calls, so the tool loop can run them through the same validation as real ones,
 * and tells the caller when the text carries call markup it could not read, so it is never shown to the user.
 */
export interface WrittenCall { readonly name: string; readonly arguments: string }

export interface WrittenCalls {
  readonly calls: readonly WrittenCall[];
  /** The content without the calls. */
  readonly rest: string;
  /** Call markup that could not be read into a call. */
  readonly malformed: boolean;
}

const markup = /<\s*\/?\s*(?:tool_call|function\s*=|parameter\s*=)/i;
/** True when the text still carries tool-call markup that must never reach the user. */
export const hasCallMarkup = (text: string) => markup.test(text);

function properties(spec: ModelToolSpec | undefined): [string, Record<string, unknown>][] {
  const props = spec?.parameters.properties;
  return props && typeof props === "object" ? Object.entries(props as Record<string, Record<string, unknown>>) : [];
}

/** A text value read for a parameter, typed by the tool's schema (numbers, booleans, objects). */
function typed(value: string, schema: Record<string, unknown> | undefined): unknown {
  const text = value.trim();
  const type = schema?.type;
  if ((type === "integer" || type === "number") && /^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
  if ((type === "object" || type === "array") && /^[[{]/.test(text)) {
    try { return JSON.parse(text); } catch { return text; }
  }
  return text;
}

function fromJson(text: string): WrittenCall | undefined {
  let value: unknown;
  try { value = JSON.parse(text.trim()); } catch { return undefined; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const name = record.name ?? record.tool ?? record.function;
  if (typeof name !== "string" || !name) return undefined;
  const args = record.arguments ?? record.parameters ?? record.args ?? {};
  return { name, arguments: typeof args === "string" ? args : JSON.stringify(args) };
}

function fromFunctionTags(text: string, specs: ReadonlyMap<string, ModelToolSpec>): WrittenCall | undefined {
  const head = /<\s*function\s*=\s*([^>\s]+)\s*>/i.exec(text);
  if (!head?.[1]) return undefined;
  const name = head[1].trim();
  const body = text.slice(head.index + head[0].length).replace(/<\s*\/\s*function\s*>[\s\S]*$/i, "");
  const schema = new Map(properties(specs.get(name)));
  const args: Record<string, unknown> = {};
  for (const match of body.matchAll(/<\s*parameter\s*=\s*([^>\s]+)\s*>([\s\S]*?)(?:<\s*\/\s*parameter\s*>|(?=<\s*parameter\s*=)|$)/gi)) {
    const key = match[1]?.trim();
    if (key) args[key] = typed(match[2] ?? "", schema.get(key));
  }
  // <function=name>{"query": "x"}</function>
  if (!Object.keys(args).length && /^\s*\{/.test(body)) {
    try { return { name, arguments: JSON.stringify(JSON.parse(body.trim())) }; } catch { /* Read as no arguments. */ }
  }
  return { name, arguments: JSON.stringify(args) };
}

/** `[remember "x", "profile"]`: positional values in the order the schema declares its properties. */
function fromBracket(name: string, inner: string, spec: ModelToolSpec): WrittenCall {
  const text = inner.trim();
  if (text.startsWith("{")) {
    try { return { name, arguments: JSON.stringify(JSON.parse(text)) }; } catch { /* Positional below. */ }
  }
  const values = [...text.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s,]+)/g)].map((match) => match[1] ?? match[2] ?? match[3] ?? "");
  const keys = properties(spec);
  const args: Record<string, unknown> = {};
  values.forEach((value, index) => {
    const entry = keys[index];
    if (entry) args[entry[0]] = typed(value, entry[1]);
  });
  return { name, arguments: JSON.stringify(args) };
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function extractWrittenToolCalls(content: string, offered: readonly ModelToolSpec[]): WrittenCalls {
  const specs = new Map(offered.map((spec) => [spec.name, spec]));
  const calls: WrittenCall[] = [];
  let malformed = false;
  let rest = content;

  // 1. <tool_call> blocks, closed or running to the end of the text.
  rest = rest.replace(/<\s*tool_call\s*>([\s\S]*?)(?:<\s*\/\s*tool_call\s*>|$)/gi, (_whole, inner: string) => {
    const call = fromJson(inner) ?? fromFunctionTags(inner, specs);
    if (call) calls.push(call); else malformed = true;
    return " ";
  });
  // 2. Bare <function=...> blocks.
  rest = rest.replace(/<\s*function\s*=[\s\S]*?(?:<\s*\/\s*function\s*>|$)/gi, (whole: string) => {
    const call = fromFunctionTags(whole, specs);
    if (call) calls.push(call); else malformed = true;
    return " ";
  });
  // 3. A bare or fenced JSON call, when its name is an offered tool.
  if (specs.size) {
    rest = rest.replace(/```(?:json)?\s*(\{[\s\S]*?\})\s*```|^\s*(\{[\s\S]*\})\s*$/g, (whole: string, fenced?: string, bare?: string) => {
      const call = fromJson(fenced ?? bare ?? "");
      if (!call || !specs.has(call.name)) return whole;
      calls.push(call);
      return " ";
    });
  }
  // 4. Bracket echoes of an offered tool's name.
  if (specs.size) {
    const names = [...specs.keys()].map(escape).join("|");
    rest = rest.replace(new RegExp(`\\[\\s*(${names})(?![\\p{L}\\p{N}_])([^\\]\\n]*)\\]`, "gu"), (_whole, name: string, inner: string) => {
      const spec = specs.get(name);
      if (spec) calls.push(fromBracket(name, inner, spec));
      return " ";
    });
  }
  if (hasCallMarkup(rest)) {
    malformed = true;
    rest = rest.replace(/<\s*\/?\s*(?:tool_call|function\s*=[^>]*|parameter\s*=[^>]*|function|parameter)\s*>/gi, " ");
  }
  return { calls, rest: rest.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim(), malformed };
}

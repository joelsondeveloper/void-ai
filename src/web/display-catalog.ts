/**
 * DisplaySchema v2 (0.4.6): the renderer assembles pieces from a catalog instead of writing style.
 *
 * A flat map `{ version: 2, title, root, elements: { id: { type, props, children } } }`, the shape of json-render and
 * A2UI. The catalog is the data subset of the HUD kit (web/app/hud). Props are semantic enums and data, never a color,
 * a font, CSS or a pixel: the host draws every piece with its own tokens, so a generated display cannot leave the
 * palette. Validation is per element: an invalid piece becomes a placeholder instead of taking the surface down, and
 * every problem carries a code (UNALLOWED_CHILD, INVALID_PROP...) the repair round sends back to the model.
 *
 * The renderer's prompt is written from this same catalog (catalogPrompt), so the model and the validator can never
 * disagree about what exists. docs/research/stark-ui.md, "O renderer deixa de escrever estilo e passa a montar peças".
 */

// ---------- types ----------

export type Cell = string | number | null;
export type StepState = "pendente" | "ativo" | "concluido" | "decisao" | "falha";
/** Panels a button may open: the built-in windows of ui-contracts (kept literal here to avoid a cycle; a test checks they match). */
export const actionPanels = ["settings", "usage", "sessions", "operations", "memory", "research"] as const;
export type ActionPanel = typeof actionPanels[number];
/**
 * Named actions the host runs. Neither carries code. enviar_mensagem and enviar_formulario send text to VOID as the
 * person's own message, so the host runs them only on a real gesture (a trusted click or submit), never on render.
 */
export type DisplayAction = { name: "enviar_mensagem"; text: string } | { name: "abrir_painel"; panel: ActionPanel };

export interface DisplayElement { type: string; props: Record<string, unknown>; children?: string[] }
export interface Display { version: 2; title: string; root: string; elements: Record<string, DisplayElement> }

/** The first schema (0.1–0.4.4): three blocks. Still accepted on the way in and upgraded, so saved artifacts reopen. */
export type LegacyBlock =
  | { kind: "card"; title: string; value: string | number; detail?: string }
  | { kind: "table"; title: string; columns: string[]; rows: Cell[][] }
  | { kind: "bar_chart"; title: string; points: { label: string; value: number }[] };
export interface LegacyDisplay { title: string; blocks: LegacyBlock[] }

export type IssueCode = "SCHEMA" | "TITLE" | "ROOT_MISSING" | "LIMIT" | "DEPTH" | "UNKNOWN_TYPE" | "UNKNOWN_FIELD" | "MISSING_PROP" |
  "INVALID_PROP" | "UNKNOWN_PROP" | "CHILDREN_NOT_ALLOWED" | "MISSING_ELEMENT" | "DUPLICATE_PARENT" | "UNALLOWED_CHILD" |
  "TOO_MANY_CHILDREN" | "EMPTY_CONTAINER" | "UNREACHABLE";
/** erro asks for repair; aviso is cleaned up silently (an orphan element, an unknown optional prop dropped). */
export interface DisplayIssue { code: IssueCode; level: "erro" | "aviso"; id?: string; prop?: string; message: string }
export interface DisplayValidation { display?: Display; issues: DisplayIssue[] }

export const displayLimits = { elements: 60, depth: 8, children: 12 } as const;

// ---------- props ----------

type Prop =
  | { kind: "text"; max: number; note?: string }
  | { kind: "number"; note?: string }
  | { kind: "value" }
  | { kind: "enum"; values: readonly string[] }
  | { kind: "int"; min: number; max: number }
  | { kind: "points" } | { kind: "columns" } | { kind: "rows" } | { kind: "items" } | { kind: "steps" } | { kind: "options" } | { kind: "action" };
type PropSpec = Prop & { required?: boolean };

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const only = (value: Record<string, unknown>, ...allowed: string[]) => Object.keys(value).every((key) => allowed.includes(key));
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e15;
const cell = (value: unknown): value is Cell => value === null || number(value) || (typeof value === "string" && value.length <= 240);
const list = (value: unknown, min: number, max: number): value is unknown[] => Array.isArray(value) && value.length >= min && value.length <= max;
const steps: readonly StepState[] = ["pendente", "ativo", "concluido", "decisao", "falha"];

function validProp(spec: Prop, value: unknown): boolean {
  switch (spec.kind) {
    case "text": return text(value, spec.max);
    case "number": return number(value);
    case "value": return number(value) || text(value, 120);
    case "enum": return typeof value === "string" && spec.values.includes(value);
    case "int": return Number.isInteger(value) && (value as number) >= spec.min && (value as number) <= spec.max;
    case "points": return list(value, 1, 20) && value.every((point) => record(point) && only(point, "label", "value") && text(point.label, 60) && number(point.value));
    case "columns": return list(value, 1, 8) && value.every((column) => text(column, 60));
    case "rows": return list(value, 1, 50) && value.every((row) => list(row, 1, 8) && row.every(cell));
    case "items": return list(value, 1, 50) && value.every((item) => record(item) && only(item, "title", "meta") && text(item.title, 200) &&
      (item.meta === undefined || text(item.meta, 120)));
    case "steps": return list(value, 1, 20) && value.every((step) => record(step) && only(step, "title", "state", "time", "detail") &&
      text(step.title, 160) && steps.includes(step.state as StepState) && (step.time === undefined || text(step.time, 24)) &&
      (step.detail === undefined || text(step.detail, 240)));
    case "options": return list(value, 2, 12) && value.every((option) => text(option, 60)) && new Set(value).size === value.length;
    case "action": return record(value) && (
      (value.name === "enviar_mensagem" && only(value, "name", "text") && text(value.text, 500)) ||
      (value.name === "abrir_painel" && only(value, "name", "panel") && actionPanels.includes(value.panel as ActionPanel)));
  }
}

function describeProp(spec: PropSpec): string {
  const base = (() => {
    switch (spec.kind) {
      case "text": return `texto até ${spec.max}` + (spec.note ? ` (${spec.note})` : "");
      case "number": return "número" + (spec.note ? ` (${spec.note})` : "");
      case "value": return "número ou texto curto";
      case "enum": return spec.values.join("|");
      case "int": return `inteiro ${spec.min}–${spec.max}`;
      case "points": return "[{label,value:número}] 1–20";
      case "columns": return "[texto] 1–8";
      case "rows": return "[[texto|número|null]] 1–50 linhas, cada uma com o número de colunas";
      case "items": return "[{title,meta?}] 1–50";
      case "steps": return `[{title,state:${steps.join("|")},time?,detail?}] 1–20`;
      case "options": return "[texto] 2–12, sem repetir";
      case "action": return `{name:'enviar_mensagem',text} ou {name:'abrir_painel',panel:${actionPanels.join("|")}}`;
    }
  })();
  return spec.required ? base : base + ", opcional";
}

// ---------- catalog ----------

interface Entry {
  summary: string;
  props: Record<string, PropSpec>;
  /** Absent: a leaf. `only` limits the child types; min defaults to 1. */
  children?: { min?: number; max: number; only?: readonly string[] };
  /** The piece exists only inside one of these parents (a tab inside Tabs, a field inside Form). */
  parent?: readonly string[];
  /** Not offered to the model: the host's own stand-in for a piece that failed validation. */
  internal?: true;
}

const gap = { kind: "enum", values: ["s", "m", "l"] } as const;
const fields = ["Field", "Select", "Switch", "Slider"] as const;
const t = (max: number, required = true, note?: string): PropSpec => ({ kind: "text", max, required, ...(note ? { note } : {}) });

export const displayCatalog: Record<string, Entry> = {
  Stack: { summary: "Pilha vertical de peças (ou uma linha com direction row).", children: { max: displayLimits.children },
    props: { gap, direction: { kind: "enum", values: ["column", "row"] } } },
  Grid: { summary: "Colunas lado a lado; vira uma coluna no celular.", children: { max: displayLimits.children },
    props: { columns: { kind: "int", min: 1, max: 4, required: true }, gap } },
  Frame: { summary: "Moldura que agrupa peças com um título. tone ativo marca o que está em destaque; decisao, o que pede escolha.",
    children: { max: displayLimits.children }, props: { title: t(80, false), tone: { kind: "enum", values: ["neutro", "ativo", "decisao"] } } },
  Text: { summary: "Parágrafo. variant titulo para um subtítulo, apoio para texto secundário.",
    props: { text: t(600), variant: { kind: "enum", values: ["corpo", "apoio", "titulo"] } } },
  Stat: { summary: "Um número-chave com rótulo e unidade.",
    props: { label: t(60), value: { kind: "value", required: true }, unit: t(16, false), detail: t(160, false), size: { kind: "enum", values: ["s", "m"] } } },
  Meter: { summary: "Quantidade contra um limite (cota, progresso): barra ou anel.",
    props: { label: t(60), value: { kind: "number", required: true }, max: { kind: "number", note: "padrão 1" }, text: t(40, false, "valor por extenso"),
      shape: { kind: "enum", values: ["bar", "ring"] } } },
  Chart: { summary: "Gráfico de barras ou linha com uma série. highlight é o índice do ponto em destaque.",
    props: { title: t(80), summary: t(240, true, "o que o gráfico mostra, para leitores de tela"), points: { kind: "points", required: true },
      kind: { kind: "enum", values: ["bar", "line"] }, highlight: { kind: "int", min: 0, max: 19 } } },
  Table: { summary: "Tabela com legenda, colunas e linhas.",
    props: { caption: t(80), columns: { kind: "columns", required: true }, rows: { kind: "rows", required: true } } },
  List: { summary: "Lista de itens com título e um detalhe curto.", props: { label: t(80), items: { kind: "items", required: true } } },
  Timeline: { summary: "Linha do tempo de etapas com estado.", props: { label: t(80), steps: { kind: "steps", required: true } } },
  Chip: { summary: "Estado curto (ícone e texto).", props: { text: t(40), tone: { kind: "enum", values: ["neutro", "ativo", "concluido", "aguardando", "falha"] } } },
  Alert: { summary: "Aviso que importa agora. falha só para uma falha real. Filhos: até 3 Button.", children: { min: 0, max: 3, only: ["Button"] },
    props: { title: t(80), text: t(300, false), tone: { kind: "enum", values: ["neutro", "decisao", "falha"] } } },
  Disclosure: { summary: "Detalhes recolhidos, fechados por padrão.", children: { max: displayLimits.children }, props: { summary: t(80) } },
  Tabs: { summary: "Abas; cada filho é um Tab.", children: { min: 2, max: 6, only: ["Tab"] }, props: { label: t(80) } },
  Tab: { summary: "Uma aba de Tabs, com as peças dela.", parent: ["Tabs"], children: { max: displayLimits.children }, props: { label: t(40) } },
  Button: { summary: "Ação executada pelo VOID quando a pessoa clica: enviar uma mensagem ou abrir um painel. Nunca roda sozinha.",
    props: { label: t(40), action: { kind: "action", required: true }, variant: { kind: "enum", values: ["primary", "secondary", "quiet"] } } },
  Form: { summary: "Formulário: ao enviar, o VOID recebe message seguido de cada rótulo com o valor preenchido. Filhos: Field, Select, Switch, Slider, Text.",
    children: { max: 8, only: [...fields, "Text"] }, props: { label: t(80), submit: t(40, true, "texto do botão"), message: t(200, true, "início da mensagem") } },
  Field: { summary: "Campo de texto ou número (dentro de Form).", parent: ["Form"],
    props: { label: t(60), kind: { kind: "enum", values: ["text", "number"] }, placeholder: t(60, false), hint: t(120, false) } },
  Select: { summary: "Escolha fechada (dentro de Form).", parent: ["Form"], props: { label: t(60), options: { kind: "options", required: true } } },
  Switch: { summary: "Liga/desliga (dentro de Form).", parent: ["Form"], props: { label: t(60) } },
  Slider: { summary: "Valor num intervalo (dentro de Form).", parent: ["Form"],
    props: { label: t(60), min: { kind: "number", required: true }, max: { kind: "number", required: true }, step: { kind: "number" } } },
  Placeholder: { summary: "Peça que não passou na validação.", internal: true, props: { reason: { kind: "text", max: 40, required: true } } },
};

export const displayTypes = Object.keys(displayCatalog).filter((type) => !displayCatalog[type]!.internal);

// ---------- legacy ----------

function legacyBlock(value: unknown): value is LegacyBlock {
  if (!record(value) || !text(value.title, 120)) return false;
  switch (value.kind) {
    case "card": return only(value, "kind", "title", "value", "detail") && (text(value.value, 120) || number(value.value)) &&
      (value.detail === undefined || (typeof value.detail === "string" && value.detail.length <= 240));
    case "table": {
      const { columns, rows } = value;
      return only(value, "kind", "title", "columns", "rows") && list(columns, 1, 8) && columns.every((column) => text(column, 120)) &&
        list(rows, 1, 50) && rows.every((row) => Array.isArray(row) && row.length === columns.length && row.every(cell));
    }
    case "bar_chart": return only(value, "kind", "title", "points") && list(value.points, 1, 20) &&
      value.points.every((point) => record(point) && only(point, "label", "value") && text(point.label, 120) && number(point.value));
    default: return false;
  }
}

export function isLegacyDisplay(value: unknown): value is LegacyDisplay {
  return record(value) && only(value, "title", "blocks") && text(value.title, 120) && list(value.blocks, 1, 8) && value.blocks.every(legacyBlock);
}

/** card → Stat, table → Table, bar_chart → Chart, under a Stack. Labels past the v2 limits are cut, never dropped. */
export function upgradeLegacy(legacy: LegacyDisplay): Display {
  const cut = (value: string, max: number) => value.length > max ? value.slice(0, max - 1) + "…" : value;
  const elements: Record<string, DisplayElement> = {};
  const children = legacy.blocks.map((block, index) => {
    const id = "b" + (index + 1);
    elements[id] = block.kind === "card"
      ? { type: "Stat", props: { label: cut(block.title, 60), value: typeof block.value === "string" ? cut(block.value, 120) : block.value,
        ...(block.detail?.trim() ? { detail: cut(block.detail, 160) } : {}) } }
      : block.kind === "table"
        ? { type: "Table", props: { caption: cut(block.title, 80), columns: block.columns.map((column) => cut(column, 60)), rows: block.rows } }
        : { type: "Chart", props: { title: cut(block.title, 80), summary: cut(block.title + ": " + block.points.map(({ label, value }) =>
          label + " " + value).join(", "), 240), points: block.points.map(({ label, value }) => ({ label: cut(label, 60), value })) } };
    return id;
  });
  return { version: 2, title: legacy.title, root: "raiz", elements: { raiz: { type: "Stack", props: {}, children }, ...elements } };
}

// ---------- validation ----------

const idPattern = /^[a-zA-Z0-9_-]{1,40}$/;

/**
 * Checks a display element by element and returns a clean copy: invalid pieces become Placeholder, unknown optional
 * props and orphans are dropped, missing children are skipped. `display` is absent only when nothing can be shown (no
 * root, or the root itself failed). A legacy schema is upgraded first and comes back without issues.
 */
export function validateDisplay(value: unknown): DisplayValidation {
  if (isLegacyDisplay(value)) return { display: upgradeLegacy(value), issues: [] };
  const issues: DisplayIssue[] = [];
  const issue = (code: IssueCode, message: string, extra: { id?: string; prop?: string; level?: "erro" | "aviso" } = {}) =>
    issues.push({ code, level: extra.level ?? "erro", message, ...(extra.id ? { id: extra.id } : {}), ...(extra.prop ? { prop: extra.prop } : {}) });
  if (!record(value) || !record(value.elements)) {
    issue("SCHEMA", "Retorne {version:2,title,root,elements}, com elements um objeto de peças por id.");
    return { issues };
  }
  if (!only(value, "version", "title", "root", "elements")) issue("UNKNOWN_FIELD", "Use só version, title, root e elements no topo.", { level: "aviso" });
  if (value.version !== undefined && value.version !== 2) issue("SCHEMA", "version deve ser 2.");
  let title = "Visualização";
  if (text(value.title, 120)) title = value.title.trim();
  else issue("TITLE", "title é obrigatório (texto até 120).");
  const source = value.elements;
  const root = value.root;
  if (typeof root !== "string" || !Object.hasOwn(source, root)) {
    issue("ROOT_MISSING", "root deve ser o id de uma peça em elements.");
    return { issues };
  }

  const elements: Record<string, DisplayElement> = {};
  const seen = new Set<string>();
  let count = 0;
  const placeholder = (id: string, reason: IssueCode) => { elements[id] = { type: "Placeholder", props: { reason } }; return id; };

  const visit = (id: string, depth: number, parent: string | undefined): string | undefined => {
    seen.add(id);
    if (++count > displayLimits.elements) {
      issue("LIMIT", `Use no máximo ${displayLimits.elements} peças.`, { id });
      return;
    }
    if (!idPattern.test(id)) {
      issue("SCHEMA", "Ids usam letras, números, - e _ (até 40).", { id });
      return placeholder("x" + count, "SCHEMA");
    }
    if (depth > displayLimits.depth) {
      issue("DEPTH", `Aninhe no máximo ${displayLimits.depth} níveis.`, { id });
      return placeholder(id, "DEPTH");
    }
    const raw = source[id];
    if (!record(raw) || typeof raw.type !== "string") {
      issue("SCHEMA", "Cada peça é {type,props,children?}.", { id });
      return placeholder(id, "SCHEMA");
    }
    if (!only(raw, "type", "props", "children")) issue("UNKNOWN_FIELD", "Uma peça tem só type, props e children.", { id, level: "aviso" });
    const entry = Object.hasOwn(displayCatalog, raw.type) ? displayCatalog[raw.type] : undefined;
    if (!entry) {
      issue("UNKNOWN_TYPE", `Tipo desconhecido "${raw.type.slice(0, 40)}". Use: ${displayTypes.join(", ")}.`, { id });
      return placeholder(id, "UNKNOWN_TYPE");
    }
    if (entry.parent && (!parent || !entry.parent.includes(parent))) {
      issue("UNALLOWED_CHILD", `${raw.type} só pode ficar dentro de ${entry.parent.join(" ou ")}.`, { id });
      return placeholder(id, "UNALLOWED_CHILD");
    }
    const props: Record<string, unknown> = {};
    const given = raw.props === undefined ? {} : raw.props;
    if (!record(given)) {
      issue("SCHEMA", "props deve ser um objeto.", { id });
      return placeholder(id, "SCHEMA");
    }
    let broken: IssueCode | undefined;
    for (const [name, spec] of Object.entries(entry.props)) {
      const prop = given[name];
      if (prop === undefined) {
        if (spec.required) { issue("MISSING_PROP", `${raw.type} precisa de ${name} (${describeProp(spec)}).`, { id, prop: name }); broken ??= "MISSING_PROP"; }
        continue;
      }
      if (validProp(spec, prop)) props[name] = prop;
      else if (spec.required) { issue("INVALID_PROP", `${name} de ${raw.type} deve ser ${describeProp(spec)}.`, { id, prop: name }); broken ??= "INVALID_PROP"; }
      else issue("INVALID_PROP", `${name} de ${raw.type} deve ser ${describeProp(spec)}; foi ignorado.`, { id, prop: name });
    }
    for (const name of Object.keys(given)) {
      if (!Object.hasOwn(entry.props, name)) issue("UNKNOWN_PROP", `${raw.type} não tem a prop ${name.slice(0, 40)}; foi ignorada.`,
        { id, prop: name.slice(0, 40), level: "aviso" });
    }
    // Cross-prop rules the single-prop checks cannot see.
    if (!broken && raw.type === "Table" && (props.rows as Cell[][]).some((row) => row.length !== (props.columns as string[]).length)) {
      issue("INVALID_PROP", "Cada linha de Table tem exatamente o número de colunas.", { id, prop: "rows" });
      broken = "INVALID_PROP";
    }
    if (!broken && raw.type === "Slider" && (props.min as number) >= (props.max as number)) {
      issue("INVALID_PROP", "min de Slider deve ser menor que max.", { id, prop: "min" });
      broken = "INVALID_PROP";
    }
    if (!broken && raw.type === "Chart" && typeof props.highlight === "number" && props.highlight >= (props.points as unknown[]).length) {
      issue("INVALID_PROP", "highlight aponta para um ponto que não existe; foi ignorado.", { id, prop: "highlight" });
      delete props.highlight;
    }
    if (broken) return placeholder(id, broken);

    const element: DisplayElement = { type: raw.type, props };
    if (!entry.children) {
      if (raw.children !== undefined && !(Array.isArray(raw.children) && raw.children.length === 0)) {
        issue("CHILDREN_NOT_ALLOWED", `${raw.type} não tem filhos.`, { id });
      }
    } else {
      const wanted = raw.children === undefined ? [] : raw.children;
      if (!Array.isArray(wanted)) {
        issue("SCHEMA", "children é uma lista de ids.", { id });
        return placeholder(id, "SCHEMA");
      }
      if (wanted.length > entry.children.max) issue("TOO_MANY_CHILDREN", `${raw.type} aceita até ${entry.children.max} filhos.`, { id });
      const children: string[] = [];
      for (const child of wanted.slice(0, entry.children.max)) {
        if (typeof child !== "string" || !Object.hasOwn(source, child)) {
          issue("MISSING_ELEMENT", `O filho ${String(child).slice(0, 40)} de ${id} não existe em elements.`, { id });
          continue;
        }
        if (seen.has(child)) {
          issue("DUPLICATE_PARENT", `A peça ${child} aparece mais de uma vez (cada peça tem um só pai, sem ciclos).`, { id: child });
          continue;
        }
        const childType = record(source[child]) ? source[child].type : undefined;
        if (entry.children.only && !entry.children.only.includes(String(childType))) {
          seen.add(child);
          issue("UNALLOWED_CHILD", `${raw.type} aceita só ${entry.children.only.join(", ")} como filhos.`, { id: child });
          children.push(placeholder(child, "UNALLOWED_CHILD"));
          continue;
        }
        const shown = visit(child, depth + 1, raw.type);
        if (shown) children.push(shown);
      }
      if (children.length < (entry.children.min ?? 1)) {
        issue("EMPTY_CONTAINER", `${raw.type} precisa de pelo menos ${entry.children.min ?? 1} filho(s) válido(s).`, { id });
        return placeholder(id, "EMPTY_CONTAINER");
      }
      element.children = children;
    }
    elements[id] = element;
    return id;
  };

  const top = visit(root, 1, undefined);
  for (const id of Object.keys(source)) {
    if (!seen.has(id)) issue("UNREACHABLE", `A peça ${id.slice(0, 40)} não está ligada à raiz; foi ignorada.`, { id: id.slice(0, 40), level: "aviso" });
  }
  if (!top || elements[top]?.type === "Placeholder") return { issues };
  return { display: { version: 2, title, root: top, elements }, issues };
}

export const displayErrors = (validation: DisplayValidation) => validation.issues.filter((issue) => issue.level === "erro");

/** A v2 display that needs nothing fixed (placeholders included: they are the host's own output). */
export function isDisplay(value: unknown): value is Display {
  if (!record(value) || value.version !== 2) return false;
  const validation = validateDisplay(value);
  return !!validation.display && displayErrors(validation).length === 0;
}

/** Any schema the host accepts on the way in: v2, or the first one, which is upgraded. */
export function toDisplay(value: unknown): Display | undefined {
  if (isLegacyDisplay(value)) return upgradeLegacy(value);
  return isDisplay(value) ? value : undefined;
}

/** The last fallback: one framed paragraph, always valid. */
export function textCard(title: string, body: string): Display {
  const clean = (value: string, max: number) => value.trim().slice(0, max) || "Visualização";
  return { version: 2, title: clean(title, 120), root: "card", elements: {
    card: { type: "Frame", props: {}, children: ["texto"] },
    texto: { type: "Text", props: { text: clean(body, 600) } },
  } };
}

/** The message a Form sends: its message, then one line per field. */
export function formMessage(message: string, values: readonly { label: string; value: string }[]): string {
  return [message.trim(), ...values.map(({ label, value }) => `${label}: ${value.trim() || "—"}`)].join("\n");
}

// ---------- presentation helpers (0.4.6) ----------

const currencySymbols: Record<string, string> = { "r$": "R$", brl: "R$", "us$": "US$", "u$": "US$", usd: "US$", "$": "US$",
  "€": "€", eur: "€", "£": "£", gbp: "£" };

/** The currency a unit names ("US$", "brl", "€"), as its pt-BR symbol, or undefined when the unit is not money. */
export function currencyOf(unit: string | undefined): string | undefined {
  return unit === undefined ? undefined : currencySymbols[unit.trim().toLowerCase()];
}

const cents = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Money the pt-BR way: the symbol first, two decimals, a no-break space ("US$ 12,40", "-R$ 5,00"). */
export function formatMoney(value: number, symbol: string): string {
  return `${value < 0 ? "-" : ""}${symbol}\u00a0${cents.format(Math.abs(value))}`;
}

/** A table header that names its currency, "Preço (R$)": the bare label and the symbol for its cells. */
export function moneyColumn(label: string): { label: string; symbol: string } | undefined {
  const match = label.match(/^(.*?)\s*\(\s*([^()]+?)\s*\)\s*$/);
  const symbol = currencyOf(match?.[2]);
  return match && symbol ? { label: match[1]!.trim() || label, symbol } : undefined;
}

const titleNoise = new Set(["a", "o", "as", "os", "de", "do", "da", "dos", "das", "e", "em", "no", "na", "nos", "nas", "por", "para", "com"]);
const titleWords = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z0-9]+/)
  .filter((word) => word && !titleNoise.has(word));

/** Two titles say the same when every word of one is in the other ("Planos" and "Comparação de planos"). */
export function sameTitle(a: string, b: string): boolean {
  const [left, right] = [titleWords(a), titleWords(b)];
  if (!left.length || !right.length) return false;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  return short.every((word) => long.includes(word));
}

const titleProp: Partial<Record<string, string>> = { Frame: "title", Table: "caption", Chart: "title", Alert: "title", List: "label",
  Timeline: "label", Form: "label", Disclosure: "summary", Tabs: "label" };

/**
 * The heading the host draws above a display, or undefined when the first piece already says it: a Frame "Deploy em
 * andamento" under the title "Deploy" shows one heading, not two. The first piece is the root, or the first child of a
 * root Stack.
 */
export function displayHeading(display: Display): string | undefined {
  const root = display.elements[display.root];
  const first = root?.type === "Stack" && root.children?.[0] ? display.elements[root.children[0]] : root;
  const own = [root, first].map((element) => {
    const prop = element && titleProp[element.type];
    const value = prop ? element.props[prop] : undefined;
    return typeof value === "string" ? value : undefined;
  });
  return own.some((title) => title !== undefined && sameTitle(title, display.title)) ? undefined : display.title;
}

// ---------- prompt ----------

/** The catalog as the renderer reads it. Written from displayCatalog, so prompt and validator always agree. */
export function catalogPrompt(): string {
  const lines = displayTypes.map((type) => {
    const entry = displayCatalog[type]!;
    const props = Object.entries(entry.props).map(([name, spec]) => `${name}: ${describeProp(spec)}`).join("; ");
    const children = !entry.children ? "sem filhos" : entry.children.only
      ? `filhos: ${entry.children.only.join("|")} (${entry.children.min ?? 1}–${entry.children.max})` : `filhos: ${entry.children.min ?? 1}–${entry.children.max} peças`;
    return `- ${type}: ${entry.summary} props { ${props} }; ${children}${entry.parent ? `; só dentro de ${entry.parent.join("|")}` : ""}.`;
  });
  return [
    "DISPLAY v2: {version:2,title,root,elements:{id:{type,props,children?}}}. elements é um mapa plano; children lista ids; root é o id da peça de fora.",
    `Cada peça tem um só pai, sem ciclos. Até ${displayLimits.elements} peças e ${displayLimits.depth} níveis. Ids: letras, números, - e _.`,
    "O host desenha tudo com o próprio estilo: nunca escreva cor, fonte, CSS, pixel, HTML ou código. Props são só dados e os enums abaixo.",
    "Números em props numéricas, sem formatação; a unidade vai em unit. Dinheiro: unit é a moeda (R$, US$, €) ou o cabeçalho da coluna termina nela, \"Preço (R$)\"; o host escreve \"R$ 19,00\". Não invente dados: use os fornecidos e marque exemplos como ilustrativos.",
    "Catálogo:",
    ...lines,
  ].join("\n");
}

/** Few-shot examples in the VOID's tone. A unit test keeps every one valid. */
export const displayExamples: readonly { request: string; display: Display }[] = [
  { request: "Mostre o custo do mês: 12,40 de 20 dólares, com o gasto por semana 2,1; 3,8; 4,0; 2,5.", display: { version: 2, title: "Custo do mês", root: "raiz", elements: {
    raiz: { type: "Stack", props: {}, children: ["topo", "semanas"] },
    topo: { type: "Grid", props: { columns: 2 }, children: ["gasto", "cota"] },
    gasto: { type: "Stat", props: { label: "Gasto", value: 12.4, unit: "US$" } },
    cota: { type: "Meter", props: { label: "Cota mensal", value: 12.4, max: 20, text: "62% de US$ 20,00" } },
    semanas: { type: "Chart", props: { title: "Por semana", summary: "Gasto semanal em dólares: 2,1; 3,8; 4,0; 2,5. A terceira semana foi a maior.",
      points: [{ label: "S1", value: 2.1 }, { label: "S2", value: 3.8 }, { label: "S3", value: 4 }, { label: "S4", value: 2.5 }], highlight: 2 } },
  } } },
  { request: "Compare os planos Básico (R$ 19, 1 usuário) e Equipe (R$ 49, 5 usuários).", display: { version: 2, title: "Planos", root: "tabela", elements: {
    tabela: { type: "Table", props: { caption: "Comparação de planos", columns: ["Plano", "Preço (R$)", "Usuários"], rows: [["Básico", 19, 1], ["Equipe", 49, 5]] } },
  } } },
  { request: "Status do deploy: build concluído, testes rodando, publicação pendente.", display: { version: 2, title: "Deploy", root: "moldura", elements: {
    moldura: { type: "Frame", props: { title: "Deploy em andamento", tone: "ativo" }, children: ["etapas"] },
    etapas: { type: "Timeline", props: { label: "Etapas do deploy", steps: [
      { title: "Build", state: "concluido" }, { title: "Testes", state: "ativo" }, { title: "Publicação", state: "pendente" }] } },
  } } },
  { request: "O backup de ontem falhou por falta de espaço. Ofereça tentar de novo.", display: { version: 2, title: "Backup", root: "aviso", elements: {
    aviso: { type: "Alert", props: { title: "Backup não concluído", text: "O disco ficou sem espaço durante a cópia de ontem.", tone: "falha" }, children: ["repetir"] },
    repetir: { type: "Button", props: { label: "Tentar de novo", action: { name: "enviar_mensagem", text: "Tente o backup de novo." } } },
  } } },
  { request: "Um formulário para registrar uma despesa: descrição, valor e categoria (mercado, transporte, lazer).", display: { version: 2, title: "Nova despesa", root: "form", elements: {
    form: { type: "Form", props: { label: "Registrar despesa", submit: "Registrar", message: "Registre esta despesa:" }, children: ["descricao", "valor", "categoria"] },
    descricao: { type: "Field", props: { label: "Descrição" } },
    valor: { type: "Field", props: { label: "Valor (R$)", kind: "number" } },
    categoria: { type: "Select", props: { label: "Categoria", options: ["Mercado", "Transporte", "Lazer"] } },
  } } },
  { request: "Resumo da semana com detalhes por dia em abas (exemplo ilustrativo).", display: { version: 2, title: "Semana (ilustrativo)", root: "raiz", elements: {
    raiz: { type: "Stack", props: {}, children: ["nota", "abas"] },
    nota: { type: "Text", props: { text: "Dados ilustrativos, só para mostrar o formato.", variant: "apoio" } },
    abas: { type: "Tabs", props: { label: "Dias" }, children: ["seg", "ter"] },
    seg: { type: "Tab", props: { label: "Segunda" }, children: ["seg-lista"] },
    "seg-lista": { type: "List", props: { label: "Tarefas de segunda", items: [{ title: "Revisar contrato", meta: "concluída" }] } },
    ter: { type: "Tab", props: { label: "Terça" }, children: ["ter-lista"] },
    "ter-lista": { type: "List", props: { label: "Tarefas de terça", items: [{ title: "Reunião com a equipe", meta: "14h" }] } },
  } } },
];

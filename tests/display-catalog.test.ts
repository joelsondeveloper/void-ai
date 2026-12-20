import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AgentRenderer, rendererInstructions } from "../src/agents/AgentRenderer.js";
import { authorUnavailable } from "../src/models/providers/PaidRoutingProvider.js";
import { ExecutionError } from "../src/types/failure.js";
import type { ModelRouter } from "../src/models/ModelRouter.js";
import type { ModelRequest } from "../src/types/model.js";
import { ComponentRegistry } from "../src/web/ComponentRegistry.js";
import { compileComponent, styleViolations } from "../src/web/component-compiler.js";
import { actionPanels, catalogPrompt, currencyOf, displayCatalog, displayErrors, displayExamples, displayHeading, displayTypes, formatMoney,
  formMessage, isDisplay, moneyColumn, sameTitle, textCard, toDisplay, upgradeLegacy, validateDisplay, type Display } from "../src/web/display-catalog.js";
import { builtinWindows } from "../src/web/ui-runtime.js";
import { applyUiAction, initialLayout, isUiAction } from "../src/web/ui-contracts.js";
import { UiRuntimeService } from "../src/web/ui-runtime.js";
import { dataText, fellBack, inventedNumbers, labelledIllustrative, placeholders } from "../scripts/display-checks.js";
import { authorCases, episodeCases, rendererCases } from "../scripts/eval-roles-cases.js";

const one = (type: string, props: Record<string, unknown>, children?: string[]): Display =>
  ({ version: 2, title: "T", root: "a", elements: { a: { type, props, ...(children ? { children } : {}) } } });
const codes = (value: unknown) => validateDisplay(value).issues.map(({ code }) => code);

test("every few-shot example of the renderer's prompt is a valid display, with no warning either", () => {
  assert.ok(displayExamples.length >= 5 && displayExamples.length <= 10);
  for (const { request, display } of displayExamples) {
    assert.deepEqual(validateDisplay(display).issues, [], request);
    assert.ok(isDisplay(display), request);
  }
  // Together they show most of the catalog to the model.
  const used = new Set(displayExamples.flatMap(({ display }) => Object.values(display.elements).map(({ type }) => type)));
  assert.ok(used.size >= 14, [...used].join(","));
});

test("the prompt is written from the catalog: every piece, none of the host's own, no style vocabulary", () => {
  const prompt = catalogPrompt();
  for (const type of displayTypes) assert.match(prompt, new RegExp(`- ${type}:`));
  assert.doesNotMatch(prompt, /Placeholder/);
  assert.match(rendererInstructions, /Prefer display/);
  assert.match(rendererInstructions, /Exemplo 6/);
  // Props are data and enums: no prop of any piece is named after a look.
  for (const [type, entry] of Object.entries(displayCatalog)) {
    for (const name of Object.keys(entry.props)) assert.doesNotMatch(name, /color|colour|font|style|class|css|shadow|width|height|px/i, type + "." + name);
  }
});

test("the panels a button may open are exactly the built-in windows", () => {
  assert.deepEqual([...actionPanels].sort(), [...builtinWindows].sort());
});

test("validation is per piece: a bad piece becomes a placeholder and the rest still shows", () => {
  const value = { version: 2, title: "Painel", root: "raiz", elements: {
    raiz: { type: "Stack", props: {}, children: ["ok", "estranho", "sem-valor", "fantasma"] },
    ok: { type: "Stat", props: { label: "Total", value: 12 } },
    estranho: { type: "Carousel", props: {} },
    "sem-valor": { type: "Stat", props: { label: "Sem valor" } },
  } };
  const { display, issues } = validateDisplay(value);
  assert.ok(display);
  assert.deepEqual(issues.map(({ code }) => code), ["UNKNOWN_TYPE", "MISSING_PROP", "MISSING_ELEMENT"]);
  assert.deepEqual(display.elements.raiz!.children, ["ok", "estranho", "sem-valor"]);
  assert.equal(display.elements.estranho!.type, "Placeholder");
  assert.equal(display.elements["sem-valor"]!.props.reason, "MISSING_PROP");
  assert.equal(placeholders(display), 2);
  // The host's output, placeholders and all, travels as a valid display.
  assert.ok(isDisplay(display));
});

test("structure rules answer with A2UI-style codes", () => {
  assert.deepEqual(codes(one("Field", { label: "Nome" })), ["UNALLOWED_CHILD"]);
  assert.deepEqual(codes({ version: 2, title: "T", root: "abas", elements: {
    abas: { type: "Tabs", props: { label: "A" }, children: ["x", "y"] },
    x: { type: "Tab", props: { label: "X" }, children: ["texto"] }, texto: { type: "Text", props: { text: "oi" } },
    y: { type: "Stat", props: { label: "Y", value: 1 } } } }), ["UNALLOWED_CHILD"]);
  assert.deepEqual(codes({ version: 2, title: "T", root: "a", elements: {
    a: { type: "Stack", props: {}, children: ["b"] }, b: { type: "Stack", props: {}, children: ["a", "c"] }, c: { type: "Text", props: { text: "c" } } } }),
    ["DUPLICATE_PARENT"]);
  assert.deepEqual(codes(one("Stack", {}, [])), ["EMPTY_CONTAINER"]);
  assert.equal(validateDisplay(one("Stack", {}, [])).display, undefined, "a root that failed shows nothing");
  assert.deepEqual(codes(one("Text", { text: "oi" }, ["x"])), ["CHILDREN_NOT_ALLOWED"]);
  assert.deepEqual(codes(one("Table", { caption: "T", columns: ["a", "b"], rows: [[1]] })), ["INVALID_PROP"]);
  assert.deepEqual(codes(one("Slider", { label: "S", min: 5, max: 1 })), ["UNALLOWED_CHILD"], "a slider outside a form is refused first");
  assert.deepEqual(codes({ version: 2, title: "T", root: "nada", elements: {} }), ["ROOT_MISSING"]);
  assert.deepEqual(codes({ title: "T", blocks: "x" }), ["SCHEMA"]);
  const deep: Record<string, unknown> = {};
  for (let index = 0; index < 10; index++) deep["n" + index] = { type: "Stack", props: {}, children: ["n" + (index + 1)] };
  deep.n10 = { type: "Text", props: { text: "fundo" } };
  assert.ok(codes({ version: 2, title: "T", root: "n0", elements: deep }).includes("DEPTH"));
  const wide: Record<string, unknown> = { r: { type: "Stack", props: {}, children: [] } };
  for (let group = 0; group < 6; group++) {
    (wide.r as { children: string[] }).children.push("g" + group);
    wide["g" + group] = { type: "Stack", props: {}, children: Array.from({ length: 12 }, (_, index) => `t${group}-${index}`) };
    for (let index = 0; index < 12; index++) wide[`t${group}-${index}`] = { type: "Text", props: { text: "x" } };
  }
  assert.ok(codes({ version: 2, title: "T", root: "r", elements: wide }).includes("LIMIT"));
});

test("no prop can carry a look: unknown props and off-enum values are dropped, required ones refuse the piece", () => {
  const { display, issues } = validateDisplay(one("Text", { text: "oi", color: "#ff0000", style: { background: "red" }, variant: "neon" }));
  assert.deepEqual(issues.map(({ code, level }) => code + ":" + level), ["INVALID_PROP:erro", "UNKNOWN_PROP:aviso", "UNKNOWN_PROP:aviso"]);
  assert.deepEqual(display?.elements.a?.props, { text: "oi" });
  assert.deepEqual(codes(one("Frame", { tone: "vermelho" }, [])), ["INVALID_PROP", "EMPTY_CONTAINER"]);
  assert.deepEqual(codes(one("Button", { label: "Rodar", action: { name: "executar", code: "rm -rf" } })), ["INVALID_PROP"]);
  assert.deepEqual(codes(one("Button", { label: "Abrir", action: { name: "abrir_painel", panel: "display" } })), ["INVALID_PROP"]);
  // An orphan is cleaned up silently; it does not ask for repair.
  const orphan = validateDisplay({ ...one("Text", { text: "oi" }), elements: { a: { type: "Text", props: { text: "oi" } }, b: { type: "Text", props: { text: "b" } } } });
  assert.deepEqual(orphan.issues.map(({ code, level }) => code + ":" + level), ["UNREACHABLE:aviso"]);
  assert.equal(displayErrors(orphan).length, 0);
  assert.deepEqual(Object.keys(orphan.display!.elements), ["a"]);
});

test("the first schema is upgraded, on the way in and when an old event or artifact is applied", () => {
  const legacy = { title: "Saldo", blocks: [
    { kind: "card" as const, title: "Total", value: 8 },
    { kind: "table" as const, title: "Movimentos", columns: ["Mês", "Valor"], rows: [["Março", 8]] },
    { kind: "bar_chart" as const, title: "Variação", points: [{ label: "Março", value: -2 }] },
  ] };
  const upgraded = upgradeLegacy(legacy);
  assert.ok(isDisplay(upgraded));
  assert.deepEqual(Object.values(upgraded.elements).map(({ type }) => type), ["Stack", "Stat", "Table", "Chart"]);
  assert.deepEqual(validateDisplay(legacy).issues, []);
  assert.deepEqual(toDisplay(legacy), upgraded);
  const action = { type: "update_panel" as const, panel: "display" as const, schema: legacy };
  assert.ok(isUiAction(action));
  assert.deepEqual(applyUiAction(initialLayout, action).display, upgraded);
  assert.equal(isUiAction({ ...action, schema: one("Carousel", {}) }), false);
});

test("the fallbacks and the form message", () => {
  const card = textCard("  ", "Nada");
  assert.ok(isDisplay(card));
  assert.equal(card.title, "Visualização");
  assert.equal(formMessage("Registre:", [{ label: "Valor", value: " 12 " }, { label: "Nota", value: "" }]), "Registre:\nValor: 12\nNota: —");
});

// ---------- the renderer ----------

function renderer(replies: string[], options: { permissions?: string[]; invoke?: () => Promise<never> } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "void-display-"));
  const components = new ComponentRegistry(join(directory, "c.sqlite"));
  const requests: ModelRequest[] = [];
  const router = { generate: async (_provider: string, request: ModelRequest) => {
    requests.push(request);
    const content = replies.shift();
    if (content === undefined) throw new Error("no reply scripted");
    return { content, model: "m" };
  } } as unknown as ModelRouter;
  const agent = new AgentRenderer(router, components, new UiRuntimeService(), { providerId: "p", model: "m" });
  let handler: ((input: unknown, context: unknown) => Promise<{ response: string; action?: { type: string; schema?: Display } }>) | undefined;
  agent.register({ registerOperation: (_operation: unknown, _callers: unknown, run: never) => { handler = run; } } as never);
  const context = { executionId: "e", sessionId: "s", taskId: "t", signal: new AbortController().signal, budgetLimit: 0, metadata: {},
    permissions: new Set(options.permissions ?? ["ui-render"]), invoke: options.invoke ?? (async () => { throw new Error("no author"); }) };
  const render = (input: Record<string, unknown>) => handler!({ sessionId: "s", ...input }, context);
  return { render, requests, components, close: async () => { await components.close(); rmSync(directory, { recursive: true, force: true }); } };
}

const decision = (schema: unknown, key = "painel") => JSON.stringify({ kind: "display", key, schema });

test("when no model can write the component, the renderer falls back to a catalog display on the free route", async (t) => {
  const display = { version: 2, title: "Cronômetro", root: "a", elements: { a: { type: "Stat", props: { label: "Tempo", value: "00:00" } } } };
  let authors = 0;
  const { render, requests, components, close } = renderer([
    JSON.stringify({ kind: "author", key: "cronometro", brief: "Cronômetro com iniciar e parar.", review: false }),
    decision(display, "cronometro"),
  ], { permissions: ["ui-render", "ui-author", "isolated-preview"], invoke: async () => { authors++;
    throw new ExecutionError({ category: "api", code: authorUnavailable, retryable: false, message: "sem autor" }); } });
  t.after(close);
  const result = await render({ brief: "Crie um cronômetro" });
  assert.equal(authors, 1, "the author was tried once, through the paid route");
  assert.equal(requests.length, 2);
  // Its own marker: never the paid renderer role, so it runs on Super VL (the renderer's free route).
  assert.match(requests[1]!.messages[0]!.content, /^VOID_UI_DISPLAY\./);
  assert.match(requests[1]!.messages.at(-1)!.content, /"canAuthor":false/);
  assert.equal(result.action?.type, "update_panel");
  assert.deepEqual(result.action?.schema, display);
  assert.match(result.response, /visualização simples/);
  assert.equal((await components.latest("s", "cronometro"))?.artifact.kind, "display");
});

test("any other author failure still fails the render: only the missing author takes the detour", async (t) => {
  const { render, requests, close } = renderer([JSON.stringify({ kind: "author", key: "jogo", brief: "Jogo da velha.", review: false })],
    { permissions: ["ui-render", "ui-author", "isolated-preview"], invoke: async () => {
      throw new ExecutionError({ category: "invalid_response", code: "component_invalid", retryable: false, message: "inválido" }); } });
  t.after(close);
  await assert.rejects(render({ brief: "Crie um jogo da velha" }), /inválido/);
  assert.equal(requests.length, 1);
});

test("the renderer repairs a broken display once, with the issue codes, and shows the repaired one", async (t) => {
  const broken = { version: 2, title: "Custos", root: "a", elements: { a: { type: "Stack", props: {}, children: ["b"] }, b: { type: "Gauge", props: { value: 3 } } } };
  const fixed = { version: 2, title: "Custos", root: "a", elements: { a: { type: "Stack", props: {}, children: ["b"] }, b: { type: "Meter", props: { label: "Uso", value: 3, max: 10 } } } };
  const { render, requests, close } = renderer([decision(broken), JSON.stringify({ schema: fixed })]);
  t.after(close);
  const { action } = await render({ brief: "uso 3 de 10" });
  assert.equal(requests.length, 2);
  assert.match(requests[1]!.messages[0]!.content, /^VOID_UI_REPAIR/);
  assert.match(requests[1]!.messages.at(-1)!.content, /UNKNOWN_TYPE/);
  assert.equal(action?.type, "update_panel");
  assert.deepEqual(action?.schema, fixed);
});

test("when the repair does not fix it, the better version shows with placeholders; with nothing to show, a text card", async (t) => {
  const partial = { version: 2, title: "Custos", root: "a", elements: { a: { type: "Stack", props: {}, children: ["b", "c"] },
    b: { type: "Stat", props: { label: "Total", value: 3 } }, c: { type: "Gauge", props: {} } } };
  const first = renderer([decision(partial), "isto não é JSON"]);
  t.after(first.close);
  const shown = (await first.render({ brief: "total 3" })).action?.schema;
  assert.ok(shown && isDisplay(shown));
  assert.equal(placeholders(shown), 1);
  assert.equal(shown.elements.b!.type, "Stat");

  const second = renderer([decision({ version: 2, title: "Nada", root: "x", elements: {} }), decision({ nope: true })]);
  t.after(second.close);
  const card = (await second.render({ brief: "algo" })).action?.schema;
  assert.ok(card && isDisplay(card) && fellBack(card));
  assert.equal(card.title, "Nada");
});

test("a valid display costs one call, and a revision sees the display it changes", async (t) => {
  const first = displayExamples[0]!.display;
  const { render, requests, close } = renderer([decision(first, "custo"), decision({ ...first, title: "Custo do mês (revisado)" }, "custo")]);
  t.after(close);
  await render({ brief: displayExamples[0]!.request, key: "custo" });
  assert.equal(requests.length, 1);
  const revised = await render({ brief: "mude o título", key: "custo", revise: true });
  assert.equal(requests.length, 2);
  const payload = JSON.parse(requests[1]!.messages.at(-1)!.content) as { current?: Display };
  assert.deepEqual(payload.current, first);
  assert.equal(revised.action?.schema?.title, "Custo do mês (revisado)");
});

// ---------- the open level ----------

test("the compiler refuses a generated component's own colors, fonts, shadows, filters, gradients and animations", () => {
  const component = (body: string) => `export default function C() { ${body} }`;
  const refused: [string, RegExp][] = [
    ['return <div style={{ color: "#ff3300" }}>x</div>;', /hexadecimal/],
    ["return <div style={{ background: 'rgb(255, 0, 0)' }}>x</div>;", /rgb/],
    ['return <p style={{ fontFamily: "Comic Sans" }}>x</p>;', /font-family/],
    ['return <div style={{ boxShadow: "0 0 4px white" }}>x</div>;', /sombra/],
    ['return <div style={{ filter: "blur(2px)" }}>x</div>;', /filter/],
    ['return <div style={{ backgroundImage: "linear-gradient(white, black)" }}>x</div>;', /gradiente/],
    ['return <div style={{ animation: "spin 1s" }}>x</div>;', /animação/],
  ];
  for (const [body, reason] of refused) assert.throws(() => compileComponent("C", component(body)), reason, body);
  // Ordinary code that only looks alike passes: an array filter, an order number, a token.
  const fine = component('const items = [1, 2].filter((n) => n > 1); return <p style={{ color: "var(--v-fg-3)", gap: 8 }}>Pedido #12 {items.length}</p>;');
  assert.deepEqual(styleViolations(fine), []);
  assert.ok(compileComponent("C", fine).compiled);
});

// ---------- the eval's checks ----------

test("data fidelity: a number on screen that the request never gave is reported", () => {
  const display = displayExamples[0]!.display;
  assert.deepEqual(inventedNumbers(display, [displayExamples[0]!.request]), []);
  const padded: Display = { ...display, elements: { ...display.elements, gasto: { type: "Stat", props: { label: "Gasto", value: 99 } } } };
  assert.deepEqual(inventedNumbers(padded, [displayExamples[0]!.request]), [99]);
  assert.deepEqual(inventedNumbers(one("Stat", { label: "Receita", value: 42000 }), ["Receita 42 mil"]), []);
  assert.deepEqual(inventedNumbers(one("Stat", { label: "MRR", value: 18400 }), ["MRR R$ 18.400"]), []);
  assert.deepEqual(inventedNumbers(one("Meter", { label: "Uso", value: 0.75 }), ["75% da cota"]), []);
});

test("money reads the pt-BR way: the symbol first and two decimals", () => {
  assert.equal(formatMoney(12.4, "US$"), "US$\u00a012,40");
  assert.equal(formatMoney(19, "R$"), "R$\u00a019,00");
  assert.equal(formatMoney(18400, "R$"), "R$\u00a018.400,00");
  assert.equal(formatMoney(-5, "R$"), "-R$\u00a05,00");
  assert.deepEqual(["US$", "usd", "R$", "BRL", "€", "h", "%", undefined].map(currencyOf), ["US$", "US$", "R$", "R$", "€", undefined, undefined, undefined]);
  assert.deepEqual(moneyColumn("Preço (R$)"), { label: "Preço", symbol: "R$" });
  assert.deepEqual(moneyColumn("Custo (USD)"), { label: "Custo", symbol: "US$" });
  assert.equal(moneyColumn("Tempo (h)"), undefined);
  assert.equal(moneyColumn("Usuários"), undefined);
  assert.match(catalogPrompt(), /R\$ 19,00/);
});

test("a display shows one heading when its first piece already says it", () => {
  assert.ok(sameTitle("Planos", "Comparação de planos"));
  assert.ok(sameTitle("Deploy", "Deploy em andamento"));
  assert.ok(sameTitle("COMPARAÇÃO DE PLANOS", "comparacao planos"));
  assert.ok(!sameTitle("Nova despesa", "Registrar despesa"));
  assert.ok(!sameTitle("Custo do mês", "Por semana"));
  const titled = (title: string) => displayExamples.find(({ display }) => display.title === title)!.display;
  assert.equal(displayHeading(titled("Planos")), undefined, "the table caption says it");
  assert.equal(displayHeading(titled("Deploy")), undefined, "the frame title says it");
  assert.equal(displayHeading(titled("Backup")), undefined, "the alert title says it");
  assert.equal(displayHeading(titled("Custo do mês")), "Custo do mês");
  assert.equal(displayHeading(titled("Nova despesa")), "Nova despesa");
  const stacked: Display = { version: 2, title: "Vendas", root: "raiz", elements: {
    raiz: { type: "Stack", props: {}, children: ["grafico"] },
    grafico: { type: "Chart", props: { title: "Vendas por mês", summary: "s", points: [{ label: "jan", value: 1 }] } },
  } };
  assert.equal(displayHeading(stacked), undefined, "the first piece of a root Stack counts too");
});

test("the renderer prompt asks for reuse, illustrative labels and fresh derived values", () => {
  assert.match(rendererInstructions, /kind:'reuse',key:'custo-mes'/);
  assert.match(rendererInstructions, /\(ilustrativo\)/);
  assert.match(rendererInstructions, /recompute every total/);
});

test("eval checks: illustrative examples, derived values, dropped data and the kit's primitives", () => {
  const example: Display = { version: 2, title: "Finanças (ilustrativo)", root: "r", elements: {
    r: { type: "Stack", props: {}, children: ["a", "n"] },
    a: { type: "Stat", props: { label: "Receita", value: 9300 } },
    n: { type: "Text", props: { text: "Dados ilustrativos.", variant: "apoio" } },
  } };
  assert.ok(labelledIllustrative(example));
  assert.ok(!labelledIllustrative(one("Stat", { label: "Receita", value: 9300 })));
  assert.equal(rendererCases.find(({ id }) => id === "example")?.illustrative, true);
  const quota = rendererCases.find(({ id }) => id === "quota")!;
  const meter: Display = { version: 2, title: "Cota", root: "r", elements: {
    r: { type: "Stack", props: {}, children: ["m", "s"] },
    m: { type: "Meter", props: { label: "Usado", value: 7.5, max: 10 } },
    s: { type: "Stat", props: { label: "Restante", value: 2.5, unit: "GB" } },
  } };
  assert.deepEqual(inventedNumbers(meter, [quota.objective], quota.allow), [], "the remainder follows from the data");
  const last = episodeCases.find(({ id }) => id === "vendas")!.turns.at(-1)!;
  const revised: Display = { version: 2, title: "Vendas", root: "r", elements: {
    r: { type: "Stack", props: {}, children: ["t", "c"] },
    t: { type: "Stat", props: { label: "Total", value: 139 } },
    c: { type: "Chart", props: { title: "Vendas", summary: "Agosto saiu do gráfico.", points: [{ label: "julho", value: 40 }, { label: "setembro", value: 47 }, { label: "outubro", value: 52 }] } },
  } };
  assert.ok(!last.drops!.test(dataText(revised)), "a summary that mentions agosto is not agosto on screen");
  assert.ok(last.drops!.test(dataText({ ...revised, elements: { ...revised.elements, t: { type: "Stat", props: { label: "Total", value: 183 } } } })), "a stale total stays");
  assert.deepEqual(inventedNumbers(revised, episodeCases[0]!.turns.map(({ objective }) => objective), last.allow), []);
  const needs = (id: string) => authorCases.find((item) => item.id === id)!.needs;
  const kit = '<Stack><Field label="Valor" value={v} onChange={set}/><Button onClick={add}>Adicionar</Button><Table caption="x"/></Stack>';
  for (const pattern of [needs("counter")[1]!, needs("todo")[1]!, needs("todo")[2]!, needs("filter")[0]!]) assert.match(kit, pattern);
  assert.match('<Chart title="Vendas"/>', needs("chart")[0]!);
});

import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AgentRenderer } from "../src/agents/AgentRenderer.js";
import { DevAgent } from "../src/agents/DevAgent.js";
import { MainAgent, type MainAgentOptions, type MainMessage } from "../src/agents/MainAgent.js";
import { SqlConversationStore } from "../src/conversation/ConversationStore.js";
import { SqlCheckpointStore } from "../src/governance/CheckpointStore.js";
import { ExecutionGovernance } from "../src/governance/ExecutionGovernance.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import { AgentRegistry } from "../src/runtime/AgentRegistry.js";
import { AgentRuntime } from "../src/runtime/AgentRuntime.js";
import type { ModelRequest, ModelToolCall } from "../src/types/model.js";
import { ComponentRegistry } from "../src/web/ComponentRegistry.js";
import { interfaceCommand, interfaceIntent } from "../src/web/ui-intents.js";
import { UiRuntimeService, voiceSleepFarewell } from "../src/web/ui-runtime.js";
import { applyUiAction, initialLayout, isUiAction } from "../src/web/ui-contracts.js";
import { claimsListeningStop, honesty } from "../src/conversation/honesty.js";

const providerId = "test-local";
const call = (name: string, args: unknown, id = "call_1"): ModelToolCall => ({ id, name, arguments: JSON.stringify(args) });

// The real registry wiring of the web runtime (renderer, UI service, operations), with a scripted model.
type Scripted = { content?: string; toolCalls?: ModelToolCall[] };
function fixture(t: TestContext, handle: (request: ModelRequest) => Scripted | Promise<Scripted>,
  overrides: Partial<MainAgentOptions> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "void-ui-"));
  const filename = join(directory, "chat.sqlite");
  const requests: ModelRequest[] = [];
  const checkpoints = new SqlCheckpointStore(filename);
  const conversations = new SqlConversationStore(filename);
  const components = new ComponentRegistry(filename);
  t.after(async () => { await checkpoints.close(); await conversations.close(); await components.close(); rmSync(filename, { force: true }); rmdirSync(directory); });
  const router = new ModelRouter([{ id: providerId, async generate(request) {
    requests.push(request);
    const { content = "", toolCalls } = await handle(request);
    return { model: request.model, content, ...(toolCalls ? { toolCalls } : {}), usage: { inputTokens: 2, outputTokens: 1 } };
  } }]);
  const defaults = { providerId, model: "main" };
  const registry = new AgentRegistry();
  const dev = new DevAgent(router, defaults);
  registry.register(dev);
  dev.registerUiAuthor(registry);
  const renderer = new AgentRenderer(router, components, new UiRuntimeService(), defaults);
  registry.register(renderer);
  renderer.register(registry);
  const runtime = new AgentRuntime(registry);
  const governance = new ExecutionGovernance(runtime, checkpoints, { trustedLocalProviders: [providerId] });
  const main = new MainAgent(router, registry, governance, conversations, { ...defaults, conversationMode: "tools",
    specialist: (task, context, max) => runtime.execute(task, context, max),
    tool: (value, resources, context, maxTasks) => runtime.invokeTool("main-agent", value, resources, context, { maxTasks }),
    ...overrides });
  const permissions = registry.capabilities();
  const ask = async (message: string, allowed: ReadonlySet<string> = permissions, source?: "voice") => {
    const messages: MainMessage[] = [];
    await main.run({ sessionId: "s", message, ...(source ? { source } : {}), context: { executionId: "s", signal: new AbortController().signal,
      permissions: allowed, budgetLimit: 0, metadata: {} } }, (m) => { messages.push(m); });
    return messages;
  };
  return { ask, requests, conversations };
}

const hasResult = (request: ModelRequest) => request.messages.some(({ role }) => role === "tool");
const last = (request: ModelRequest) => request.messages.at(-1)?.content ?? "";

test("the interface tools carry real schemas, so the model knows which arguments to send", async (t) => {
  const { ask, requests } = fixture(t, () => ({ content: "Oi." }));
  await ask("oi");
  const specs = new Map((requests[0]?.tools ?? []).map((tool) => [tool.name, tool]));
  const mode = specs.get("ui_switchMode");
  assert.ok(mode, "ui_switchMode must be offered");
  assert.deepEqual({ ...mode.parameters, properties: undefined }, { type: "object", additionalProperties: false,
    required: ["mode"], properties: undefined });
  assert.deepEqual((mode.parameters.properties as { mode: { enum: string[] } }).mode.enum, ["workspace", "focus"]);
  assert.match(mode.description, /workspace/i);
  assert.match(mode.description, /conversa, sessões, configurações e painel de uso/);
  const open = specs.get("ui_openWindow")?.parameters as { properties: { component: { enum: string[] } } };
  assert.deepEqual(open.properties.component.enum, ["settings", "usage", "sessions", "operations", "memory", "research"]);
  assert.match(requests[0]?.messages[0]?.content ?? "", /Você controla esta interface/);
});

test("asking to open the workspace calls the tool and reaches the interface as a switch_mode action", async (t) => {
  const { ask } = fixture(t, (request) => hasResult(request)
    ? { content: "Workspace aberto." } : { toolCalls: [call("ui_switchMode", { mode: "workspace" })] });
  const messages = await ask("abre o workspace");
  assert.deepEqual(messages.filter(({ type }) => type === "ui" || type === "final"), [
    { type: "ui", text: "Modo Workspace ativado.", action: { type: "switch_mode", mode: "workspace" } },
    { type: "final", text: "Workspace aberto." }]);
});

test("a call with the wrong arguments gets an error with the example, and the corrected retry opens the panel", async (t) => {
  let step = 0;
  const { ask, requests } = fixture(t, (request) => {
    if (!hasResult(request)) return { toolCalls: [call("ui_openWindow", {})] };
    if (step++ === 0) return { toolCalls: [call("ui_openWindow", { component: "usage" }, "call_2")] };
    return { content: "Painel de uso aberto." };
  });
  const messages = await ask("mostra o painel de uso");
  assert.match(last(requests[1]!), /^Erro: Argumentos inválidos\. Exemplo: \{"component":"settings"\}/);
  assert.deepEqual(messages.filter(({ type }) => type === "ui"), [
    { type: "ui", text: "Uso e limites na tela.", action: { type: "open_panel", panel: "usage" } }]);
});

test("the prompt has no interface paragraph when no interface tool is offered", async () => {
  const { chatSystemPrompt } = await import("../src/conversation/persona.js");
  assert.doesNotMatch(chatSystemPrompt(undefined, { voice: false, tools: ["ask_dev"] }), /controla esta interface/);
  assert.match(chatSystemPrompt(undefined, { voice: false, tools: ["ask_dev", "ui_switchMode"] }), /nunca afirme sucesso depois de um erro/);
});

// Opening the main interface must not depend on a free model emitting a well-formed tool call. In the real database
// the last session asked for the workspace three times and got no interface action; in a live run the model opened
// the sessions panel instead. A message that is nothing but an interface command is run by the host, with no model call.
test("a short imperative interface command is recognized by the host, and anything else is left to the model", () => {
  const cases: [string, string, object][] = [
    ["abre o workspace", "ui.switchMode", { mode: "workspace" }],
    ["Abra o Workspace.", "ui.switchMode", { mode: "workspace" }],
    ["VOID, abre o workspace por favor", "ui.switchMode", { mode: "workspace" }],
    ["vai pro workspace", "ui.switchMode", { mode: "workspace" }],
    ["modo workspace", "ui.switchMode", { mode: "workspace" }],
    ["workspace", "ui.switchMode", { mode: "workspace" }],
    ["volta pro focus", "ui.switchMode", { mode: "focus" }],
    ["volta pro anel", "ui.switchMode", { mode: "focus" }],
    ["modo focus", "ui.switchMode", { mode: "focus" }],
    ["abre as configurações", "ui.openWindow", { component: "settings" }],
    ["abre o painel de uso", "ui.openWindow", { component: "usage" }],
    ["mostrar uso", "ui.openWindow", { component: "usage" }],
    ["abra sessões", "ui.openWindow", { component: "sessions" }],
    ["mostre operações", "ui.openWindow", { component: "operations" }],
    ["abre a memória", "ui.openWindow", { component: "memory" }],
    ["abre as pesquisas", "ui.openWindow", { component: "research" }],
    ["abre o painel de pesquisas", "ui.openWindow", { component: "research" }],
    ["mostra as pesquisas guardadas", "ui.openWindow", { component: "research" }],
    ["fecha as pesquisas", "ui.closeWindow", { component: "research" }],
    ["fecha as configurações", "ui.closeWindow", { component: "settings" }],
    ["fecha o painel", "ui.closeWindow", { component: "current" }],
    ["fechar janela", "ui.closeWindow", { component: "current" }],
    ["restaura o layout", "ui.resetLayout", {}],
  ];
  for (const [message, name, args] of cases) assert.deepEqual(interfaceCommand(message), { name, arguments: args }, message);
  for (const message of ["o que é um workspace?", "pode abrir o workspace?", "como abre o workspace?", "não abre o workspace",
    "abre o workspace e me diz as horas", "se eu abrir o workspace o que acontece", "o workspace tá lento", "explica o modo workspace",
    "onde posso personalizar você?", "quero trabalhar com minhas conversas e sessões", "abre o arquivo de configurações do nginx",
    "foco", "anel", "uso", "abre", "fecha", "minha memória anda ruim", "abre o workspace?", "abre o painel da tela do painel de uso e limites",
    "por favor abre pra mim agora o painel de uso e limites", "abre o workspace " + "por favor ".repeat(10)]) {
    assert.equal(interfaceCommand(message), undefined, message);
  }
});

const opened = [
  { type: "ui", text: "Modo Workspace ativado.", action: { type: "switch_mode", mode: "workspace" } },
  { type: "final", text: "Modo Workspace ativado." }];

for (const mode of ["tools", "decision"] as const) {
  test(`[${mode}] "abre o workspace" reaches the interface with no model call, and is recorded as an interface turn`, async (t) => {
    const { ask, requests, conversations } = fixture(t, () => { throw new Error("the model must not be asked"); },
      { conversationMode: mode, shortcut: interfaceCommand });
    assert.deepEqual(await ask("abre o workspace"), opened);
    assert.deepEqual(await ask("abre a memória"), [
      { type: "ui", text: "Memória na tela.", action: { type: "open_panel", panel: "memory" } },
      { type: "final", text: "Memória na tela." }]);
    assert.deepEqual(await ask("fecha o painel"), [
      { type: "ui", text: "Painel dispensado.", action: { type: "close_current" } },
      { type: "final", text: "Painel dispensado." }]);
    assert.equal(requests.length, 0, "the model was never asked");
    // Recorded like every interface turn: in the store with the interface mark, out of the history the model reads.
    assert.deepEqual((await conversations.turns("s")).map(({ request, response, ui }) => [request, response, ui]), [
      ["abre o workspace", "Modo Workspace ativado.", 1], ["abre a memória", "Memória na tela.", 1], ["fecha o painel", "Painel dispensado.", 1]]);
    assert.deepEqual(await conversations.history("s", 10), []);
  });
}

test("a sentence that is more than the command, or a channel without the operation, goes to the model", async (t) => {
  const { ask, requests } = fixture(t, () => ({ content: "O workspace é a tela completa." }), { shortcut: interfaceCommand });
  assert.deepEqual(await ask("o que é o workspace?"), [{ type: "final", text: "O workspace é a tela completa." }]);
  // Without the permission the registry does not offer the operation, so the host has nothing to run on its own.
  assert.deepEqual(await ask("abre o workspace", new Set()), [{ type: "final", text: "O workspace é a tela completa." }]);
  assert.equal(requests.length, 2);
});

test("a recognized call the registry would not accept is not run: the message goes to the model, with no error", async (t) => {
  const { ask, requests } = fixture(t, () => ({ content: "Não sei abrir isso." }),
    { shortcut: () => ({ name: "ui.switchMode", arguments: { mode: "painel-secreto" } }) });
  assert.deepEqual(await ask("abre o painel secreto"), [{ type: "final", text: "Não sei abrir isso." }]);
  assert.equal(requests.length, 1);
});

test("asking what VOID knows about the user is a question for the model, not a command to open the memory panel", () => {
  for (const message of ["o que você sabe sobre mim?", "o que você sabe de mim", "o que você lembra de mim"]) {
    assert.equal(interfaceCommand(message), undefined, message);
  }
});

// Natural requests that reached the model and came back as text, or as "não consigo controlar a interface".
test("the host shortcut also takes a typo, a split word from speech, a filler and \"me mostra\"", () => {
  const cases: [string, string, object][] = [
    ["abre ai o worksapce pfv", "ui.switchMode", { mode: "workspace" }],
    ["abre aí o workspce", "ui.switchMode", { mode: "workspace" }],
    ["void abre o work space", "ui.switchMode", { mode: "workspace" }],
    ["muda pro workspace", "ui.switchMode", { mode: "workspace" }],
    ["quero ver o workspace", "ui.switchMode", { mode: "workspace" }],
    ["me leva pro workspace", "ui.switchMode", { mode: "workspace" }],
    ["me mostra as sessões", "ui.openWindow", { component: "sessions" }],
    ["abre aí as cofigurações", "ui.openWindow", { component: "settings" }],
    ["volta pro modo foco", "ui.switchMode", { mode: "focus" }],
    ["fecha isso", "ui.closeWindow", { component: "current" }],
  ];
  for (const [message, name, args] of cases) assert.deepEqual(interfaceCommand(message), { name, arguments: args }, message);
  // A typo correction must not turn a question or another word into a command.
  for (const message of ["workspace?", "abre o worksapce?", "workshop", "abre o workshop", "me fala do workspace"]) {
    assert.equal(interfaceCommand(message), undefined, message);
  }
});

test("an interface request is recognized inside a longer or polite message, and a question about the interface is not one", () => {
  for (const message of ["abre o workspace", "abre o workspace e me diz que horas são", "pode abrir o workspace?",
    "você consegue me mostrar as sessões?", "abre o workspace, por favor, e depois fecha as configurações",
    "volta pro foco e depois me conta uma piada", "abre ai o worksapce pfv"]) {
    assert.equal(interfaceIntent(message), true, message);
  }
  for (const message of ["o que é o workspace?", "o que é o workspace e pra que serve?", "como abre o workspace?",
    "não abre o workspace", "se eu abrir o workspace o que acontece", "o workspace tá lento", "explica o modo workspace",
    "abre aquele negócio lá", "abre o painel secreto", "abre o arquivo de configurações do nginx", "bom dia",
    "quero trabalhar com minhas conversas e sessões", "eu gosto do modo foco e do workspace"]) {
    assert.equal(interfaceIntent(message), false, message);
  }
});

const required = (request: ModelRequest) => request.toolChoice === "required";
const clock = () => new Date(2026, 10, 20, 14, 5).getTime();

for (const source of [undefined, "voice"] as const) {
  test(`[${source ?? "texto"}] without the shortcut, a refusal to an interface request gets one retry that must call an interface tool`, async (t) => {
    const { ask, requests } = fixture(t, (request) => {
      if (hasResult(request)) return { content: "Pronto, workspace aberto." };
      if (required(request)) return { toolCalls: [call("ui_switchMode", { mode: "workspace" })] };
      return { content: "Desculpe, não consigo controlar a interface." };
    }, { interfaceIntent });
    const messages = await ask(source ? "void abre o work space" : "abre ai o worksapce pfv", undefined, source);
    assert.deepEqual(messages.filter(({ type }) => type === "ui" || type === "final"), [
      { type: "ui", text: "Modo Workspace ativado.", action: { type: "switch_mode", mode: "workspace" } },
      { type: "final", text: "Pronto, workspace aberto." }]);
    assert.deepEqual(requests.map(({ toolChoice }) => toolChoice), ["auto", "required", "auto"]);
    const offered = requests[1]?.tools?.map(({ name }) => name) ?? [];
    assert.ok(offered.length > 0 && offered.every((name) => name.startsWith("ui_") && name !== "ui_render"),
      "the retry offers only the interface operations: " + offered.join(","));
  });
}

test("a mixed request: the retry opens the workspace and the final answer tells the time from the host clock", async (t) => {
  const { ask, requests } = fixture(t, (request) => {
    if (hasResult(request)) return { content: "Workspace aberto. São 14:05." };
    if (required(request)) return { toolCalls: [call("ui_switchMode", { mode: "workspace" })] };
    return { content: "São 14:05." };
  }, { interfaceIntent, now: clock });
  const messages = await ask("abre o workspace e me diz que horas são");
  assert.deepEqual(messages.flatMap((message) => message.type === "ui" ? [message.action] : []), [{ type: "switch_mode", mode: "workspace" }]);
  assert.match(requests[0]?.messages.at(-2)?.content ?? "", /Agora: sexta-feira, 20\/11\/2026,? 14:05/);
});

test("when the retry also answers in text, there is no third call and a claimed success is corrected", async (t) => {
  const { ask, requests } = fixture(t, () => ({ content: "Abri o workspace pra você." }), { interfaceIntent });
  const messages = await ask("abre o workspace");
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.toolChoice, "required");
  assert.deepEqual(messages.filter(({ type }) => type === "ui"), []);
  assert.equal(messages.find(({ type }) => type === "final")?.text, "Não consegui fazer isso na interface.");
});

test("a model route that refuses a required tool call keeps the first answer, honestly, and the turn does not fail", async (t) => {
  const { ask, requests } = fixture(t, (request) => {
    if (required(request)) throw new Error("tool_choice required is not supported");
    return { content: "O workspace está aberto." };
  }, { interfaceIntent });
  const messages = await ask("abre o workspace");
  assert.equal(requests.length, 2);
  assert.equal(messages.find(({ type }) => type === "error"), undefined);
  assert.equal(messages.find(({ type }) => type === "final")?.text, "Não consegui fazer isso na interface.");
});

test("no retry when the model acted, when the message is not an interface request, or when the host has no intent check", async (t) => {
  const acted = fixture(t, (request) => hasResult(request) ? { content: "Pronto." } : { toolCalls: [call("ui_switchMode", { mode: "workspace" })] },
    { interfaceIntent });
  await acted.ask("abre o workspace");
  assert.ok(!acted.requests.some(required), "acted on the first call");
  const chat = fixture(t, () => ({ content: "O workspace é a tela completa." }), { interfaceIntent });
  await chat.ask("o que é o workspace?");
  assert.equal(chat.requests.length, 1);
  const plain = fixture(t, () => ({ content: "Não consigo." }));
  await plain.ask("abre o workspace");
  assert.equal(plain.requests.length, 1);
});

// ---------- Mixed turns (CHANGELOG 0.1, item 10): an action plus content is a conversation turn ----------

test("a mixed turn (interface action plus content) is a conversation turn: shown and spoken, not hidden as interface", async (t) => {
  const { ask, conversations } = fixture(t, (request) => hasResult(request)
    ? { content: "Abri o workspace. Agora são 14h32." } : { toolCalls: [call("ui_switchMode", { mode: "workspace" })] });
  const messages = await ask("abre o workspace e me diz que horas são");
  assert.deepEqual(messages.find(({ type }) => type === "ui"),
    { type: "ui", text: "Modo Workspace ativado.", action: { type: "switch_mode", mode: "workspace" } });
  const turn = (await conversations.turns("s")).at(-1);
  assert.equal(turn?.response, "Abri o workspace. Agora são 14h32.");
  assert.equal(turn?.ui, 0, "content beyond the confirmation keeps the turn in the chat and in the voice");
  for (const reply of ["Abri o workspace e agora são 14h32.", "Pronto! São 14h32.", "Workspace aberto. Quer que eu abra as sessões também?"]) {
    const mixed = fixture(t, (request) => hasResult(request)
      ? { content: reply } : { toolCalls: [call("ui_switchMode", { mode: "workspace" })] });
    await mixed.ask("abre o workspace e me diz que horas são");
    assert.equal((await mixed.conversations.turns("s")).at(-1)?.ui, 0, reply);
  }
});

test("a turn whose reply only confirms the action stays an interface turn", async (t) => {
  for (const reply of ["Pronto.", "Abri o workspace.", "Pronto, abri o workspace pra você!", "Modo Workspace ativado.", "Claro! Workspace aberto."]) {
    const { ask, conversations } = fixture(t, (request) => hasResult(request)
      ? { content: reply } : { toolCalls: [call("ui_switchMode", { mode: "workspace" })] });
    await ask("abre o workspace");
    assert.equal((await conversations.turns("s")).at(-1)?.ui, 1, JSON.stringify(reply));
  }
});

// ---------- ui.voiceSleep: ending continuous listening, decided by the model, never by fixed words ----------

test("ui_voiceSleep is offered with an empty schema, a Portuguese summary and the persona line about when to use it", async (t) => {
  const { ask, requests } = fixture(t, () => ({ content: "Oi." }));
  await ask("oi");
  const sleep = (requests[0]?.tools ?? []).find(({ name }) => name === "ui_voiceSleep");
  assert.ok(sleep, "ui_voiceSleep must be offered");
  assert.deepEqual(sleep.parameters, { type: "object", additionalProperties: false, properties: {} });
  assert.match(sleep.description, /^Encerra a escuta contínua: o VOID volta a esperar a palavra de ativação\./);
  const prompt = requests[0]?.messages[0]?.content ?? "";
  assert.match(prompt, /ui_voiceSleep/);
  assert.match(prompt, /despedida curta/);
  assert.match(prompt, /Não chame quando/);
});

test("the model ends listening with ui_voiceSleep on voice and text turns: a voice_sleep action and a short farewell", async (t) => {
  for (const source of ["voice", undefined] as const) {
    const { ask, conversations } = fixture(t, (request) => hasResult(request)
      ? { content: "Boa noite! Até amanhã." } : { toolCalls: [call("ui_voiceSleep", {})] });
    const messages = await ask("valeu void, boa noite", undefined, source);
    assert.deepEqual(messages.filter(({ type }) => type === "ui" || type === "final"), [
      { type: "ui", text: "Escuta contínua encerrada: o VOID volta a esperar a palavra de ativação.", action: { type: "voice_sleep" } },
      { type: "final", text: "Boa noite! Até amanhã." }], String(source));
    // Not an interface turn: the farewell stays in the chat and is spoken (interface turns are neither).
    const turn = (await conversations.turns("s")).at(-1);
    assert.equal(turn?.response, "Boa noite! Até amanhã.");
    assert.equal(turn?.ui, 0, "the farewell is a conversation turn");
  }
});

test("the honesty lock: saying listening ended without the call is corrected; with the call it stands", async (t) => {
  for (const claim of ["Boa noite! Encerrei a escuta.", "Pronto, desliguei o microfone.", "Vou parar de te ouvir agora.",
    "Até mais. Volto a esperar a palavra VOID.", "Tchau! Vou descansar."]) {
    const { ask } = fixture(t, () => ({ content: claim }));
    const final = (await ask("valeu, tchau", undefined, "voice")).find(({ type }) => type === "final");
    assert.match(final?.text ?? "", new RegExp("^" + honesty.listening.replace(/[.]/g, "\.")), claim);
  }
  const { ask } = fixture(t, (request) => hasResult(request)
    ? { content: "Boa noite! Encerrei a escuta." } : { toolCalls: [call("ui_voiceSleep", {})] });
  const final = (await ask("pode descansar", undefined, "voice")).find(({ type }) => type === "final");
  assert.equal(final?.text, "Boa noite! Encerrei a escuta.", "true after the real call");
  for (const reply of ["Boa noite!", "Descanse bem.", "Encerrei a execução do teste.", "Vou desligar a luz da sala? Não consigo.",
    "Não encerrei a escuta.", "Fico esperando sua resposta."]) {
    assert.equal(claimsListeningStop(reply), false, reply);
  }
});

test("no fixed words end listening: farewells are never a host shortcut, they go to the model", () => {
  for (const text of ["valeu void, boa noite", "pode descansar", "tchau por hoje", "boa noite", "void, dorme", "encerra a escuta"]) {
    assert.equal(interfaceCommand(text), undefined, text);
  }
  assert.equal(isUiAction({ type: "voice_sleep" }), true);
  assert.equal(isUiAction({ type: "voice_sleep", extra: 1 }), false);
  assert.deepEqual(applyUiAction(initialLayout, { type: "voice_sleep" }), initialLayout, "the layout does not change");
});

// Measured with the current free model (eval sleep_rest): it called ui_voiceSleep and then wrote nothing. The turn showed
// "Fala ignorada" and no farewell was heard. A voice turn answered with the silence marker after the call lost the
// action too. When listening ended, the host says goodbye itself.
test("ui_voiceSleep followed by an empty reply or the silence marker still says goodbye and ends listening", async (t) => {
  for (const [content, source] of [["", undefined], ["   ", "voice"], ["<ignore/>", "voice"]] as const) {
    const { ask, conversations } = fixture(t, (request) => hasResult(request)
      ? { content } : { toolCalls: [call("ui_voiceSleep", {})] });
    const messages = await ask("por hoje é só, pode descansar", undefined, source);
    const label = JSON.stringify(content) + " " + String(source);
    assert.deepEqual(messages.filter(({ type }) => type === "ui").map((m) => m.type === "ui" && m.action), [{ type: "voice_sleep" }], label);
    const final = messages.find(({ type }) => type === "final");
    assert.equal(final?.text, voiceSleepFarewell, label);
    assert.equal((await conversations.turns("s")).at(-1)?.response, voiceSleepFarewell, label);
  }
  // A reply the model did write is kept.
  const { ask } = fixture(t, (request) => hasResult(request) ? { content: "Boa noite!" } : { toolCalls: [call("ui_voiceSleep", {})] });
  assert.equal((await ask("pode descansar")).find(({ type }) => type === "final")?.text, "Boa noite!");
  // Only ending the listening gets the host's words: an empty reply after any other tool is still an error.
  const other = fixture(t, (request) => hasResult(request) ? { content: "" } : { toolCalls: [call("ui_switchMode", { mode: "workspace" })] });
  const failed = (await other.ask("quero ver tudo")).find(({ type }) => type === "error");
  assert.equal(failed?.type === "error" && failed.failure.code, "empty_reply");
});

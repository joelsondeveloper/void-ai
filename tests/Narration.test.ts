/**
 * The spoken answer to an action (src/desktop/narration.ts): the action runs first; then the conversation's model says
 * the structured result in the VOID's voice, or the fixed sentence is said when the model fails, takes longer than
 * 2.5 s or the paid quota is out. Fake models only: nothing here calls a real model, the Link or Spotify.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { SimulatedExecutor } from "../desktop/executor.js";
import { MainAgent, type MainMessage } from "../src/agents/MainAgent.js";
import { SqlConversationStore } from "../src/conversation/ConversationStore.js";
import { capabilities } from "../src/desktop/catalog.js";
import { clipboardShown, DesktopService } from "../src/desktop/DesktopService.js";
import { clipboardOmitted, withoutClipboard } from "../src/conversation/privateText.js";
import { DesktopStore } from "../src/desktop/DesktopStore.js";
import { acceptNarration, factJson, narrate, narrationLimits, plainReason, safeText, type Spoken } from "../src/desktop/narration.js";
import type { SpotifyApi } from "../src/desktop/spotifyApi.js";
import { runSpotify } from "../src/desktop/spotifyControl.js";
import { SqlCheckpointStore } from "../src/governance/CheckpointStore.js";
import { ExecutionGovernance } from "../src/governance/ExecutionGovernance.js";
import { withGenerationTrace, type GenerationTrace } from "../src/models/generationTrace.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import { paidModelConfig } from "../src/models/paidModels.js";
import { PaidRoutingProvider } from "../src/models/providers/PaidRoutingProvider.js";
import { AgentRegistry } from "../src/runtime/AgentRegistry.js";
import { AgentRuntime } from "../src/runtime/AgentRuntime.js";
import type { AgentContext } from "../src/types/context.js";
import { describeFailure } from "../src/types/failure.js";
import type { ModelProvider, ModelRequest } from "../src/types/model.js";
import { SqliteDatabase } from "../src/storage/sqlite.js";

/** What must never reach a model, as the simulated Link and Spotify return it. */
const secret = "senha-do-banco-8812";
const forbidden = [secret, "C:\\Users", "joel", "AppData", "sk-or-v1", "spotify:playlist", "open.spotify.com", "PC do Joelson",
  "aparelho-pc", "aparelho-celular", "Bohemian", "Queen", "?token=", "segredo"];
const noForbidden = (text: string, where: string) => {
  for (const item of forbidden) assert.equal(text.toLowerCase().includes(item.toLowerCase()), false, `${where} carries "${item}": ${text}`);
};

// --- The narration itself ------------------------------------------------------------------------------------------

const done: Spoken = { text: "Feito: abrir bloco de notas.", fact: { action: "abrir bloco de notas", target: "PC", status: "feito" } };

test("the model's sentence is said; the model gets only the system prompt and the JSON fact", async () => {
  const seen: { system: string; fact: string }[] = [];
  const outcome = await narrate(done, async ({ system, fact }) => { seen.push({ system, fact }); return "[tom:neutro] Bloco de notas aberto. A ordem venceu, por enquanto."; }, "VOZ DO VOID");
  assert.deepEqual(outcome, { text: "Bloco de notas aberto. A ordem venceu, por enquanto.", source: "model" });
  assert.equal(seen.length, 1);
  assert.deepEqual(JSON.parse(seen[0]!.fact), { action: "abrir bloco de notas", target: "PC", status: "feito" });
  assert.match(seen[0]!.system, /^VOID_NARRATION/);
  assert.match(seen[0]!.system, /VOZ DO VOID/);
});

test("fallback: a model slower than the limit, a failing model and no model at all leave the fixed sentence", async () => {
  const started = Date.now();
  const late = await narrate(done, ({ signal }) => new Promise((_, reject) => { signal.addEventListener("abort", () => reject(new Error("aborted"))); }), undefined, 60);
  assert.deepEqual(late, { text: done.text, source: "timeout" });
  assert.ok(Date.now() - started < 1_000, "the limit holds");
  // A model that ignores the abort is not waited for either.
  assert.deepEqual(await narrate(done, () => new Promise(() => {}), undefined, 40), { text: done.text, source: "timeout" });
  assert.deepEqual(await narrate(done, async () => { throw new Error("quota"); }), { text: done.text, source: "failed" });
  assert.deepEqual(await narrate(done, undefined), { text: done.text, source: "fixed" });
  assert.deepEqual(await narrate({ text: "Lista de apps." }, async () => "nunca chamado"), { text: "Lista de apps.", source: "fixed" });
  assert.equal(narrationLimits.timeoutMs, 2_500);
});

test("a sentence that cannot be said leaves the fixed one: empty, too long, a path, a link, a question after a success", async () => {
  for (const bad of ["", "   ", "x".repeat(400), "Abri C:\\Users\\joel\\nota.txt.", "Abri https://evil.example/x.", "Pronto. Quer mais alguma coisa?",
    "Um. Dois. Três. Quatro."]) {
    assert.equal(acceptNarration(bad, done), undefined, bad);
    assert.equal((await narrate(done, async () => bad)).text, done.text, bad);
  }
  const failed: Spoken = { text: "Falhou.", fact: { action: "abrir x", status: "offline", target: "celular" } };
  assert.equal(acceptNarration("O celular não respondeu. Quer que eu tente no PC?", failed), "O celular não respondeu. Quer que eu tente no PC?");
});

test("a confirmation the model words must name the action, its object and the device; \"sim\" stays the user's", () => {
  const ask: Spoken = { text: "Confirma fechar chrome no PC do Joelson? Diga \"sim\" em até 60 s.",
    fact: { action: "fechar chrome", target: "PC", status: "aguardando confirmação" },
    ask: { verbs: /\b(?:fech|encerr)/, object: "chrome", target: "PC", answer: "Diga \"sim\" em até 60 s." } };
  assert.equal(acceptNarration("Fecho o Chrome no PC?", ask), "Fecho o Chrome no PC? Diga \"sim\" em até 60 s.");
  assert.equal(acceptNarration("Fecho o Chrome no computador? Diga sim.", ask), "Fecho o Chrome no computador? Diga sim.");
  for (const bad of ["Fecho o Chrome?", "Fecho isso no PC?", "Abro o Chrome no PC?", "Fechei o Chrome no PC.", "Desligo o PC?"]) {
    assert.equal(acceptNarration(bad, ask), undefined, bad);
  }
});

test("a fact is cleaned before it leaves: no path, link, Spotify URI, e-mail or token", () => {
  assert.equal(safeText(`Cadastrei C:\\Users\\joel\\Projetos como "projetos" e abri https://x.com/?token=abc e spotify:playlist:37i9dQZF1DXcBWIGoYBM5M`),
    "Cadastrei como \"projetos\" e abri e");
  assert.equal(plainReason("não achei /home/joel/segredo/arquivo.txt nem sk-or-v1-0123456789abcdef0123456789abcdef."), "não achei nem");
  assert.equal(plainReason(undefined), "erro desconhecido");
  noForbidden(factJson({ action: "abrir C:\\Users\\joel\\AppData", status: "falhou", reason: "token sk-or-v1-0123456789abcdef0123456789abcdef em open.spotify.com/playlist/x" }), "fact");
});

// --- From the actions: what the model may get, and nothing else ----------------------------------------------------

/** A paired PC with a simulated Link whose results carry everything the model must never see. */
async function desktop(t: TestContext, wake: () => Promise<boolean> = async () => true) {
  const db = new SqliteDatabase(join(mkdtempSync(join(tmpdir(), "void-narration-")), "d.sqlite"));
  t.after(() => db.close());
  const store = new DesktopStore(db);
  const service = new DesktopService(store, { configured: true, token: () => { throw new Error("not used"); }, wake },
    { waitMs: 300, pollMs: 5, settleMs: 1, sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, Math.min(ms, 5)); }) });
  const { code } = await store.createPairingCode();
  const paired = await store.pair({ code, name: "PC do Joelson", platform: "windows", capabilities: [...capabilities] });
  assert.ok("device" in paired);
  const executor = new SimulatedExecutor();
  const details: Record<string, { ok: boolean; detail: string }> = {
    "app.open": { ok: true, detail: "Abri Bloco de Notas (C:\\Users\\joel\\AppData\\Local\\notepad.exe, sk-or-v1-0123456789abcdef0123456789abcdef)." },
    "clipboard.read": { ok: true, detail: `Na área de transferência: «${secret}»` },
    "folder.add": { ok: true, detail: "Cadastrei C:\\Users\\joel\\segredo como \"projetos\"." },
    "spotify.play": { ok: true, detail: "Abri a playlist foco (spotify:playlist:37i9dQZF1DXcBWIGoYBM5M), é só dar play." },
    "web.open": { ok: false, detail: "o navegador recusou https://banco.example/?token=abc123" },
  };
  let running = true;
  const worker = (async () => {
    while (running) {
      const next = await store.claimNext(paired.device.id);
      if (next) {
        await executor.run(next.name, next.params);
        const result = details[next.name] ?? { ok: true, detail: `(simulado) ${next.name}.` };
        await store.finish(paired.device.id, next.id, result.ok, result.detail, next.name === "clipboard.read");
      }
      await new Promise((resolve) => { setTimeout(resolve, 2); });
    }
  })();
  t.after(async () => { running = false; await worker; });
  return { store, service, executor };
}

test("each spoken command reports a fact with the kind of device and plain words, and data answers report none", async (t) => {
  const { service, store, executor } = await desktop(t);
  const spoken = (message: string) => service.spokenCommand({ sessionId: "s", message });
  const opened = await spoken("abre o bloco de notas");
  assert.equal(opened?.fact?.status, "feito");
  assert.equal(opened?.fact?.target, "PC");
  assert.equal(opened?.fact?.action, "abrir bloco de notas");
  noForbidden(factJson(opened!.fact!), "app.open");
  // The clipboard goes only to the screen: the sentence is fixed, and no fact exists to send.
  const clipboard = await spoken("lê a área de transferência");
  assert.match(clipboard?.shown ?? "", new RegExp(secret));
  assert.equal(clipboard?.text, clipboardShown);
  assert.equal(clipboard?.fact, undefined);
  // A failure is said with its reason in plain words, without the link.
  const failed = await spoken("abre banco.example");
  assert.equal(failed?.fact?.status, "falhou");
  noForbidden(factJson(failed!.fact!), "web.open");
  // A confirmation: a fact waiting for "sim" and the question's rules; the answer runs it once, with a fact again.
  const asked = await spoken("cadastra a pasta C:\\Users\\joel\\segredo como projetos");
  assert.equal(asked?.fact?.status, "aguardando confirmação");
  assert.equal(asked?.ask?.object, "projetos");
  noForbidden(factJson(asked!.fact!), "folder.add question");
  const yes = await spoken("sim");
  assert.equal(yes?.fact?.status, "feito");
  noForbidden(factJson(yes!.fact!), "folder.add");
  // Saved Spotify link: the URI never leaves; the user's "é só dar o play" stays.
  await store.setLink("foco", "spotify:playlist:37i9dQZF1DXcBWIGoYBM5M");
  const music = await spoken("toca foco");
  assert.equal(music?.fact?.status, "feito");
  noForbidden(factJson(music!.fact!), "spotify.play");
  // Paused: the status says so, nothing runs.
  assert.equal((await spoken("pausar Link"))?.fact?.action, "pausar o Void Link");
  const before = executor.ran.length;
  assert.equal((await spoken("abre o youtube"))?.fact?.status, "pausado");
  assert.equal(executor.ran.length, before);
  await spoken("retomar Link");
  // A routine: counts and the failed step in plain words.
  await store.saveRoutine({ name: "modo teste", steps: [{ action: "app.open", params: { name: "bloco de notas" } }, { action: "web.open", params: { url: "https://banco.example/" } }] });
  const routine = await spoken("roda a rotina modo teste");
  assert.equal(routine?.fact?.status, "falhou");
  assert.deepEqual(routine?.fact?.steps, { done: 1, total: 2 });
  noForbidden(factJson(routine!.fact!), "routine");
});

test("the conversation's Void Link tools return the structured fact, never the Link's detail", async (t) => {
  const { service } = await desktop(t);
  const tools = await service.tools({ sessionId: "s", message: "abre o bloco de notas" });
  const answer = String(await tools.find(({ spec }) => spec.name === "pc_app_open")!.run({ name: "bloco de notas" }, new AbortController().signal));
  assert.deepEqual(Object.keys(JSON.parse(answer)).sort(), ["action", "note", "status", "target"]);
  noForbidden(answer, "pc_app_open");
});

test("Spotify facts carry no title, artist, device name or search words", async () => {
  const devices = [{ id: "aparelho-pc", type: "Computer", active: true, volume: 40, supportsVolume: true },
    { id: "aparelho-celular", type: "Smartphone", active: false, volume: 70, supportsVolume: true }];
  const api = { connected: async () => true, search: async () => "spotify:track:Bohemian", devices: async () => devices, play: async () => {},
    transfer: async () => {}, pause: async () => {}, resume: async () => {}, next: async () => {}, previous: async () => {}, volume: async () => {} } as unknown as SpotifyApi;
  const run = { api, sleep: async () => {} };
  for (const command of [{ kind: "play", query: "Bohemian Rhapsody do Queen" }, { kind: "transfer", device: "celular" }, { kind: "pause", explicit: true },
    { kind: "volume", level: 30 }] as const) {
    const spoken = await runSpotify(run, command);
    assert.ok(spoken.fact, command.kind);
    noForbidden(factJson(spoken.fact), "spotify " + command.kind);
  }
  assert.deepEqual((await runSpotify(run, { kind: "play", query: "Queen" })).fact, { action: "tocar no Spotify o que o usuário pediu", status: "feito", target: "PC" });
});

// --- Through the VOID: the action runs first, the model only speaks, and the quota is respected --------------------

const providerId = "fake";
function context(): AgentContext {
  return { executionId: "e", signal: new AbortController().signal, permissions: new Set(), budgetLimit: 0, metadata: {} };
}

async function voidWith(t: TestContext, provider: (requests: ModelRequest[]) => ModelProvider, timeoutMs?: number, tools = false, wake?: () => Promise<boolean>) {
  const { service, executor } = await desktop(t, wake);
  const directory = mkdtempSync(join(tmpdir(), "void-narration-chat-"));
  const checkpoints = new SqlCheckpointStore(join(directory, "c.sqlite"));
  const conversations = new SqlConversationStore(join(directory, "c.sqlite"));
  t.after(async () => { await checkpoints.close(); await conversations.close(); });
  const requests: ModelRequest[] = [];
  const router = new ModelRouter([provider(requests)]);
  const registry = new AgentRegistry();
  const governance = new ExecutionGovernance(new AgentRuntime(registry), checkpoints, { trustedLocalProviders: [providerId] });
  const main = new MainAgent(router, registry, governance, conversations, { providerId, model: "orquestrador", narrateActions: true,
    ...(tools ? { conversationMode: "tools" as const } : {}),
    ...(timeoutMs ? { narrationTimeoutMs: timeoutMs } : {}),
    desktop: { command: (turn) => service.spokenCommand(turn), tools: (turn) => service.offeredTools(turn) } });
  const ask = async (message: string) => {
    const messages: MainMessage[] = [];
    await main.run({ sessionId: "s", message, context: context() }, (m) => { messages.push(m); });
    shownToUser.push(...messages.filter(({ type }) => type === "shown").map(({ text }) => text));
    return messages.find(({ type }) => type === "final")?.text;
  };
  const shownToUser: string[] = [];
  return { ask, requests, executor, conversations, shownToUser };
}

type Reply = string | { toolCalls: { id: string; name: string; arguments: string }[] };
const answering = (reply: (request: ModelRequest) => Promise<Reply> | Reply) => (requests: ModelRequest[]): ModelProvider => ({ id: providerId,
  async generate(request) {
    requests.push(request);
    const answer = await reply(request);
    return typeof answer === "string" ? { model: request.model, content: answer, usage: { inputTokens: 1, outputTokens: 1 } }
      : { model: request.model, content: "", toolCalls: answer.toolCalls, usage: { inputTokens: 1, outputTokens: 1 } };
  } });

test("a shortcut runs the action before the model, and the model's sentence is said and kept in the history", async (t) => {
  let ranBeforeModel = false;
  const { ask, requests, executor, conversations } = await voidWith(t, answering(() => {
    ranBeforeModel = executor.ran.length === 1;
    return "Bloco de notas aberto. Mais uma página em branco contra a entropia.";
  }));
  assert.equal(await ask("abre o bloco de notas"), "Bloco de notas aberto. Mais uma página em branco contra a entropia.");
  assert.ok(ranBeforeModel, "the action ran before the model was asked");
  assert.equal(executor.ran.length, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.model, "orquestrador", "the orchestrator's model");
  assert.ok((requests[0]!.maxOutputTokens ?? 0) <= narrationLimits.maxOutputTokens);
  noForbidden(JSON.stringify(requests[0]!.messages), "the model's request");
  assert.deepEqual((await conversations.history("s", 1)).map(({ content }) => content), ["abre o bloco de notas", "Bloco de notas aberto. Mais uma página em branco contra a entropia."]);
});

test("a PC whose wake signal never leaves still answers; and after 4 s waiting for it, the fixed sentence is said at once", async (t) => {
  const { ask, requests, executor } = await voidWith(t, answering(() => "Uma frase caprichada."), undefined, false, () => new Promise(() => {}));
  assert.equal(await ask("abre o bloco de notas"), "Uma frase caprichada.", "a quick action is still narrated");
  assert.equal(executor.ran.length, 1);
  // The clock jumps while the PC runs the action.
  const now = Date.now;
  const run = executor.run.bind(executor);
  executor.run = async (...args: Parameters<typeof run>) => { const jumped = now() + narrationLimits.lateMs; Date.now = () => jumped; return run(...args); };
  t.after(() => { Date.now = now; });
  const late = await ask("abre o bloco de notas");
  assert.equal(executor.ran.length, 2);
  assert.ok(late && late !== "Uma frase caprichada.");
  assert.equal(requests.length, 1, "the model was not asked again");
});

test("nothing on the forbidden list reaches the model, whatever the action returned", async (t) => {
  const { ask, requests } = await voidWith(t, answering(() => "Feito."));
  for (const message of ["abre o bloco de notas", "lê a área de transferência", "abre banco.example", "cadastra a pasta C:\\Users\\joel\\segredo como projetos", "sim"]) await ask(message);
  assert.ok(requests.length >= 3, `${requests.length} narrations`);
  for (const request of requests) noForbidden(JSON.stringify(request.messages.slice(1)), "a narration request");
  // The clipboard was never narrated: its answer is the data, said as it is.
  assert.equal(requests.filter((request) => request.messages[1]?.content.includes("área de transferência")).length, 0);
});

test("timeout: past the limit the fixed sentence is said, and the action is neither undone nor repeated", async (t) => {
  const { ask, executor } = await voidWith(t, answering(() => new Promise(() => {})), 80);
  const started = Date.now();
  const text = await ask("abre o bloco de notas");
  assert.match(text ?? "", /Abri Bloco de Notas/);
  assert.ok(Date.now() - started < 2_000);
  assert.equal(executor.ran.length, 1);
});

test("quota: once the paid models are out, the free one narrates, and the fixed sentence is said when it is slow or wrong", async (t) => {
  const free: ModelRequest[] = [];
  const config = { ...paidModelConfig({})!, models: { orchestrator: "vendor/paid", narration: "vendor/paid" } };
  const exhausted = { allow: async () => ({ allowed: false, reason: "session", renewsAt: 0 }) };
  let reply: () => Promise<string> = async () => "Bloco de Notas aberto no PC.";
  const { ask, executor } = await voidWith(t, () => new PaidRoutingProvider({ id: providerId, async generate(request) { free.push(request); return { model: request.model, content: await reply() }; } },
    exhausted as never, config), 80);
  assert.equal(await ask("abre o bloco de notas"), "Bloco de Notas aberto no PC.");
  assert.ok(free.length === 1 && !free[0]?.paid, "one free call, nothing paid");
  reply = () => new Promise(() => {});
  assert.match(await ask("abre o bloco de notas") ?? "", /Abri Bloco de Notas/);
  assert.equal(executor.ran.length, 2);
});

test("the narration is paid under its own role on the orchestrator's model; a failed paid call is not retried free; out of quota it goes to the free model", async () => {
  const seen: ModelRequest[] = [];
  let fail = false;
  const inner: ModelProvider = { id: providerId, async generate(request) {
    seen.push(request);
    if (request.paid && fail) throw new Error("upstream");
    return { model: request.model, content: "ok" };
  } };
  const config = paidModelConfig({ VOID_PAID_MODELS: "openai/gpt-6-luna", VOID_PAID_RESEARCH_MODEL: "openai/gpt-6-luna" })!;
  assert.equal(config.models.narration, config.models.orchestrator);
  const provider = new PaidRoutingProvider(inner, { allow: async () => ({ allowed: true }) } as never, config);
  const trace: GenerationTrace = { sessionId: "s", executionId: "e", effort: "low", role: "narration" };
  const call = () => withGenerationTrace(trace, () => provider.generate({ model: "free/model", messages: [{ role: "system", content: "VOID_NARRATION." }] }));
  await call();
  assert.deepEqual(seen[0]!.paid?.role, "narration");
  assert.equal(seen[0]!.model, "openai/gpt-6-luna");
  assert.deepEqual(seen[0]!.reasoning, { effort: "none" });
  fail = true;
  await assert.rejects(call());
  assert.equal(seen.length, 2, "no free retry");
  const out = new PaidRoutingProvider(inner, { allow: async () => ({ allowed: false, reason: "week", renewsAt: 0 }) } as never, config);
  await withGenerationTrace(trace, () => out.generate({ model: "free/model", messages: [] }));
  assert.equal(seen.at(-1)?.model, "free/model");
  assert.equal(seen.at(-1)?.paid, undefined);
});

// --- The clipboard: the user sees it, no model ever does ------------------------------------------------------------

test("\"o que eu copiei?\" shows the content to the user only; the reply, the history and every model call keep it out", async (t) => {
  const { ask, requests, conversations, shownToUser } = await voidWith(t, answering(() => "Feito."));
  assert.equal(await ask("o que eu copiei?"), clipboardShown);
  assert.match(shownToUser.join(), new RegExp(secret), "the user sees it under the turn");
  await ask("e agora abre o bloco de notas");
  for (const request of requests) noForbidden(JSON.stringify(request.messages), "a model call");
  noForbidden(JSON.stringify(await conversations.history("s", 12)), "the history");
});

test("the model's clipboard tool returns the fixed sentence; the content goes to the screen and never into a model call", async (t) => {
  const { ask, requests, shownToUser } = await voidWith(t, answering((request) => {
    if (request.messages[0]?.content.startsWith("VOID_NARRATION")) return "Feito.";
    if (!request.messages.some(({ role }) => role === "tool")) return { toolCalls: [{ id: "c1", name: "pc_clipboard_read", arguments: "{}" }] };
    return "Mostrei na tela o que você copiou.";
  }), undefined, true);
  await ask("me mostra o que eu copiei");
  assert.ok(requests.some((request) => request.messages.some(({ role, content }) => role === "tool" && content === clipboardShown)), "the tool result is the fixed sentence");
  assert.match(shownToUser.join(), new RegExp(secret));
  for (const request of requests) noForbidden(JSON.stringify(request.messages), "a model call");
});

test("an old answer that held the clipboard is cut before any model reads it again", () => {
  assert.equal(withoutClipboard(`Na área de transferência: «${secret}\nlinha 2»`), clipboardOmitted);
  assert.equal(withoutClipboard("Abri o Chrome."), "Abri o Chrome.");
});

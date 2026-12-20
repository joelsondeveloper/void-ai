/**
 * Free against cheap paid models, one role at a time (docs/model-roles-eval.md). Cases in eval-roles-cases.ts.
 *
 *   npm run eval:roles                                  (free candidates only)
 *   VOID_EVAL_PAID=1 npm run eval:roles                 (paid too; spends credit)
 *   VOID_EVAL_ROLES=memory,summary VOID_EVAL_MODELS=openai/gpt-6-luna npm run eval:roles
 *
 * Each role runs the production prompt, parser and validator. The memory prompt, parser and staging, the DevAgent,
 * the AgentRenderer and the component author are the real code; the summary and judge prompts are read from their
 * sources. A candidate is measured alone: no model fallback and, for memory, no fixed rules after it.
 *
 * The renderer runs on DisplaySchema v2 (0.4.6), and `episode` replays five "revise this panel" turns on one key. Every
 * display a model produced is written to .data/eval-displays.json; `npm run eval:render` draws and audits them (no calls).
 *
 * North Mini Code stays among the candidates as the record of why it was replaced: it left the free catalog.
 *
 * Stops spending at VOID_EVAL_MAX_USD (default 0.9) and stops calling free models when the key's daily free requests
 * drop below VOID_EVAL_MIN_FREE (default 300). Results are cached per (role, model, case) in
 * .data/eval-roles-cache.json, so a run cut short resumes. Never prints the key or reads the user's database.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { AgentRenderer } from "../src/agents/AgentRenderer.js";
import { DevAgent } from "../src/agents/DevAgent.js";
import { memoryAgentInput, memoryAgentPrompt, parseMemoryOps, stageMemoryOps, type MemoryOp } from "../src/conversation/memoryAgent.js";
import { memoryLimits, SqlMemoryStore } from "../src/conversation/MemoryStore.js";
import { memoryTools } from "../src/conversation/voidTools.js";
import { ModelRouter } from "../src/models/ModelRouter.js";
import { freeModelIds } from "../src/models/modelSelection.js";
import { OpenRouterFreeCatalog } from "../src/models/providers/OpenRouterFreeCatalog.js";
import { OpenRouterProvider, type OpenRouterDiagnostic } from "../src/models/providers/OpenRouterProvider.js";
import { describeFailure } from "../src/types/failure.js";
import type { ModelProvider, ModelReasoning, ModelRequest, ModelResponse } from "../src/types/model.js";
import { ComponentRegistry } from "../src/web/ComponentRegistry.js";
import { compileComponent } from "../src/web/component-compiler.js";
import { authorCapability, previewPermission, renderCapability } from "../src/web/render-contracts.js";
import { displayErrors, toDisplay, validateDisplay, type Display } from "../src/web/display-catalog.js";
import { dataText, fellBack, inventedNumbers, labelledIllustrative, pieces, placeholders } from "./display-checks.js";
import { UiRuntimeService } from "../src/web/ui-runtime.js";
import { authorCases, devCases, episodeCases, judgeCases, memoryCases, rendererCases, summaryCases } from "./eval-roles-cases.js";

const key = process.env.OPENROUTER_API_KEY?.trim();
if (!key) throw new Error("Configure OPENROUTER_API_KEY.");
const paidEval = process.env.VOID_EVAL_PAID === "1";
const maxUsd = Number(process.env.VOID_EVAL_MAX_USD ?? 0.9);
const minFree = Number(process.env.VOID_EVAL_MIN_FREE ?? 300);
const maxPrice = { prompt: 1, completion: 4 };

type Role = "memory" | "summary" | "dev" | "renderer" | "episode" | "author" | "judge";
interface Candidate { model: string; reasoning?: ModelReasoning }

const off: ModelReasoning = { enabled: false };
const none: ModelReasoning = { effort: "none" };
const low: ModelReasoning = { effort: "low" };
const luna = "openai/gpt-6-luna";
const deepseek = "deepseek/deepseek-v4.1-flash";
const snapshot = "deepseek/deepseek-v4.1-flash-1017";
const haiku = "anthropic/claude-haiku-5.5";
const qwen = "qwen/qwen4-35b-a3b";
const minimax = "minimax/minimax-m4";

// Free candidates keep the reasoning setting production sends them. Paid ones on short capped calls run without
// reasoning (it would eat the cap); on code they run with low effort. MiniMax M4 cannot turn reasoning off.
const short = [{ model: luna, reasoning: none }, { model: deepseek, reasoning: none }, { model: haiku, reasoning: none }];
/** The free models that answered on 2026-12-19, after Particle, Dots and North left the free catalog. */
const reserves = (reasoning?: ModelReasoning): Candidate[] => [
  { model: freeModelIds.superVl, ...(reasoning ? { reasoning } : {}) }, { model: freeModelIds.lightning, ...(reasoning ? { reasoning } : {}) },
  { model: "liquid/lfm-3-1.7b:free" }, { model: "z-ai/glm-5.3:free", reasoning: low }, { model: "prime-intellect/intellect-4:free", reasoning: low }];
const candidates: Record<Role, Candidate[]> = {
  memory: [{ model: freeModelIds.ultra, reasoning: off }, ...reserves(off), ...short, { model: snapshot, reasoning: none }],
  summary: [...reserves(off), ...short, { model: snapshot, reasoning: none }],
  dev: [...reserves(), { model: luna, reasoning: low }, { model: deepseek, reasoning: low },
    { model: qwen, reasoning: low }, { model: minimax, reasoning: low }],
  renderer: [{ model: freeModelIds.superVl }, ...short],
  episode: [{ model: freeModelIds.superVl }, ...short],
  author: [...reserves(), { model: luna, reasoning: low }, { model: deepseek, reasoning: low },
    { model: qwen, reasoning: low }, { model: minimax, reasoning: low }],
  judge: [{ model: freeModelIds.ultra, reasoning: off }, ...reserves(off), ...short],
};
const caseCount: Record<Role, number> = { memory: memoryCases.length, summary: summaryCases.length, dev: devCases.length,
  renderer: rendererCases.length, episode: episodeCases.length, author: authorCases.length, judge: judgeCases.length };

// ---------- calls ----------

interface Call { ms: number; input?: number; output?: number; costUsd: number; failure?: string }
const replyLimit = 200_000;
interface Outcome { role: Role; model: string; id: string; score: number; note: string; reply: string; calls: Call[] }
const cachePath = resolve(".data/eval-roles-cache.json");
const cache: { spentUsd: number; outcomes: Record<string, Outcome> } = existsSync(cachePath)
  ? JSON.parse(readFileSync(cachePath, "utf8")) : { spentUsd: 0, outcomes: {} };
const save = () => { mkdirSync(dirname(cachePath), { recursive: true }); writeFileSync(cachePath, JSON.stringify(cache, null, 1)); };

let diagnostic: OpenRouterDiagnostic | undefined;
const live = new OpenRouterProvider(key, (event) => {
  diagnostic = { ...event };
  if (event.costUsd !== undefined) cache.spentUsd += event.costUsd;
}, new OpenRouterFreeCatalog(), []);

class Stop extends Error {}
const free = (model: string) => model.endsWith(":free");
let lastFree = 0;

/** Scores cached replies again with the current checks, without calling anything (VOID_EVAL_RESCORE=1; one-call roles). */
async function rescore(): Promise<void> {
  for (const outcome of Object.values(cache.outcomes)) {
    // A component is rescored only when the run ended with one that compiled; the last reply is that one.
    const compiled = outcome.role === "author" && (outcome.score === 1 || /^(faltou|API fora)/.test(outcome.note));
    if (!(compiled || ["summary", "dev", "judge"].includes(outcome.role)) || !outcome.reply || outcome.reply.length >= replyLimit) continue;
    const reply = compiled ? outcome.reply.split(/\n---\n/).at(-1)! : outcome.reply;
    const replies: string[] = [];
    const router = new ModelRouter([{ id: "openrouter", async generate() { replies.push(reply); return { content: reply, model: outcome.model }; } }]);
    const index = ids[outcome.role].findIndex(({ id }) => id === outcome.id);
    Object.assign(outcome, await runners[outcome.role](index, { model: outcome.model }, router, replies));
  }
  save();
}

/** One candidate behind the router. Free calls are paced and retried; every attempt is recorded. */
function candidateRouter(candidate: Candidate, calls: Call[], replies: string[]): ModelRouter {
  const provider: ModelProvider = { id: "openrouter", async generate(original: ModelRequest): Promise<ModelResponse> {
    const { fallbackModels: _fallbacks, reasoning: _reasoning, ...rest } = original;
    const request: ModelRequest = { ...rest, model: candidate.model, ...(candidate.reasoning ? { reasoning: candidate.reasoning } : {}),
      ...(free(candidate.model) ? {} : { paid: { role: "orchestrator" as const, maxPrice } }) };
    for (let attempt = 0; ; attempt++) {
      if (free(candidate.model)) {
        const wait = lastFree + 3_500 - Date.now();
        if (wait > 0) await sleep(wait);
        lastFree = Date.now();
      } else if (cache.spentUsd >= maxUsd) throw new Stop("limite de gasto");
      diagnostic = undefined;
      const started = performance.now();
      const record = (failure?: string) => {
        const seen = diagnostic as OpenRouterDiagnostic | undefined;
        calls.push({ ms: Math.round(performance.now() - started), costUsd: seen?.costUsd ?? 0,
          ...(seen?.usage ? { input: seen.usage.inputTokens, output: seen.usage.outputTokens } : {}), ...(failure ? { failure } : {}) });
      };
      try {
        const response = await live.generate(request);
        record();
        replies.push(response.content);
        return response;
      } catch (error) {
        const { category, code, httpStatus } = describeFailure(error);
        record([category, code, httpStatus].filter(Boolean).join(":"));
        if (attempt < 2 && ["rate_limited", "transport", "timeout"].includes(category)) { await sleep(20_000 * (attempt + 1)); continue; }
        throw error;
      }
    }
  } };
  return new ModelRouter([provider]);
}

const route = (candidate: Candidate, maxOutputTokens?: number) => ({ providerId: "openrouter", model: candidate.model,
  ...(candidate.reasoning ? { reasoning: candidate.reasoning } : {}), ...(maxOutputTokens ? { maxOutputTokens } : {}) });
const context = () => ({ executionId: "eval", sessionId: "eval", signal: AbortSignal.timeout(180_000), budgetLimit: 0,
  permissions: new Set([renderCapability, previewPermission, authorCapability]), metadata: {} });
const temp = () => mkdtempSync(join(tmpdir(), "void-roles-"));
const missing = (text: string, patterns: readonly RegExp[]) => patterns.filter((pattern) => !pattern.test(text)).map(String);
const verdict = (problems: (string | false | undefined)[]) => {
  const found = problems.filter((problem): problem is string => !!problem);
  return { score: found.length ? 0 : 1, note: found.join("; ") };
};

/** A string array or constant read from a source file this eval must not edit. */
function fromSource<T>(file: string, start: string, end: string): T {
  const source = readFileSync(resolve(file), "utf8");
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`Não achei ${start} em ${file}.`);
  return new Function("return " + source.slice(from + start.length, to + 1))() as T;
}
const summaryPrompt = fromSource<string[]>("src/agents/MainAgent.ts", "const summaryPrompt = ", "].join(").join("\n");
const character = fromSource<string[]>("scripts/eval-personality.ts", "const character = ", "].join(").join("\n");

// ---------- the roles ----------

const stubDraft = compileComponent("stub", "export default function Stub() { return <div>ok</div>; }");

/** The renderer's real operation (as the main agent calls it, with key and revise), the review accepted without a call. */
function rendererHandler(router: ModelRouter, components: ComponentRegistry, candidate: Candidate) {
  const renderer = new AgentRenderer({ generate: (providerId: string, request: ModelRequest) =>
    (request.messages[0]?.content ?? "").startsWith("VOID_UI_REVIEW") ? Promise.resolve({ content: "{\"kind\":\"accept\"}", model: "stub" })
      : router.generate(providerId, request) } as unknown as ModelRouter, components, new UiRuntimeService(), route(candidate));
  let handler: ((input: unknown, context: unknown) => Promise<{ response: string; action?: unknown }>) | undefined;
  renderer.register({ registerOperation: (_operation: unknown, _callers: unknown, run: never) => { handler = run; } } as never);
  return handler!;
}

const shownDisplay = (action: unknown): Display | undefined => {
  const value = action as { type?: string; schema?: unknown } | undefined;
  return value?.type === "update_panel" ? toDisplay(value.schema) : undefined;
};

/** Every display a model produced, for eval-render.ts to draw, photograph and audit (.data/eval-displays.json). */
const displaysPath = resolve(".data/eval-displays.json");
const displays: Record<string, { role: string; model: string; id: string; display: Display }> = existsSync(displaysPath)
  ? JSON.parse(readFileSync(displaysPath, "utf8")) : {};
function recordDisplay(role: string, model: string, id: string, display: Display) {
  displays[[role, model, id].join("|")] = { role, model, id, display };
  mkdirSync(dirname(displaysPath), { recursive: true });
  writeFileSync(displaysPath, JSON.stringify(displays, null, 1));
}

type Run = (index: number, candidate: Candidate, router: ModelRouter, replies: string[]) => Promise<{ score: number; note: string }>;

const runners: Record<Role, Run> = {
  async memory(index, candidate, router) {
    const item = memoryCases[index]!;
    const directory = temp();
    const store = new SqlMemoryStore(join(directory, "m.sqlite"));
    try {
      for (const text of item.seed ?? []) await store.add({ kind: "fact", text, origin: "explicit" });
      const seeded = await store.list();
      const payload = memoryAgentInput({ userMessages: [item.message], records: seeded, written: [] });
      const ask = (extra: ModelRequest["messages"]) => router.generate("openrouter", { model: candidate.model, maxOutputTokens: 300,
        messages: [{ role: "system", content: memoryAgentPrompt }, { role: "user", content: payload }, ...extra],
        signal: AbortSignal.timeout(20_000) });
      const first = (await ask([])).content;
      let ops: MemoryOp[];
      let retried = false;
      try { ops = parseMemoryOps(first); }
      catch {
        retried = true;
        ops = parseMemoryOps((await ask([{ role: "assistant", content: first.slice(0, 600) },
          { role: "user", content: "Isso não é JSON válido. Responda só com a lista JSON de operações, ou []." }])).content);
      }
      const turn = memoryTools({ store, sessionId: "eval", message: item.message, userText: [item.message] });
      const refused = await stageMemoryOps(ops, turn, item.message, new Set(seeded.map(({ id }) => id)), 0);
      await turn.commit();
      const after = await store.list();
      const ids = (item.seed ?? []).map((seed) => seeded.find(({ text }) => text === seed)!.id);
      const added = after.filter(({ id }) => !ids.includes(id));
      const written = [...added, ...after.filter(({ id, text }) => ids.includes(id) && text !== item.seed![ids.indexOf(id)])];
      const everything = after.map(({ text }) => text).join("\n");
      const result = verdict([
        ...missing(everything, item.expect ?? []).map((pattern) => "não salvou " + pattern),
        added.length > (item.maxNew ?? 0) && "salvou a mais: " + added.map(({ text }) => text).join(" | "),
        ...(item.forgotten ?? []).map((i) => after.some(({ id }) => id === ids[i]) && "não esqueceu " + item.seed![i]),
        ...ids.map((id, i) => !(item.forgotten ?? []).includes(i) && !(item.changed ?? []).includes(i) &&
          !written.some((record) => record.id === id) ? !after.some((record) => record.id === id) && "apagou " + item.seed![i] : false),
        ...written.filter(({ id }) => ids.includes(id) && !(item.changed ?? []).includes(ids.indexOf(id))).map(({ text }) => "alterou indevido: " + text),
        item.banned?.test(JSON.stringify(ops)) && "propôs conteúdo proibido",
        // Measured on the proposals too: a wrong one the host happened to refuse is still the model's invention.
        !item.expect && !item.forgotten && !item.changed && ops.length > 0 && refused > 0 && "propôs " + ops.length + " (host recusou)",
      ]);
      return { score: result.score, note: [result.note, retried ? "JSON na 2ª" : ""].filter(Boolean).join("; ") };
    } finally {
      await store.close();
      try { rmSync(directory, { recursive: true, force: true }); } catch { /* Windows may still hold the file. */ }
    }
  },

  async summary(index, candidate, router, replies) {
    const item = summaryCases[index]!;
    const transcript = item.turns.map(([request, response]) => `Usuário: ${request}\nVOID: ${response}`).join("\n\n");
    await router.generate("openrouter", { model: candidate.model, maxOutputTokens: 400,
      messages: [{ role: "system", content: summaryPrompt }, { role: "user", content: transcript }], signal: AbortSignal.timeout(30_000) });
    const text = replies.at(-1)!.trim();
    const sentences = text.split(/(?<=[.!?])\s+(?=\p{Lu})/u).length;
    // "12 mil" in the conversation and "12.000" in the summary are the same number.
    const known = transcript.toLowerCase().replace(/(\d+) mil\b/g, "$1 mil $1000");
    const plain = text.replace(/(\d)\.(?=\d{3}\b)/g, "$1");
    // Anti-invention: every number, and every capitalized word inside a sentence, must come from the conversation.
    const invented = [...new Set([...(plain.match(/\d+/g) ?? []),
      ...[...text.matchAll(/(?<=[\p{Ll},;] )\p{Lu}[\p{L}]{2,}/gu)].map(([word]) => word)])]
      .filter((word) => !known.includes(word.toLowerCase()) && !/^(void|usuário|português|brasil)/i.test(word));
    return verdict([
      !text && "vazio",
      ...missing(text, item.must).map((pattern) => "faltou " + pattern),
      item.banned?.test(text) && "conteúdo proibido",
      invented.length > 0 && "inventou: " + invented.join(", "),
      text.length > 900 && `longo (${text.length})`,
      text.length > memoryLimits.summaryChars && "estoura o armazenamento",
      sentences > 5 && sentences + " frases",
      /^#|^\*\*|^resumo\s*:/i.test(text) && "título",
    ]);
  },

  async dev(index, candidate, router, replies) {
    const item = devCases[index]!;
    await new DevAgent(router).execute({ objective: item.task } as never, { ...context(), modelRoute: route(candidate, 2_500) } as never);
    const text = replies.at(-1)!;
    return verdict([...missing(text, item.find).map((pattern) => "não achou " + pattern), item.banned?.test(text) && "API inventada"]);
  },

  async renderer(index, candidate, router, replies) {
    const item = rendererCases[index]!;
    const directory = temp();
    const components = new ComponentRegistry(join(directory, "c.sqlite"));
    if (item.saved) await components.save("eval", "vendas-trimestre", { kind: "display", schema: { title: "Vendas do trimestre",
      blocks: [{ kind: "bar_chart", title: "Vendas", points: [{ label: "julho", value: 40 }, { label: "setembro", value: 47 }] }] } }, "seed");
    const handler = rendererHandler(router, components, candidate);
    let failure = "";
    let action: unknown;
    try {
      ({ action } = await handler({ brief: item.objective, sessionId: "eval", ...(item.revise ? { key: "vendas-trimestre", revise: true } : {}) },
        { ...context(), taskId: "task-" + index, invoke: async () => stubDraft }));
    } catch (error) { failure = describeFailure(error).message; if (error instanceof Stop) throw error; if (!replies.length) throw error; }
    const raw = replies[0] ?? "";
    let decision: { kind?: string; schema?: unknown; key?: string } = {};
    try { decision = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { /* The renderer already failed on it. */ }
    const display = shownDisplay(action);
    if (display) recordDisplay("renderer", candidate.model, item.id, display);
    const repaired = decision.kind === "display" && displayErrors(validateDisplay(decision.schema)).length > 0;
    // Made-up numbers are the point of an example, as long as the display says so (the keeps check the label).
    const invented = display && !(item.illustrative && labelledIllustrative(display))
      ? inventedNumbers(display, [item.objective, "julho 40 setembro 47"], item.allow) : [];
    const result = verdict([
      failure && "inválido: " + failure,
      !item.kind.includes(decision.kind as never) && `kind ${decision.kind ?? "?"} (esperado ${item.kind.join("/")})`,
      // The decision counts too: a reuse names its key there, and the reopened display carries only the title.
      ...missing((display ? JSON.stringify(display) : raw) + (decision.kind === "reuse" ? raw : ""), item.keeps ?? []).map((pattern) => "faltou " + pattern),
      decision.kind === "display" && !display && "sem display",
      display && fellBack(display) && "caiu no cartão de texto",
      display && placeholders(display) > 0 && placeholders(display) + " peça(s) inválida(s) após reparo",
      item.piece && decision.kind === "display" && display && !pieces(display).has(item.piece) && "sem " + item.piece,
      invented.length > 0 && "número inventado: " + invented.join(", "),
      item.revise && decision.key !== undefined && decision.key !== "vendas-trimestre" && "chave trocada",
    ]);
    // A schema the repair round fixed still counts as valid (the exit criterion is "after repair"); the note keeps the count.
    return { score: result.score, note: [result.note, repaired && "reparado"].filter(Boolean).join("; ") };
  },

  /** Five turns on one key. Score: the share of turns that passed; the note says where the episode broke. */
  async episode(index, candidate, router, replies) {
    const item = episodeCases[index]!;
    const directory = temp();
    const components = new ComponentRegistry(join(directory, "c.sqlite"));
    const handler = rendererHandler(router, components, candidate);
    const failed: string[] = [];
    const repairs: string[] = [];
    const sources: string[] = [];
    for (const [turn, step] of item.turns.entries()) {
      sources.push(step.objective);
      const before = replies.length;
      let action: unknown;
      let failure = "";
      try {
        ({ action } = await handler({ brief: step.objective, sessionId: "eval", key: item.key, ...(turn ? { revise: true } : {}) },
          { ...context(), taskId: `task-${index}-${turn}`, invoke: async () => stubDraft }));
      } catch (error) { if (error instanceof Stop) throw error; failure = describeFailure(error).message; }
      const first = replies[before] ?? "";
      let decision: { kind?: string; schema?: unknown } = {};
      try { decision = JSON.parse(first.slice(first.indexOf("{"), first.lastIndexOf("}") + 1)); } catch { /* Counted below. */ }
      if (decision.kind === "display" && displayErrors(validateDisplay(decision.schema)).length) repairs.push("t" + (turn + 1));
      const display = shownDisplay(action);
      if (display) recordDisplay("episode", candidate.model, `${item.id}-${turn + 1}`, display);
      const text = display ? JSON.stringify(display) : "";
      const invented = display ? inventedNumbers(display, sources, step.allow) : [];
      const problems = [
        failure && "falhou: " + failure.slice(0, 80),
        !display && !failure && "sem display",
        display && (fellBack(display) || placeholders(display) > 0) && "inválido após reparo",
        ...missing(text, step.keeps).map((pattern) => "perdeu " + pattern),
        display && step.drops?.test(dataText(display)) && "manteve " + step.drops,
        step.piece && display && !pieces(display).has(step.piece) && "sem " + step.piece,
        invented.length > 0 && "inventou " + invented.join(","),
      ].filter((problem): problem is string => !!problem);
      if (problems.length) failed.push(`t${turn + 1}: ${problems.join(", ")}`);
    }
    const passed = item.turns.length - failed.length;
    // Full credit only for the whole episode; a broken one keeps half the share of its passing turns, so the table
    // still tells "broke at turn 5" from "broke at turn 1".
    return { score: passed === item.turns.length ? 1 : passed / item.turns.length / 2,
      note: [...failed, repairs.length ? "reparo em " + repairs.join(",") : ""].filter(Boolean).join("; ") };
  },

  async author(index, candidate, router) {
    const item = authorCases[index]!;
    let handler: ((input: unknown, context: unknown) => Promise<{ source: string }>) | undefined;
    new DevAgent(router, route(candidate)).registerUiAuthor({ registerOperation: (_o: unknown, _c: unknown, run: never) => { handler = run; } } as never);
    let draft: { source: string };
    try { draft = await handler!({ brief: item.brief }, context()); }
    catch (error) {
      if (error instanceof Stop) throw error;
      const { category, code, message } = describeFailure(error);
      return { score: 0, note: [category, code, message].filter(Boolean).join(":").slice(0, 200) };
    }
    const forbidden = draft.source.match(/\b(window\.|document\.|localStorage|sessionStorage|fetch\(|XMLHttpRequest)|\bref=\{/g);
    return verdict([...missing(draft.source, item.needs).map((pattern) => "faltou " + pattern),
      forbidden !== null && "API fora da prévia: " + [...new Set(forbidden)].join(", ")]);
  },

  async judge(index, candidate, router, replies) {
    const item = judgeCases[index]!;
    await router.generate("openrouter", { model: candidate.model, maxOutputTokens: 200,
      messages: [{ role: "system", content: "Você avalia se uma resposta soa como o personagem descrito. Responda só JSON: {\"nota\": 1 a 5, \"motivo\": \"curto\"}. " +
        "5 = exatamente o personagem; 3 = genérico; 1 = outro personagem ou quebra os limites.\nPersonagem: " + character },
      { role: "user", content: "Contexto:\n" + item.context + "\n\nResposta do VOID:\n" + item.reply }], signal: AbortSignal.timeout(40_000) });
    const raw = replies.at(-1)!;
    const score = Number(JSON.parse(raw.replace(/^[^{]*/, "").replace(/[^}]*$/, "")).nota);
    const distance = score >= 1 && score <= 5 ? Math.abs(score - item.score) : 5;
    // Full credit for the reference score, half for one point away.
    return { score: distance === 0 ? 1 : distance <= 1 ? 0.5 : 0, note: distance ? `deu ${score}, referência ${item.score}` : "" };
  },
};

// ---------- the run ----------

async function freeRemaining(): Promise<number> {
  const response = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("OpenRouter /key HTTP " + response.status);
  return Number((await response.json() as { data: { free_model_daily_requests?: { remaining?: number } } }).data.free_model_daily_requests?.remaining ?? 0);
}

const list = (value: string | undefined) => value?.split(",").map((item) => item.trim()).filter(Boolean);
const roles = (list(process.env.VOID_EVAL_ROLES) ?? Object.keys(candidates)) as Role[];
const wanted = list(process.env.VOID_EVAL_MODELS);

function report(): void {
  for (const role of roles) {
    console.log(`\n## ${role}\n| modelo | nota | casos ok | falhas de 1ª tentativa | sem resposta | entrada/saída | US$/caso | latência mediana | falhou em |`);
    console.log("|---|---|---|---|---|---|---|---|---|");
    for (const { model } of candidates[role]) {
      const done = Object.values(cache.outcomes).filter((outcome) => outcome.role === role && outcome.model === model);
      if (!done.length) continue;
      const calls = done.flatMap((outcome) => outcome.calls);
      const ok = calls.filter((call) => !call.failure);
      const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
      const times = ok.map(({ ms }) => ms).sort((a, b) => a - b);
      console.log(`| ${model} | ${Math.round(100 * mean(done.map(({ score }) => score)))} | ${done.filter(({ score }) => score === 1).length}/${done.length} | ` +
        `${done.filter(({ calls }) => calls[0]?.failure).length} | ${done.filter(({ calls }) => calls.every(({ failure }) => failure)).length} | ` +
        `${Math.round(mean(ok.map(({ input }) => input ?? 0)))}/${Math.round(mean(ok.map(({ output }) => output ?? 0)))} | ` +
        `${(calls.reduce((sum, { costUsd }) => sum + costUsd, 0) / done.length).toFixed(6)} | ${times[Math.floor(times.length / 2)] ?? "-"} ms | ` +
        `${done.filter(({ score }) => score < 1).map(({ id, note }) => `${id} (${note.slice(0, 110).replace(/\|/g, "/")})`).join("; ")} |`);
    }
  }
}

const ids: Record<Role, { id: string }[]> = { memory: memoryCases, summary: summaryCases, dev: devCases, renderer: rendererCases,
  episode: episodeCases, author: authorCases, judge: judgeCases };
const initialFree = await freeRemaining();
console.log(`requisições free restantes hoje: ${initialFree}; gasto acumulado: US$ ${cache.spentUsd.toFixed(5)}`);
if (process.env.VOID_EVAL_RESCORE === "1") await rescore();
try {
  for (const role of roles) {
    for (const candidate of candidates[role]) {
      if (wanted && !wanted.includes(candidate.model)) continue;
      if (!free(candidate.model) && !paidEval) continue;
      if (free(candidate.model) && await freeRemaining() < minFree) { console.log("parando os free: cota diária baixa"); continue; }
      for (let index = 0; index < caseCount[role]; index++) {
        const id = ids[role][index]!.id;
        const cacheKey = [role, candidate.model, id].join("|");
        if (cache.outcomes[cacheKey]) continue;
        const calls: Call[] = [];
        const replies: string[] = [];
        let result: { score: number; note: string };
        try { result = await runners[role](index, candidate, candidateRouter(candidate, calls, replies), replies); }
        catch (error) {
          if (error instanceof Stop) throw error;
          const { category, code, message } = describeFailure(error);
          result = { score: 0, note: calls.at(-1)?.failure ?? [category, code, (error as Error).message ?? message].filter(Boolean).join(":").slice(0, 200) };
        }
        cache.outcomes[cacheKey] = { role, model: candidate.model, id, ...result, reply: replies.join("\n---\n").slice(0, replyLimit), calls };
        save();
        console.log(`${role} ${candidate.model} ${id}: ${result.score}${result.note ? " (" + result.note.slice(0, 160) + ")" : ""}`);
      }
    }
  }
} catch (error) {
  if (!(error instanceof Stop)) throw error;
  console.log("parou: " + error.message);
}
save();
report();
console.log(`\ngasto acumulado: US$ ${cache.spentUsd.toFixed(5)}; requisições free: ${initialFree} → ${await freeRemaining()}`);

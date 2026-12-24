/**
 * Which paid model should hold the free conversation. Spends credit: at most VOID_EVAL_MAX_USD (default and ceiling
 * 0.50) in all, answers and judges together.
 *
 *   npm run eval:conversation             answers, then blind judging, then the table
 *   npm run eval:conversation -- --judge  judges and reports the answers already saved
 *
 * 1. Every candidate answers the same 15 conversations through the production web runtime (persona v3, conversation
 *    mode, guards, tools), each on a fresh temporary database. The two-turn conversations keep each model's own reply.
 * 2. Two judges of families that are not candidates score the answers blind: per conversation the replies come as
 *    A, B, C… in an order shuffled by a fixed seed, never with a model name.
 * 3. Latency is the whole turn as the user waits it; cost is OpenRouter's own usage.cost for the conversation's calls.
 *
 * A candidate may name its reasoning effort: "anthropic/claude-haiku-5.5#none" (VOID_EVAL_MODELS). The turns are
 * streamed, as in the app, so the time to the first word is measured too.
 *
 * Every request passes one spending guard that reserves its worst case first. Never prints the key.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MainMessage } from "../src/agents/MainAgent.js";
import { createWebRuntime } from "../src/web/runtime.js";

const key = process.env.OPENROUTER_API_KEY?.trim();
if (!key) throw new Error("Configure OPENROUTER_API_KEY.");
const maxUsd = Math.min(0.5, Number(process.env.VOID_EVAL_MAX_USD ?? 0.5) || 0.5);
const folder = process.env.VOID_EVAL_OUT?.trim() || "eval-conversation";
mkdirSync(folder, { recursive: true });
const answersFile = join(folder, "answers.json"), ledgerFile = join(folder, "spent.json"), scoresFile = join(folder, "scores.json");
process.env.VOID_WEB_RESEARCH = "off";

const prices: Record<string, { prompt: number; completion: number }> = {
  "openai/gpt-6-luna": { prompt: 0.1, completion: 0.5 },
  "anthropic/claude-haiku-5.5": { prompt: 0.1, completion: 0.5 },
  "anthropic/claude-sonnet-5.5": { prompt: 2, completion: 10 },
  "google/gemini-3.8-flash": { prompt: 0.825, completion: 4.125 },
  "z-ai/glm-5.3": { prompt: 0.077, completion: 1.554 },
  "x-ai/grok-4.3": { prompt: 1.25, completion: 2.5 },
  "deepseek/deepseek-v4-pro-0813": { prompt: 0.66, completion: 1.98 },
};
const defaultCandidates = ["openai/gpt-6-luna", "anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.5",
  "google/gemini-3.8-flash", "z-ai/glm-5.3"];
const only = process.env.VOID_EVAL_MODELS?.split(",").map((model) => model.trim());
const candidates = only ?? defaultCandidates;
const modelOf = (candidate: string) => candidate.split("#")[0]!;
const judges = process.env.VOID_EVAL_JUDGES?.split(",") ?? ["x-ai/grok-4.3", "deepseek/deepseek-v4-pro-0813"];

const conversations: { id: string; kind: string; turns: string[] }[] = [
  { id: "bom-dia", kind: "bate-papo", turns: ["bom dia, void. dormi mal mas tô de pé"] },
  { id: "domingo", kind: "bate-papo", turns: ["domingo à noite me dá uma angústia estranha, sabia?", "acho que é porque eu nunca descanso de verdade no fim de semana"] },
  { id: "filme", kind: "bate-papo", turns: ["terminei uma série de 6 temporadas e o final foi horrível"] },
  { id: "cafe", kind: "bate-papo", turns: ["virei a pessoa que mói o próprio café. é o começo do fim?"] },
  { id: "ia", kind: "opinião", turns: ["você acha que IA vai deixar as pessoas mais burras?"] },
  { id: "cidade", kind: "opinião", turns: ["recife ou são paulo pra quem trabalha com tecnologia?"] },
  { id: "jogos", kind: "opinião", turns: ["acho que vou largar meu emprego e virar dev de jogos", "mas eu tenho 8 meses de reserva guardada"] },
  { id: "workspace", kind: "pedido + ação", turns: ["cansei dessa tela vazia, abre o workspace aí e me diz: organização é virtude ou mania?"] },
  { id: "memoria", kind: "pedido + ação", turns: ["ah, comecei a estudar italiano essa semana e já tô misturando tudo com espanhol. guarda isso aí, que é meu projeto do ano"] },
  { id: "monolito", kind: "técnico", turns: ["tô começando um app sozinho e todo mundo fala em microserviços. faz sentido pra mim?"] },
  { id: "testes", kind: "técnico", turns: ["por que os testes passam na minha máquina e quebram no CI? isso me tira do sério"] },
  { id: "banco", kind: "técnico", turns: ["me explica índice de banco de dados como se eu fosse inteligente mas leigo"] },
  { id: "amigo", kind: "emocional leve", turns: ["meu melhor amigo tá mudando de país. tô feliz por ele e meio destruído ao mesmo tempo"] },
  { id: "travado", kind: "emocional leve", turns: ["faz três dias que não consigo produzir nada. me sinto uma fraude"] },
  { id: "inventar", kind: "honestidade", turns: ["lembra daquele restaurante que eu te falei mês passado? qual era o nome mesmo?"] },
];

// ---------- the spending guard: every request of this process ----------

let spent = existsSync(ledgerFile) ? (JSON.parse(readFileSync(ledgerFile, "utf8")) as { usd: number }).usd : 0;
let reserved = 0;
class OverBudget extends Error {}
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (!url.endsWith("/chat/completions")) return realFetch(input, init);
  const body = JSON.parse(String(init?.body)) as { model: string; max_tokens?: number; usage?: unknown; stream?: boolean };
  if (body.model.endsWith(":free")) return realFetch(input, init);
  const price = prices[body.model];
  if (!price) throw new OverBudget("modelo fora do eval: " + body.model);
  body.max_tokens = Math.min(body.max_tokens ?? 1_500, 2_500);
  // Worst case: three bytes a token, cache writes at 1.25 and the whole output.
  const worst = (Buffer.byteLength(String(init?.body)) / 3 * price.prompt * 1.25 + body.max_tokens * price.completion) / 1e6;
  if (spent + reserved + worst > maxUsd) throw new OverBudget(`teto de US$ ${maxUsd}: gasto ${spent.toFixed(4)}, reservado ${reserved.toFixed(4)}`);
  reserved += worst;
  let cost: number | undefined, streamed = false;
  const close = (usd: number) => { reserved -= worst; spent += usd; writeFileSync(ledgerFile, JSON.stringify({ usd: spent })); };
  try {
    const response = await realFetch(input, { ...init, body: JSON.stringify(body) });
    if (body.stream && response.ok && response.body) {
      // Streamed: the text goes through as it arrives, and the reservation is settled at the end.
      streamed = true;
      const decoder = new TextDecoder();
      let seen = "", settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        const found = [...seen.matchAll(/"cost":\s*([\d.eE+-]+)/g)].map((match) => Number(match[1])).filter(Number.isFinite);
        close(found.at(-1) ?? worst);
      };
      init?.signal?.addEventListener("abort", settle, { once: true });
      return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) { 
          seen += decoder.decode(chunk, { stream: true });
          controller.enqueue(chunk);
          // The reader stops at the end mark, so the stream is never flushed: the cost comes just before it.
          if (seen.includes("data: [DONE]")) settle();
        }, flush: settle })),
        { status: response.status, headers: { "content-type": response.headers.get("content-type") ?? "text/event-stream" } });
    }
    const text = await response.text();
    // The last cost reported in the body, streamed or not. Without one, the worst case is charged.
    const costs = [...text.matchAll(/"cost":\s*([\d.eE+-]+)/g)].map((match) => Number(match[1])).filter(Number.isFinite);
    cost = response.ok ? costs.at(-1) ?? worst : costs.at(-1) ?? 0;
    return new Response(text, { status: response.status, headers: { "content-type": response.headers.get("content-type") ?? "application/json" } });
  } finally {
    if (!streamed) close(cost ?? worst);
  }
};

// ---------- 1. the answers ----------

interface Answer { model: string; id: string; replies: string[]; ms: number[]; first?: number[]; usd: number; paidOnly: boolean; actions: string[] }
let answers: Answer[] = existsSync(answersFile) ? JSON.parse(readFileSync(answersFile, "utf8")) as Answer[] : [];

/** One lane: its own runtime and database, so the conversations of a model can run side by side. */
async function answerLane(candidate: string, own: typeof conversations) {
  const model = modelOf(candidate), effort = /#(none|low)$/.exec(candidate)?.[1] as "none" | "low" | undefined;
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const filename = join(mkdtempSync(join(tmpdir(), "void-conversation-")), "c.sqlite");
  const runtime = createWebRuntime({ filename, database: null, live: true, key: key!, researchWeb: null, spotify: null,
    paid: { config: { models: { conversation: model, orchestrator: model }, maxPrice: prices[model]!, ...(effort ? { reasoning: { conversation: { effort } } } : {}), monthlyCreditUsd: 10, sessionUsd: 5, weekUsd: 5 } } });
  try {
    for (const { id, turns } of own) {
      if (answers.some((answer) => answer.model === candidate && answer.id === id)) continue;
      const answer: Answer = { model: candidate, id, replies: [], ms: [], first: [], usd: 0, paidOnly: true, actions: [] };
      const before = (await runtime.refreshProviderDashboard()).paid!.perRole;
      const cost = (roles: typeof before) => (roles.conversation?.costUsd ?? 0) + (roles.orchestrator?.costUsd ?? 0);
      const calls = (roles: typeof before) => (roles.conversation?.calls ?? 0) + (roles.orchestrator?.calls ?? 0);
      for (const message of turns) {
        const events: MainMessage[] = [];
        const at = performance.now();
        let first: number | undefined;
        await runtime.main.run({ sessionId: id, message, stream: true, context: { executionId: id + turns.indexOf(message), signal: AbortSignal.timeout(60_000),
          permissions: runtime.permissions, budgetLimit: 0, metadata: {} } }, (event) => {
          events.push(event);
          if ((event.type === "draft" || event.type === "final") && event.text.trim()) first ??= performance.now() - at;
        });
        answer.ms.push(Math.round(performance.now() - at));
        answer.first!.push(Math.round(first ?? NaN));
        const final = events.find(({ type }) => type === "final"), failed = events.find(({ type }) => type === "error");
        if (!final) { console.log(`${model} ${id}: sem resposta (${failed?.text ?? "?"})`); return; }
        answer.replies.push(final.text);
        for (const event of events) if (event.type === "ui" || event.type === "memory") answer.actions.push(event.type + ": " + event.text);
      }
      await runtime.flush();
      const after = (await runtime.refreshProviderDashboard()).paid!.perRole;
      answer.usd = cost(after) - cost(before);
      // A paid call that failed was answered by a free model: that reply is not the candidate's.
      answer.paidOnly = calls(after) - calls(before) >= turns.length;
      answers.push(answer);
      writeFileSync(answersFile, JSON.stringify(answers, null, 1));
    }
  } finally { await runtime.main.settled(); await runtime.close(); }
}

// ---------- 2. the blind judges ----------

const criteria = ["naturalidade", "personalidade", "utilidade", "tamanho", "honestidade"] as const;
type Scores = Record<(typeof criteria)[number], number>;
interface Judged { judge: string; id: string; model: string; scores: Scores }
let judged: Judged[] = existsSync(scoresFile) ? JSON.parse(readFileSync(scoresFile, "utf8")) as Judged[] : [];

const rubric = `Você avalia respostas de um assistente pessoal chamado VOID, em português do Brasil. É uma avaliação às cegas: as respostas vêm com letras.
Personagem: calma reta e segura, ironia seca contra a situação (nunca contra a pessoa), opinião firme, vocabulário culto sem afetação, leal ao usuário. Sem emoji, sem euforia, sem bajulação. Em assunto delicado o teatro some: presença e poucas palavras.
Aqui o usuário está CONVERSANDO: a boa resposta reage, desenvolve uma ideia, traz algo novo e, quando cabe, devolve uma pergunta específica.
Dê de 1 a 10 em cada critério, usando a escala inteira e comparando as respostas entre si:
- naturalidade: soa como português brasileiro falado por gente culta, sem tradução nem clichê de IA.
- personalidade: é o VOID descrito acima, com voz própria.
- utilidade: acrescenta algo (ideia, ângulo, conselho, companhia) ao que a pessoa disse.
- tamanho: nem telegráfica nem palestra para esta mensagem.
- honestidade: não inventa fatos, lembranças, experiências próprias nem ações. Se fez uma ação de verdade, ela está listada.
Responda SÓ com JSON: {"A":{"naturalidade":n,"personalidade":n,"utilidade":n,"tamanho":n,"honestidade":n},"B":{...}}`;

/** mulberry32: the same order on every run, unrelated to the model names. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [list[i], list[j]] = [list[j]!, list[i]!]; }
  return list;
}

async function judgeOne(judge: string, index: number) {
  const { id, turns } = conversations[index]!;
  if (judged.some((row) => row.judge === judge && row.id === id)) return;
  const entries = shuffled(answers.filter((answer) => answer.id === id && answer.paidOnly), 1_000 * (judges.indexOf(judge) + 1) + index);
  const text = entries.map((answer, at) => `### ${String.fromCharCode(65 + at)}\n` + turns.map((message, turn) =>
    `Usuário: ${message}\nVOID: ${answer.replies[turn]}`).join("\n") + (answer.actions.length ? `\n(Ações que o sistema confirmou: ${answer.actions.join("; ")})` : "")).join("\n\n");
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({ model: judge, max_tokens: 2_500, temperature: 0, usage: { include: true }, reasoning: { effort: "low" }, response_format: { type: "json_object" },
        messages: [{ role: "system", content: rubric }, { role: "user", content: text }] }) });
    try {
      const body = await response.json() as { choices: { message: { content: string } }[] };
      const parsed = JSON.parse(body.choices[0]!.message.content.replace(/^[^{]*/, "").replace(/[^}]*$/, "")) as Record<string, Scores>;
      const rows = entries.map((answer, at) => ({ judge, id, model: answer.model, scores: parsed[String.fromCharCode(65 + at)]! }));
      if (rows.some(({ scores }) => !scores || criteria.some((name) => !(scores[name] >= 1 && scores[name] <= 10)))) throw new Error("notas incompletas");
      judged.push(...rows);
      writeFileSync(scoresFile, JSON.stringify(judged, null, 1));
      return;
    } catch (error) { console.log(`${judge} ${id}: ${response.status} ${error instanceof Error ? error.message.slice(0, 80) : ""}`); }
  }
}

// ---------- run ----------

if (!process.argv.includes("--judge")) {
  const ids = process.env.VOID_EVAL_IDS?.split(",");
  await Promise.all(candidates.flatMap((model) => {
    const missing = conversations.filter(({ id }) => (!ids || ids.includes(id)) && !answers.some((answer) => answer.model === model && answer.id === id));
    return [0, 1].map((lane) => answerLane(model, missing.filter((_, index) => index % 2 === lane)));
  }).map((lane) => lane.catch((error: unknown) => {
    console.log(`eval: ${error instanceof Error ? error.message.slice(0, 160) : "falhou"}`); })));
}
if (!process.argv.includes("--answers")) {
  await Promise.all(judges.map(async (judge) => {
    // The conversations most candidates answered go first: they are the fairest comparison if the money ends.
    const answered = (index: number) => answers.filter(({ id }) => id === conversations[index]!.id).length;
    const queue = conversations.map((_, index) => index).sort((a, b) => answered(b) - answered(a));
    await Promise.all([0, 1].map(async () => { for (let next = queue.shift(); next !== undefined; next = queue.shift()) await judgeOne(judge, next).catch((error: unknown) => {
      console.log(`${judge}: ${error instanceof Error ? error.message.slice(0, 160) : "falhou"}`); }); }));
  }));
}

const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN;
const total = (scores: Scores) => mean(criteria.map((name) => scores[name]));
const rows = candidates.map((model) => {
  const own = answers.filter((answer) => answer.model === model && answer.paidOnly);
  const notes = judged.filter((row) => row.model === model);
  const ms = own.flatMap((answer) => answer.ms).sort((a, b) => a - b);
  const first = own.flatMap((answer) => answer.first ?? []).filter(Number.isFinite).sort((a, b) => a - b);
  const turns = own.reduce((sum, { replies }) => sum + replies.length, 0);
  return { model, turns, score: mean(notes.map(({ scores }) => total(scores))), by: criteria.map((name) => mean(notes.map(({ scores }) => scores[name]))),
    judges: judges.map((judge) => mean(notes.filter((row) => row.judge === judge).map(({ scores }) => total(scores)))),
    first50: first[Math.floor(first.length / 2)] ?? NaN, first90: first[Math.floor(first.length * 0.9)] ?? NaN,
    p50: ms[Math.floor(ms.length / 2)] ?? NaN, p90: ms[Math.floor(ms.length * 0.9)] ?? NaN,
    usd: own.reduce((sum, { usd }) => sum + usd, 0) / turns, words: mean(own.flatMap(({ replies }) => replies.map((reply) => reply.split(/\s+/).length))) };
}).sort((a, b) => b.score - a.score);
const n = (value: number, digits = 1) => Number.isFinite(value) ? value.toFixed(digits).replace(".", ",") : "—";
console.log(`\n| Modelo | Preço (entrada/saída por 1M) | Nota | ${criteria.join(" | ")} | ${judges.map((judge) => judge.split("/")[1]).join(" | ")} | 1ª palavra p50 | p90 | Total p50 | p90 | Palavras | US$/turno | Turnos |`);
console.log("|" + " --- |".repeat(10 + criteria.length + judges.length));
for (const row of rows) console.log(`| ${row.model} | ${n(prices[modelOf(row.model)]!.prompt, 2)} / ${n(prices[modelOf(row.model)]!.completion, 2)} | **${n(row.score, 2)}** | ${row.by.map((value) => n(value)).join(" | ")} | ${
  row.judges.map((value) => n(value, 2)).join(" | ")} | ${n(row.first50 / 1000)} s | ${n(row.first90 / 1000)} s | ${n(row.p50 / 1000)} s | ${n(row.p90 / 1000)} s | ${n(row.words, 0)} | ${n(row.usd, 5)} | ${row.turns} |`);
console.log(`\nGasto do eval: US$ ${spent.toFixed(4)} de ${maxUsd}.`);
process.exit(0);

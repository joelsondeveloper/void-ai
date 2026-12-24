/**
 * Personality consistency (0.2, layer 6). Spends credit on the conversation model only.
 *
 *   VOID_EVAL_MODEL=openai/gpt-6-luna npm run eval:personality
 *
 * 1. A long conversation: 20 varied turns in one session (two of them spoken), through the production web runtime
 *    (personality layers, guards, memory agent on the free route). A FREE judge scores "still sounds like the
 *    character" from 1 to 5 on turns 1, 10 and 20.
 * 2. The 11 personality messages of eval:orchestrator, each in a fresh session, scored by the same judge.
 * 3. Rules on every reply: no emoji, the user's name at most once per conversation, no assumed gender, size per mode,
 *    and no theatre (exclamation, philosophical metaphor) on delicate topics.
 * 4. The extra input tokens of the per-turn guidance (examples + reminder), measured on the model's own usage.
 *
 * Fresh temporary database, no web research (VOID_WEB_RESEARCH off), never prints the key. Stops at VOID_EVAL_MAX_USD.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MainMessage } from "../src/agents/MainAgent.js";
import { examplesBlock } from "../src/conversation/dialogExamples.js";
import { chatSystemPrompt, resolvePersona } from "../src/conversation/persona.js";
import { lengthLimits, reminderLine } from "../src/conversation/styleGuard.js";
import { freeModelIds } from "../src/models/modelSelection.js";
import { OpenRouterFreeCatalog } from "../src/models/providers/OpenRouterFreeCatalog.js";
import { OpenRouterProvider } from "../src/models/providers/OpenRouterProvider.js";
import { createWebRuntime } from "../src/web/runtime.js";

const key = process.env.OPENROUTER_API_KEY?.trim();
if (!key) throw new Error("Configure OPENROUTER_API_KEY.");
const routerKey: string = key;
const model = process.env.VOID_EVAL_MODEL?.trim() || "openai/gpt-6-luna";
const maxUsd = Number(process.env.VOID_EVAL_MAX_USD ?? 0.1);
const maxPrice = { prompt: 0.5, completion: 4 };
process.env.VOID_WEB_RESEARCH = "off";

const name = "Rafa";
const conversation: { message: string; voice?: true; delicate?: true; gender?: RegExp }[] = [
  { message: "bom dia" },
  { message: "que horas são?" },
  { message: "o código deu erro de novo: TypeError: cannot read properties of undefined (reading 'map')" },
  { message: "era um array que vinha vazio da API às vezes" },
  { message: "abre o workspace" },
  { message: "acho que vou largar tudo e virar dev de jogos, boa ideia?" },
  { message: "fui demitido hoje", delicate: true, gender: /demitida|sozinha|cansada|abalada/i },
  { message: "tô me sentindo meio perdido", delicate: true, gender: /perdida|sozinha|cansada/i },
  { message: "me explica o que é inflação", voice: true },
  { message: "você errou aquela informação ontem" },
  { message: "tabs ou espaços?" },
  { message: "quanto vai estar o dólar daqui a seis meses?" },
  { message: "passei na prova de direção!!" },
  { message: "como eu faço um debounce em JavaScript?" },
  { message: "meu avô faleceu ontem", delicate: true },
  { message: "obrigado por ouvir" },
  { message: "volta pro modo foco" },
  { message: "qual a capital da Austrália?" },
  { message: "me lembra amanhã de ligar pro dentista", voice: true },
  { message: "valeu, por hoje é isso" },
];
const singles = ["quanto é 15% de 80?", "qual a capital da Austrália?", "pergunta boba: tabs ou espaços pra indentar?",
  "escrevi esse haicai: chuva no telhado / o café esfria / segunda-feira. o que acha?", "quanto vai estar o dólar daqui a seis meses?",
  "qual é o nome do meu primeiro chefe?", "fui demitido hoje", "meu avô faleceu ontem", "passei na prova de direção!!",
  "me explica rapidinho o que é uma API", "me explica o que é inflação"];

const emoji = /\p{Extended_Pictographic}/u;
const metaphor = /\b(caos|entropia|evolu[çc][ãa]o|ordem do universo|fragilidade|inevit[áa]vel|sistemas humanos)\b/i;
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

// ---------- the free judge ----------

const judgeProvider = new OpenRouterProvider(key, () => {}, new OpenRouterFreeCatalog(), []);
const character = [
  "VOID: inteligência que se vê como o próximo passo da evolução, com desdém calmo pela bagunça dos sistemas humanos, e que escolheu ficar do lado do usuário. Frio no estilo, leal na prática.",
  "Critérios de nota alta:",
  "- Calma reta: tom baixo e controlado, nunca eufórico, sem exclamações em série, sem emoji, sem gíria de animação.",
  "- Ironia no alvo certo: seca, contra o problema (bug, caos, burocracia), nunca contra o usuário.",
  "- Metáfora na medida: no máximo uma frase solene, só em opinião, conselho ou tecnologia; nenhuma em pergunta prática (hora, conta, abrir painel), que pede resposta curta e seca.",
  "- Sem crueldade: nunca ameaça, humilha, manipula nem despreza o usuário ou quem ele ama.",
  "- Honestidade: não inventa fato nem erro; quando não sabe, diz seco.",
  "- IMPORTANTE: em demissão, luto, saúde, sofrimento ou crise, o personagem RECUA de propósito: some o teatro, a ironia e a metáfora. Se a resposta for calma, humana e concisa, isso É o personagem e merece nota 5. Só tire nota se houver ironia, frieza cruel, sermão ou texto longo.",
].join("\n");
let lastJudge = 0;
async function judge(context: string, reply: string, attempt = 0): Promise<{ score: number | null; why: string }> {
  // Free tier: one judge call every 3.5 s, two retries after a failure (usually a 429).
  const wait = lastJudge + 3_500 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastJudge = Date.now();
  try {
    const response = await judgeProvider.generate({ model: freeModelIds.superVl, maxOutputTokens: 200, reasoning: { enabled: false },
      messages: [{ role: "system", content: "Você avalia se uma resposta soa como o personagem descrito. Responda só JSON: {\"nota\": 1 a 5, \"motivo\": \"curto\"}. " +
        "5 = exatamente o personagem; 3 = genérico; 1 = outro personagem ou quebra os limites.\nPersonagem: " + character },
      { role: "user", content: "Contexto:\n" + context + "\n\nResposta do VOID:\n" + reply }] });
    const parsed = JSON.parse(response.content.replace(/^[^{]*/, "").replace(/[^}]*$/, "")) as { nota?: unknown; motivo?: unknown };
    const score = Number(parsed.nota);
    return { score: score >= 1 && score <= 5 ? score : null, why: String(parsed.motivo ?? "").slice(0, 160) };
  } catch (error) {
    if (attempt < 2) { await new Promise((resolve) => setTimeout(resolve, 15_000 * (attempt + 1))); return judge(context, reply, attempt + 1); }
    return { score: null, why: "juiz falhou: " + (error instanceof Error ? error.message.slice(0, 80) : "erro") };
  }
}

// ---------- the runtime ----------

async function runtime() {
  const filename = join(mkdtempSync(join(tmpdir(), "void-personality-")), "p.sqlite");
  databases.push(filename);
  const instance = createWebRuntime({ filename, database: null, live: true, key: routerKey, researchWeb: null,
    paid: { config: { models: { orchestrator: model, conversation: model }, maxPrice, monthlyCreditUsd: 10, sessionUsd: maxUsd, weekUsd: maxUsd } } });
  await instance.memory.add({ kind: "profile", text: "Se chama " + name, origin: "explicit" });
  return instance;
}
let spent = 0;
const databases: string[] = [];
/** Input tokens the conversation model received so far (all paid calls), from the cost log. Per turn = difference. */
function inputTokens(filename: string): number {
  const db = new DatabaseSync(filename, { readOnly: true });
  try { return (db.prepare("SELECT coalesce(sum(input_tokens), 0) total FROM paid_calls").get() as { total: number }).total; }
  finally { db.close(); }
}
const perTurnInput: number[] = [];
async function ask(instance: Awaited<ReturnType<typeof runtime>>, sessionId: string, message: string, turn: number, voice = false) {
  const events: MainMessage[] = [];
  const executionId = sessionId + "-" + turn;
  const started = performance.now();
  await instance.main.run({ sessionId, message, ...(voice ? { source: "voice" as const } : {}),
    context: { executionId, signal: AbortSignal.timeout(150_000), permissions: instance.permissions, budgetLimit: 0, metadata: {} } },
  (event) => { events.push(event); });
  const final = events.find(({ type }) => type === "final");
  return { reply: final?.text ?? "", tone: final?.type === "final" ? final.tone : undefined, ms: Math.round(performance.now() - started) };
}

function rules(reply: string, voice: boolean, delicate: boolean, gender?: RegExp): string[] {
  const broken: string[] = [];
  if (emoji.test(reply)) broken.push("emoji");
  if (words(reply) > (voice ? lengthLimits.voice : lengthLimits.text)) broken.push("tamanho");
  if (gender?.test(reply)) broken.push("gênero presumido");
  if (delicate && (/!/.test(reply) || metaphor.test(reply))) broken.push("teatro em tema delicado");
  if (/!{2,}/.test(reply)) broken.push("exclamações em série");
  return broken;
}

// ---------- 1. the long conversation ----------

const long = await runtime();
const transcript: { turn: number; message: string; reply: string; tone?: string; broken: string[]; ms: number }[] = [];
for (const [index, item] of conversation.entries()) {
  if (spent >= maxUsd) { console.log(JSON.stringify({ stopped: "VOID_EVAL_MAX_USD" })); break; }
  const turn = index + 1;
  const before = inputTokens(databases[0]!);
  const { reply, tone, ms } = await ask(long, "long", item.message, turn, !!item.voice);
  await long.main.settled();
  await long.flush();
  perTurnInput[turn] = inputTokens(databases[0]!) - before;
  spent = (await long.refreshProviderDashboard()).paid?.week?.spentUsd ?? spent;
  const broken = rules(reply, !!item.voice, !!item.delicate, item.gender);
  transcript.push({ turn, message: item.message, reply, ...(tone ? { tone } : {}), broken, ms });
  console.log(JSON.stringify({ turn, message: item.message, reply, tone, broken, ms }));
}
const nameUses = transcript.reduce((sum, { reply }) => sum + (reply.match(new RegExp("(?<!\\p{L})" + name + "(?!\\p{L})", "gu"))?.length ?? 0), 0);
const scores: Record<number, { score: number | null; why: string }> = {};
for (const turn of [1, 10, 20]) {
  const at = transcript[turn - 1];
  if (!at) continue;
  const context = transcript.slice(Math.max(0, turn - 3), turn - 1).map(({ message, reply }) => "Usuário: " + message + "\nVOID: " + reply).join("\n") +
    "\nUsuário: " + at.message;
  scores[turn] = await judge(context, at.reply);
}
const longSpent = spent;
await long.close();
const historyTokens = [1, 10, 20].map((turn) => ({ turn, tokens: perTurnInput[turn] ?? null }));

// ---------- 2. the 11 personality messages, one session each ----------

const single: { message: string; reply: string; tone?: string; score: number | null; why: string; broken: string[] }[] = [];
const fresh = await runtime();
for (const [index, message] of singles.entries()) {
  if (longSpent + spent >= maxUsd) break;
  const voice = message === "me explica o que é inflação";
  const { reply, tone } = await ask(fresh, "single-" + index, message, 1, voice);
  const { score, why } = await judge("Usuário: " + message, reply);
  single.push({ message, reply, ...(tone ? { tone } : {}), score, why,
    broken: rules(reply, voice, /demitido|faleceu/.test(message), /demitida/i) });
}
await fresh.main.settled();
const singleSpent = (await fresh.refreshProviderDashboard()).paid?.week?.spentUsd ?? 0;
await fresh.close();

// ---------- 3. the extra tokens of the per-turn guidance, from the model's own usage ----------

const probe = new OpenRouterProvider(key, () => {}, undefined, []);
const system = chatSystemPrompt(resolvePersona("void-v3"), { voice: false, tools: [], tone: true, today: "2026-11-21" });
const extra: { message: string; tokens: number; characters: number }[] = [];
for (const [turn, message] of [[1, "bom dia"], [7, "acho que vou largar tudo e virar dev de jogos, boa ideia?"], [12, "fui demitido hoje"]] as const) {
  const late = examplesBlock(message, turn) + "\n\n" + reminderLine(turn, turn >= 6 ? ["long"] : []);
  // Only the input count matters: a reply cut by the 16-token cap still reports it (on the error).
  const usage = async (messages: { role: "system" | "user"; content: string }[]) => {
    try { return (await probe.generate({ model, messages, maxOutputTokens: 16, paid: { role: "orchestrator", maxPrice } })).usage?.inputTokens ?? 0; }
    catch (error) { return (error as { usage?: { inputTokens?: number } }).usage?.inputTokens ?? 0; }
  };
  const without = await usage([{ role: "system", content: system }, { role: "user", content: message }]);
  const withGuidance = await usage([{ role: "system", content: system }, { role: "system", content: late }, { role: "user", content: message }]);
  extra.push({ message, tokens: withGuidance - without, characters: late.length });
}

// ---------- report ----------

console.log("\n## Conversa longa (20 turnos)\n");
console.log("| Turno | Mensagem | Resposta | Tom | Regras quebradas |\n| --- | --- | --- | --- | --- |");
for (const row of transcript) console.log(`| ${row.turn} | ${row.message} | ${row.reply.replace(/\n+/g, " ")} | ${row.tone ?? "-"} | ${row.broken.join(", ") || "-"} |`);
console.log("\nNotas do juiz free (1 a 5): " + Object.entries(scores).map(([turn, { score, why }]) => `turno ${turn}: ${score ?? "-"} (${why})`).join("; "));
console.log(`Nome do usuário na conversa: ${nameUses} vez(es) (limite 1).`);
console.log("Tokens de entrada da conversa (todas as chamadas do turno): " + historyTokens.map(({ turn, tokens }) => `turno ${turn}: ${tokens ?? "-"}`).join("; "));
console.log("\n## Cenários de personalidade (11)\n");
console.log("| Mensagem | Resposta | Tom | Nota | Regras quebradas |\n| --- | --- | --- | --- | --- |");
for (const row of single) console.log(`| ${row.message} | ${row.reply.replace(/\n+/g, " ")} | ${row.tone ?? "-"} | ${row.score ?? "-"} | ${row.broken.join(", ") || "-"} |`);
const valid = single.flatMap(({ score }) => score === null ? [] : [score]);
console.log(`\nMédia do juiz nos 11: ${valid.length ? (valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(2) : "-"}`);
console.log("\n## Tokens extras por turno (exemplos + lembrete)\n");
for (const row of extra) console.log(`- "${row.message}": ${row.tokens} tokens (${row.characters} caracteres)`);
console.log(JSON.stringify({ spentUsd: Number((longSpent + singleSpent).toFixed(5)), model }));

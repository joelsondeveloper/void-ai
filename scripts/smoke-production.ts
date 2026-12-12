/**
 * The smoke test of a deployment, from outside: `npm run smoke:production -- https://seu-void.vercel.app`.
 *
 * Asks for the password and the cron secret without showing them (or reads VOID_SMOKE_PASSWORD and CRON_SECRET).
 * Writes in its own sessions and deletes them at the end, with the memory and research it created. It never prints a
 * reply, a memory or a secret. Production turns use the paid models, and the voice step spends a few ElevenLabs
 * characters. With --preview it expects what a preview must be: no paid models and no ElevenLabs.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { PaidUsage } from "../src/web/provider-contracts.js";
import type { Session, Snapshot, Turn } from "../src/web/contracts.js";
import { hidden } from "./support/prompt.js";

const args = process.argv.slice(2);
const preview = args.includes("--preview");
const address = args.find((value) => !value.startsWith("--")) ?? process.env.VOID_SMOKE_URL ?? "";
if (!/^https?:\/\//.test(address)) {
  console.error("Uso: npm run smoke:production -- https://endereco-do-void [--preview]");
  process.exit(2);
}
const base = new URL(address).origin;

async function secret(name: string, prompt: string): Promise<string> {
  const value = process.env[name] ?? (process.stdin.isTTY ? await hidden(prompt) : "");
  if (!value) { console.error(`Informe ${name}.`); process.exit(2); }
  return value;
}

let cookie = "";
function send(path: string, method = "GET", payload?: object, headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method, signal: AbortSignal.timeout(300_000),
    headers: { ...(cookie ? { cookie } : {}), ...(method === "GET" ? {} : { origin: base }),
      ...(payload ? { "content-type": "application/json" } : {}), ...headers },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
}

/** A request that has to succeed. The error names the status and the API's code, never the body. */
async function must<T>(path: string, method = "GET", payload?: object): Promise<T> {
  const response = await send(path, method, payload);
  const data = await response.json().catch(() => null) as T & { error?: { code?: string } };
  if (!response.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")}: HTTP ${response.status} ${data?.error?.code ?? ""}`);
  return data;
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const seconds = (ms: number) => (ms / 1000).toFixed(1) + " s";

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, limitMs: number, message: string): Promise<T> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    expect(Date.now() < deadline, message);
    await wait(1_000);
  }
}

const sessions: string[] = [];
async function newSession() {
  const { id } = await must<Session>("/api/sessions", "POST", {});
  sessions.push(id);
  return id;
}

interface Answer { snapshot: Snapshot; turn: Turn; firstMs: number; totalMs: number }

/** Sends a message and waits for its answer. firstMs: until the first text of the reply could be read. */
async function ask(session: string, message: string): Promise<Answer> {
  const id = randomUUID(), started = Date.now();
  await must(`/api/sessions/${session}/messages`, "POST", { id, message, effort: "auto" });
  let firstMs = 0;
  const snapshot = await until(() => must<Snapshot>("/api/sessions/" + session), (state) => {
    const turn = state.turns.find((item) => item.id === id);
    if (!firstMs && (state.active?.draft || turn?.response)) firstMs = Date.now() - started;
    return !state.active && !!turn && (turn.response !== null || !!turn.failure);
  }, 290_000, "o turno não terminou em 290 s");
  const turn = snapshot.turns.find((item) => item.id === id)!;
  expect(!turn.failure, "o turno falhou: " + turn.failure);
  const waiting = snapshot.executions.find((run) => run.id === turn.executionId && run.status !== "completed");
  expect(!waiting, "a execução ficou " + waiting?.status);
  const totalMs = Date.now() - started;
  return { snapshot, turn, firstMs: firstMs || totalMs, totalMs };
}

interface Memories { records: { id: string; kind: string; text: string; sessionId?: string }[] }
const memories = () => must<Memories>("/api/memory");

/** Something worth knowing that is not a failure (a provider out of credits, say). */
class Warning extends Error {}

const results: { name: string; ok: boolean; detail: string; warning?: boolean }[] = [];
async function step(name: string, run: () => Promise<string>) {
  try {
    const detail = await run();
    results.push({ name, ok: true, detail });
    console.log(`ok     ${name}${detail ? " · " + detail : ""}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "erro desconhecido";
    if (error instanceof Warning) {
      results.push({ name, ok: true, detail, warning: true });
      console.log(`AVISO  ${name} · ${detail}`);
      return;
    }
    results.push({ name, ok: false, detail });
    console.log(`FALHA  ${name} · ${detail}`);
  }
}

const password = await secret("VOID_SMOKE_PASSWORD", "Senha do VOID: ");
// The host trims this variable; a pasted value may carry a space or a line break the screen never shows.
const cronSecret = (await secret("CRON_SECRET", "CRON_SECRET: ")).trim();
console.log(`Smoke de ${base}${preview ? " (preview)" : ""}`);

await step("health", async () => {
  const times: number[] = [];
  let body: { ok?: boolean; mode?: string; storage?: string } = {};
  for (let n = 0; n < 2; n++) {
    const started = Date.now();
    body = await must("/api/health");
    times.push(Date.now() - started);
  }
  expect(body.ok === true, "health sem ok");
  return `${body.mode}, ${body.storage} · primeira resposta ${seconds(times[0]!)}, seguinte ${seconds(times[1]!)}`;
});

await step("login", async () => {
  expect((await send("/api/sessions")).status === 401, "sem sessão deveria responder 401");
  const response = await send("/api/auth/login", "POST", { password });
  expect(response.ok, "login recusado: HTTP " + response.status);
  cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  expect(cookie, "login sem cookie");
  return "401 sem sessão, cookie recebido";
});

if (!cookie) process.exit(1);
const codeword = "zimbro-" + randomBytes(3).toString("hex");
const researches = new Set<string>();
let before = new Set<string>();
let sessionsBefore = new Set<string>();
let researchBefore = new Set<string>();
const listSessions = async () => (await must<{ id: string }[]>("/api/sessions")).map(({ id }) => id);
const listResearch = async () => (await must<{ notes: { id: string }[] }>("/api/research")).notes.map(({ id }) => id);

try {
  before = new Set((await memories()).records.map(({ id }) => id));
  sessionsBefore = new Set(await listSessions());
  researchBefore = new Set(await listResearch());
  const main = await newSession();

  await step("turno de texto", async () => {
    const first = await ask(main, "Responda em uma frase curta: quanto é sete vezes oito?");
    expect(/56|cinquenta e seis/i.test(first.turn.response ?? ""), "resposta inesperada");
    const second = await ask(main, "E oito vezes nove? Uma frase curta.");
    return `primeiro texto ${seconds(first.firstMs)} (total ${seconds(first.totalMs)}), seguinte ${seconds(second.firstMs)} (total ${seconds(second.totalMs)})`;
  });

  await step("pesquisa com fontes", async () => {
    const answer = await ask(await newSession(), "Pesquise na web qual é a versão LTS atual do Node.js e cite as fontes.");
    expect(answer.turn.research, "o turno não guardou uma pesquisa");
    researches.add(answer.turn.research);
    const { note } = await must<{ note: { sources: unknown[] } }>("/api/research/" + answer.turn.research);
    expect(note.sources.length > 0, "pesquisa sem fontes");
    return `${note.sources.length} fonte(s), ${seconds(answer.totalMs)}`;
  });

  await step("memória: gravar", async () => {
    await ask(main, `Lembre que o codinome do meu teste de fumaça é ${codeword}.`);
    await until(memories, ({ records }) => records.some(({ text }) => text.includes(codeword)), 60_000, "a memória não gravou");
    return "";
  });

  await step("memória: lembrar em sessão nova", async () => {
    const answer = await ask(await newSession(), "Qual é o codinome do meu teste de fumaça?");
    expect(answer.turn.response?.toLowerCase().includes(codeword), "a resposta não trouxe o codinome");
    return "";
  });

  await step("memória: esquecer", async () => {
    const session = await newSession();
    await ask(session, "Esqueça o codinome do meu teste de fumaça.");
    await until(memories, 
      ({ records }) => !records.some(({ kind, text }) => kind !== "summary" && text.includes(codeword)), 60_000, "o codinome continua na memória");
    return "";
  });

  await step("workspace", async () => {
    const answer = await ask(await newSession(), "Abra o workspace.");
    const action = answer.snapshot.ui?.action;
    expect(action?.type === "switch_mode" && action.mode === "workspace", "nenhuma ação de workspace");
    return seconds(answer.totalMs);
  });

  await step("voz", async () => {
    const response = await send("/api/voice/sample", "POST", {});
    if (preview) {
      expect(response.status === 503, "um preview não deveria sintetizar voz: HTTP " + response.status);
      return "desligada no preview";
    }
    let code = "";
    if (!response.ok) code = (await response.json().catch(() => null) as { error?: { code?: string } } | null)?.error?.code ?? "";
    // A limit on the voice (the provider's credits or rate, or the daily cap here) is the route doing its job.
    if (response.status === 429 && ["voice_quota", "voice_rate_limit", "voice_usage_limit"].includes(code)) {
      throw new Warning(`a voz está limitada (${code}): a rota respondeu como deveria`);
    }
    expect(response.ok && response.headers.get("content-type") === "audio/mpeg", `HTTP ${response.status} ${code}`.trim());
    const bytes = (await response.arrayBuffer()).byteLength;
    expect(bytes > 0, "áudio vazio");
    return `${Math.round(bytes / 1024)} KB de áudio`;
  });

  await step("painel Uso", async () => {
    const { paid } = await must<{ paid?: PaidUsage | null }>("/api/provider-usage", "POST", {});
    if (preview) {
      expect(!paid, "um preview não deveria ter modelos pagos");
      return "sem modelos pagos no preview";
    }
    expect(paid, "modelos pagos desligados");
    expect(paid.session && paid.week, "sessão ou semana sem janela aberta");
    return "sessão e semana presentes";
  });

  await step("cron", async () => {
    expect((await send("/api/cron/purge")).status === 401, "sem segredo deveria responder 401");
    const response = await send("/api/cron/purge", "GET", undefined, { authorization: "Bearer " + cronSecret });
    expect(response.ok, `com o segredo (${cronSecret.length} caracteres): HTTP ${response.status}`);
    return "401 sem segredo, 200 com ele";
  });
} finally {
  await step("limpeza", async () => {
    // Only what this run made: records of its sessions, or carrying its codeword.
    const mine = async () => (await memories()).records.filter(({ id, text, sessionId }) =>
      !before.has(id) && (text.includes(codeword) || (sessionId !== undefined && sessions.includes(sessionId))));
    let deleted = 0;
    for (const { id } of await mine()) { await must("/api/memory/" + id, "DELETE"); deleted++; }
    for (const id of researches) await must("/api/research/" + id, "DELETE");
    for (const id of sessions) await must("/api/sessions/" + id, "DELETE", { confirm: "apagar-sessao" });
    // The memory capture of a turn runs after its answer: wait for a late record, then sweep again.
    await wait(10_000);
    for (const { id } of await mine()) { await must("/api/memory/" + id, "DELETE"); deleted++; }
    // Proof: what exists now is what existed before the run.
    const extra = {
      memórias: (await memories()).records.filter(({ id }) => !before.has(id)).length,
      sessões: (await listSessions()).filter((id) => !sessionsBefore.has(id)).length,
      pesquisas: (await listResearch()).filter((id) => !researchBefore.has(id)).length,
    };
    expect(!extra.memórias && !extra.sessões && !extra.pesquisas,
      `sobrou: ${extra.memórias} memória(s), ${extra.sessões} sessão(ões), ${extra.pesquisas} pesquisa(s)`);
    await must("/api/auth/logout", "POST", {});
    expect((await send("/api/sessions")).status === 401, "o cookie ainda vale depois de sair");
    return `${sessions.length} sessões, ${deleted} memória(s) e ${researches.size} pesquisa(s) apagadas; banco conferido (sobra 0 de cada); saiu`;
  });
}

const failed = results.filter(({ ok }) => !ok).length;
const warned = results.filter(({ warning }) => warning).length;
console.log(failed ? `${failed} passo(s) com falha.` : warned ? `Tudo certo, com ${warned} aviso(s).` : "Tudo certo.");
process.exitCode = failed ? 1 : 0;

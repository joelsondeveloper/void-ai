import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Readable } from "node:stream";
import type { MainMessageSink } from "../agents/MainAgent.js";
import { isMemoryId, memoryLimits } from "../conversation/MemoryStore.js";
import { isNoteId } from "../research/ResearchVault.js";
import { isTone } from "../conversation/tone.js";
import type { ExecutionCheckpoint } from "../governance/checkpoint.js";
import { positiveInteger, safetyCaps, validateLimits } from "../governance/effort.js";
import { failureCategories, isOutputLimit, type ExecutionFailure, type FailureCategory } from "../types/failure.js";
import { efforts, isFailureDetail, type FailureDetail, type ActionName, type Effort, type Execution, type Extension, type Notice, type Snapshot } from "./contracts.js";
import { previewDocument } from "./component-preview.js";
import type { WebRuntime } from "./runtime.js";
import { VoiceError, type VoiceAudio, type VoiceService } from "./voice.js";
import { finalReply, speakableText, voiceParts, voiceScript } from "./voice-text.js";

/** What the voice panel's "ouvir exemplo" speaks. Fixed text: the cache makes repeated tests free. */
export const voiceSample = "Olá, eu sou o VOID. É assim que eu vou ler as respostas para você.";

/** Streams audio as it arrives, with backpressure. Errors after the headers close the connection. True when sent to the end. */
async function sendAudio(response: Response, audio: VoiceAudio, headers: Record<string, string>, signal: AbortSignal) {
  const iterator = audio.chunks[Symbol.asyncIterator]();
  // An abort lets go of the audio at once, also while a chunk is still being awaited: the reservation is free then.
  const letGo = () => void iterator.return?.();
  signal.addEventListener("abort", letGo, { once: true });
  let sent = false;
  try {
    response.writeHead(200, { "Content-Type": "audio/mpeg", ...headers, ...(audio.cached ? { "X-Voice-Cache": "hit" } : {}) });
    for (;;) {
      if (signal.aborted || response.destroyed) break;
      const next = await iterator.next();
      if (next.done) break;
      if (response.write(next.value) === false) {
        await new Promise<void>((resolve) => { response.once("drain", resolve); response.once("close", resolve); });
      }
    }
    if (!response.destroyed && !signal.aborted) { response.end(); sent = true; }
    else if (!response.destroyed) response.end();
  } catch {
    response.destroy();
  } finally {
    signal.removeEventListener("abort", letGo);
    await iterator.return?.();
  }
  return sent;
}

type Request = Pick<IncomingMessage, "url" | "method" | "headers"> & Pick<Readable, "iterator" | "resume">;
interface Response {
  readonly headersSent: boolean;
  readonly destroyed: boolean;
  readonly writableLength: number;
  setHeader(name: string, value: string): unknown;
  writeHead(status: number, headers: Record<string, string>): unknown;
  /** false asks the caller to wait for "drain" (Node backpressure). */
  write(chunk: string | Uint8Array): unknown;
  end(chunk?: string | Uint8Array): unknown;
  once(event: "close" | "drain", listener: () => void): unknown;
  destroy(): unknown;
}
const sessionPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const activeStates = ["running", "pausing"];
const terminal = ["completed", "failed", "cancelled"];
const extensionKeys = { calls: "calls", steps: "steps", time: "timeMs", tokens: "outputTokens" } as const;
const actionNames = ["pause", "cancel", "resume", "approve"] as const;
/** Body required by DELETE /api/memory, so that erasing everything is never a side effect of a stray request. */
export const clearMemoryConfirmation = "apagar-tudo";
/** Body required by DELETE /api/research, for the same reason. */
export const clearResearchConfirmation = "apagar-tudo";

function allowedExtension(reason: ExecutionCheckpoint["pauseReason"]): keyof Extension | null {
  switch (reason) {
    case "calls": case "steps": case "time": case "tokens": return extensionKeys[reason];
    default: return null;
  }
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

function invalid(message = "Dados da solicitação inválidos."): never { throw new HttpError(400, "invalid_input", message); }
function missing(): never { throw new HttpError(404, "not_found", "Sessão ou execução não encontrada."); }
function conflict(message: string): never { throw new HttpError(409, "conflict", message); }

function json(response: Response, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function effort(value: unknown): Effort {
  return efforts.find((level) => level === value) ?? invalid("Nível de esforço inválido.");
}
function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

async function body(request: Request, limit = 128_000) {
  if (request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") invalid("Envie JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) {
      request.resume();
      throw new HttpError(413, "too_large", "Solicitação muito grande.");
    }
    chunks.push(bytes);
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { invalid("JSON inválido."); }
  if (!isRecord(value)) invalid();
  return value;
}

function publicDetail(failure: ExecutionFailure | undefined): FailureDetail | undefined {
  if (failure?.code === "context_length_exceeded") return "context_limit";
  if (failure?.category === "invalid_response" && isFailureDetail(failure.code) &&
      (failure.code.startsWith("decision_") || failure.code === "plan_invalid")) return failure.code;
  if (failure?.category === "incomplete") {
    if (isOutputLimit(failure)) return "output_limit";
    if (failure.finishReason === "content_filter" || failure.finishReason === "tool_calls") return failure.finishReason;
  }
  if (failure && (failure.category === "http" || failure.category === "api") &&
      (failure.httpStatus === 404 || failure.code === "provider_unavailable" || failure.code === "not_found")) {
    return "model_unavailable";
  }
}
function project(checkpoint: ExecutionCheckpoint, active: boolean): Execution {
  const recovered = !active && activeStates.includes(checkpoint.status);
  const status = recovered ? "paused" : checkpoint.status;
  const reason = recovered ? "recovery" : checkpoint.pauseReason ?? null;
  const extension = status === "awaiting_approval" ? allowedExtension(checkpoint.pauseReason) : null;
  const actions: ActionName[] = [];
  if (!terminal.includes(status)) {
    actions.push("cancel");
    if (active && status === "running") actions.push("pause");
    if (!active && (status === "paused" || status === "pending")) actions.push("resume");
    if (!active && extension) actions.push("approve");
  }
  const states = new Map(checkpoint.steps.map((step) => [step.stepId, step]));
  return {
    id: checkpoint.id, createdAt: checkpoint.createdAt, updatedAt: checkpoint.updatedAt,
    revision: createHash("sha256").update(JSON.stringify(checkpoint)).digest("hex"),
    status, effort: checkpoint.effort, reason, extension, actions, limits: checkpoint.limits,
    usage: { calls: checkpoint.usage.callsStarted, steps: checkpoint.usage.stepsStarted,
      elapsedMs: checkpoint.usage.elapsedMs, outputTokens: checkpoint.usage.outputTokens },
    steps: checkpoint.plan.map(({ id, agentId, objective, dependsOn }) => {
      const step = states.get(id);
      const interrupted = recovered && step?.status === "running";
      const detail = publicDetail(step?.failure);
      return { id, agentId, objective, dependsOn, status: interrupted ? "failed" : step?.status ?? "pending",
        output: step?.output ?? null, failure: interrupted ? "interrupted" : step?.failure?.category ?? null,
        ...(detail ? { failureDetail: detail } : {}),
        startedAt: step?.startedAt ?? null, finishedAt: step?.finishedAt ?? null };
    }),
    routes: checkpoint.modelRoutes ?? null, served: checkpoint.servedModels ?? [],
  };
}

type Job = { turnId: string; executionId: string | null; controller: AbortController; request?: string; draft?: string; speech?: string };

/**
 * `voiceLog`: VOID_DEBUG_VOICE=1, one line per voice request in the server terminal (turn, part, HTTP status, error
 * code, cache, time to the first byte). Never the text being spoken, never the key.
 */
export function createWebApi(runtime: WebRuntime, port: () => number, voice: VoiceService | undefined = runtime.voice,
  voiceLog: ((line: string) => void) | undefined = runtime.voiceDebug ? (line) => console.log(line) : undefined) {
  const { main, conversations, memory, ui, research } = runtime;
  const jobs = new Map<string, Job>();
  // ElevenLabs request ids of the parts already spoken, per turn, for stitching the next part. Small and in memory.
  const stitches = new Map<string, (string | null)[]>();
  const stitchesFor = (key: string) => {
    let ids = stitches.get(key);
    if (!ids) {
      ids = [];
      stitches.set(key, ids);
      for (const oldest of stitches.keys()) { if (stitches.size <= 64) break; stitches.delete(oldest); }
    }
    return ids;
  };
  // ElevenLabs takes one synthesis at a time (VoiceCaps.concurrent). The browser asks for the next part as soon as it
  // cuts the current one (the final reply after the sentence spoken ahead, Reproduzir): the newer request supersedes
  // the one still streaming and waits for its reservation to close, instead of being refused as voice_usage_limit.
  let speaking: { abort: AbortController; done: Promise<void> } | undefined;
  async function exclusiveVoice(abort: AbortController, run: () => Promise<void>) {
    const previous = speaking;
    let release!: () => void;
    const entry = { abort, done: new Promise<void>((resolve) => { release = resolve; }) };
    speaking = entry;
    try {
      if (previous) {
        previous.abort.abort();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([previous.done, new Promise<void>((resolve) => { timer = setTimeout(resolve, 2_000); })]);
        clearTimeout(timer);
      }
      await run();
    } finally {
      release();
      if (speaking === entry) speaking = undefined;
    }
  }
  /**
   * Runs one voice request and, with VOID_DEBUG_VOICE=1, logs its outcome. `heard(cached)`: the provider's first chunk
   * arrived; `heard(cached, sent)`: the audio was sent to the end (or cut).
   */
  async function logVoice(turn: string, entry: { part: string; ahead: boolean },
    run: (heard: (cached: boolean, sent?: boolean) => void) => Promise<void>) {
    if (!voiceLog) { await run(() => {}); return; }
    const startedAt = performance.now();
    let first: { cached: boolean; ms: number; sent?: boolean } | undefined;
    const line = (outcome: string) => voiceLog(`VOID [voz] turno=${turn} parte=${entry.part}${entry.ahead ? " antecipada" : ""} ${outcome}`);
    try {
      await run((cached, sent) => {
        if (!first) first = { cached, ms: Math.round(performance.now() - startedAt) };
        if (sent !== undefined) first.sent = sent;
      });
      if (first) line(`http=${first.sent === false ? "abortado" : 200} cache=${first.cached ? "hit" : "miss"} 1º byte=${first.ms} ms`);
      else line("http=abortado");
    } catch (error) {
      const known = error instanceof HttpError || error instanceof VoiceError;
      line(`http=${known ? error.status : 500} erro=${known ? error.code : "internal_error"}`);
      throw error;
    }
  }
  const subscribers = new Map<string, Set<Response>>();
  const notices = new Map<string, Notice[]>();
  let sequence = 0;
  const epoch = randomUUID();
  const eventId = () => epoch + ":" + ++sequence;

  async function execution(sessionId: string, id: string): Promise<Execution | undefined> {
    if (!await conversations.find(sessionId, id)) return;
    const running = () => jobs.get(sessionId)?.executionId === id;
    try {
      const before = running();
      const { checkpoint } = await main.partial(sessionId, id);
      return project(checkpoint, before || running());
    } catch { return undefined; }
  }

  /** Reading takes several queries. If the session's job started or ended meanwhile, it reads again. */
  async function snapshot(sessionId: string, attempt = 0): Promise<Snapshot> {
    const before = jobs.get(sessionId);
    const executions: Execution[] = [];
    const turns = [];
    for (const row of await conversations.turns(sessionId)) {
      const id = asString(row.id), request = asString(row.request);
      if (!id || request === null) continue;
      const executionId = asString(row.execution_id), response = asString(row.response);
      const run = executionId ? await execution(sessionId, executionId) : undefined;
      if (run) executions.push(run);
      const interrupted = !run && response === null && before?.turnId !== id && jobs.get(sessionId)?.turnId !== id;
      const [savedCategory, detail] = asString(row.failure)?.split(":") ?? [];
      const failure = failureCategories.find((category) => category === savedCategory) ?? (interrupted ? "interrupted" : null);
      const introduction = asString(row.introduction);
      turns.push({ id, request, response, executionId, failure, model: asString(row.model),
        ...(row.ui === 1 ? { ui: true as const } : {}),
        ...(isTone(row.tone) ? { tone: row.tone } : {}),
        ...(introduction ? { introduction } : {}),
        ...(isFailureDetail(detail) ? { failureDetail: detail } : {}) });
    }
    const researchTurns = await research.turnNotes(sessionId);
    for (const turn of turns) {
      const note = researchTurns.get(turn.id);
      if (note) Object.assign(turn, { research: note });
    }
    const active = jobs.get(sessionId);
    if (active !== before && attempt < 2) return snapshot(sessionId, attempt + 1);
    const uiEvent = ui.latest(sessionId);
    return { sessionId, turns, executions, ...(uiEvent ? { ui: uiEvent } : {}), notices: notices.get(sessionId) ?? [],
      active: active ? { turnId: active.turnId, executionId: active.executionId, ...(active.draft ? { draft: active.draft } : {}),
        ...(active.speech ? { speech: active.speech } : {}) } : null };
  }

  function writeEvent(response: Response, id: string, current: Snapshot) {
    if (response.destroyed) return;
    if (response.writableLength > 512_000) { response.destroy(); return; }
    response.write("id: " + id + "\nevent: snapshot\ndata: " + JSON.stringify(current) + "\n\n");
  }

  // Snapshots of one session are read and sent one at a time, so a client never gets an older one after a newer one.
  const sending = new Map<string, Promise<void>>();
  function inOrder(sessionId: string, work: () => Promise<void>): Promise<void> {
    const next = (sending.get(sessionId) ?? Promise.resolve()).then(work);
    const tail = next.catch(() => {}).then(() => { if (sending.get(sessionId) === tail) sending.delete(sessionId); });
    sending.set(sessionId, tail);
    return next;
  }
  const waiting = new Set<string>();

  /** Changes that arrive while a snapshot is being read are covered by one more snapshot after it. */
  function notify(sessionId: string) {
    if (waiting.has(sessionId) || (!subscribers.get(sessionId)?.size && !sending.has(sessionId))) return;
    waiting.add(sessionId);
    void inOrder(sessionId, async () => {
      waiting.delete(sessionId);
      const listeners = subscribers.get(sessionId);
      if (!listeners?.size) return;
      const current = await snapshot(sessionId), id = eventId();
      for (const response of listeners) writeEvent(response, id, current);
    }).catch(() => { console.error("VOID web: falha ao atualizar a sessão."); });
  }

  function append(sessionId: string, entry: Omit<Notice, "id" | "at">) {
    notices.set(sessionId, [...(notices.get(sessionId) ?? []).slice(-79),
      { id: eventId(), at: new Date().toISOString(), ...entry }]);
  }

  function stream(sessionId: string, response: Response) {
    return inOrder(sessionId, async () => {
      const current = await snapshot(sessionId);
      if (response.destroyed) return;
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      });
      const listeners = subscribers.get(sessionId) ?? new Set<Response>();
      subscribers.set(sessionId, listeners);
      listeners.add(response);
      const heartbeat = setInterval(() => {
        if (response.writableLength > 512_000) response.destroy();
        else response.write(": heartbeat\n\n");
      }, 15_000);
      heartbeat.unref();
      response.once("close", () => {
        clearInterval(heartbeat);
        listeners.delete(response);
        if (!listeners.size) subscribers.delete(sessionId);
      });
      writeEvent(response, eventId(), current);
    });
  }

  /** Takes the session's single job slot. Synchronous, so two requests cannot both take it. */
  function reserve(sessionId: string, turnId: string, executionId: string | null, request?: string): Job {
    const job: Job = { turnId, executionId, controller: new AbortController(), ...(request === undefined ? {} : { request }) };
    jobs.set(sessionId, job);
    return job;
  }

  function start(sessionId: string, job: Job, run: (signal: AbortSignal, sink: MainMessageSink) => Promise<{ kind: string }>) {
    const { turnId } = job;
    let failing: Promise<void> = Promise.resolve();
    let reported = false;
    const fail = (category: FailureCategory, detail?: FailureDetail) => {
      failing = conversations.failTurn(sessionId, turnId, detail ? category + ":" + detail : category)
        .catch(() => { console.error("VOID web: falha ao registrar o estado da conversa."); });
    };
    const sink: MainMessageSink = (message) => {
      if (message.executionId) job.executionId = message.executionId;
      if (message.type === "ui") {
        ui.publish(sessionId, { turnId, action: message.action });
      } else if (message.type === "draft") {
        job.draft = message.text;
      } else if (message.type === "speech") {
        // Only the first one counts: the browser may already be speaking it.
        job.speech ??= message.text;
      } else if (message.type === "error") {
        delete job.draft;
        fail(message.failure.category, publicDetail(message.failure));
        reported = true;
        void failing.then(() => notify(sessionId));
        return;
      } else if (message.type !== "final") {
        append(sessionId, { turnId, type: message.type, text: message.text,
          ...(message.executionId ? { executionId: message.executionId } : {}),
          ...(message.type === "progress" && message.stepId ? { stepId: message.stepId } : {}),
          ...(message.type === "progress" && message.chatText ? { chatText: message.chatText } : {}),
          // Memory changes show up in the chat, under the turn that made them.
          ...(message.type === "memory" || message.type === "quota" ? { chatText: message.text } : {}) });
      }
      notify(sessionId);
    };
    void (async () => {
      try {
        notify(sessionId);
        const result = await run(job.controller.signal, sink);
        if (result.kind === "error" && !reported) fail("internal_error");
      } catch {
        fail("internal_error");
      } finally {
        await failing;
        jobs.delete(sessionId);
        notify(sessionId);
      }
    })();
  }

  const context = (sessionId: string, signal: AbortSignal) =>
    ({ executionId: sessionId, permissions: runtime.permissions, budgetLimit: 0, signal, metadata: {} });

  function checkAvailable(level: Effort) {
    const system = runtime.system(level);
    if (!system.available) throw new HttpError(503, "backend_unavailable", system.issue ?? "Backend indisponível.");
  }

  async function action(sessionId: string, id: string, payload: Record<string, unknown>) {
    const requested = actionNames.find((name) => name === payload.action) ?? invalid();
    if (typeof payload.revision !== "string" || !/^[0-9a-f]{64}$/.test(payload.revision) ||
        Object.keys(payload).some((key) => !["action", "revision", "extension"].includes(key))) invalid();
    const current = await execution(sessionId, id) ?? missing();
    if (current.revision !== payload.revision || !current.actions.includes(requested)) {
      conflict("O estado da execução mudou ou a ação está indisponível. Consulte o estado atual.");
    }
    const turn = (await conversations.turns(sessionId)).find((row) => row.execution_id === id);
    const turnId = asString(turn?.id) ?? missing();
    const extension: Extension = {};
    if (requested === "approve") {
      const key = current.extension, proposed = payload.extension;
      if (!key || !isRecord(proposed) || Object.keys(proposed).length !== 1) invalid("Autorize apenas o recurso solicitado.");
      const extra = proposed[key];
      if (!positiveInteger(extra, safetyCaps.outputTokens)) invalid("Informe uma quantidade adicional válida.");
      extension[key] = extra;
      const next = { ...current.limits };
      if (key === "timeMs") next.pauseAfterMs = (next.pauseAfterMs ?? Math.max(current.usage.elapsedMs, next.warnAfterMs)) + extra;
      else next[key] = (next[key] ?? 0) + extra;
      try { validateLimits(next); } catch { invalid("A extensão ultrapassa os limites de segurança."); }
    } else if (payload.extension !== undefined) invalid();
    if (requested === "pause" || requested === "cancel") {
      try {
        if (requested === "pause") await main.pause(sessionId, id);
        else await main.cancel(sessionId, id);
      } catch { conflict("A execução mudou de estado. Atualize os detalhes antes de tentar novamente."); }
      append(sessionId, { turnId, executionId: id, type: "action",
        text: requested === "pause" ? "Pausa solicitada pelo usuário." : "Cancelamento solicitado pelo usuário." });
      notify(sessionId);
      return;
    }
    if (jobs.has(sessionId)) conflict("A sessão já está em processamento.");
    if (!runtime.available) checkAvailable(current.effort);
    append(sessionId, { turnId, executionId: id, type: "action",
      text: requested === "approve" ? "Extensão autorizada pelo usuário." : "Retomada solicitada pelo usuário." });
    start(sessionId, reserve(sessionId, turnId, id), (signal, sink) => main.resume(sessionId, id, context(sessionId, signal), extension, sink));
  }

  return async (request: Request, response: Response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    try {
      const host = request.headers.host;
      const method = request.method;
      if (host !== "127.0.0.1:" + port() && host !== "localhost:" + port()) {
        throw new HttpError(403, "invalid_host", "Acesso permitido apenas pelo endereço local.");
      }
      if (method !== "GET" && method !== "POST" && method !== "DELETE") throw new HttpError(405, "method_not_allowed", "Método indisponível.");
      if (method !== "GET" && request.headers.origin !== "http://" + host) {
        throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
      }
      const url = new URL(request.url ?? "/", "http://" + host);
      const [, api, resource, sessionId, subresource, id, operation, ...extra] = url.pathname.split("/");
      if (api !== "api" || extra.length) missing();
      if (method === "DELETE" && resource !== "memory" && resource !== "research") throw new HttpError(405, "method_not_allowed", "Método indisponível.");
      if (resource === "memory") {
        // /api/memory and /api/memory/:id. The memory belongs to the host's user, not to a session.
        const recordId = sessionId;
        if (subresource !== undefined || recordId === "") missing();
        if (method === "GET" && recordId === undefined) {
          const fetchSite = request.headers["sec-fetch-site"];
          if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
            throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
          }
          json(response, 200, { records: await memory.list(), limits: { records: memoryLimits.records } });
        } else if (method === "DELETE" && recordId === undefined) {
          const data = await body(request, 1024);
          if (data.confirm !== clearMemoryConfirmation || Object.keys(data).length !== 1) {
            invalid(`Para apagar toda a memória, envie {"confirm":"${clearMemoryConfirmation}"}.`);
          }
          json(response, 200, { deleted: await memory.clear() });
        } else if (method === "DELETE" && recordId !== undefined) {
          if (!isMemoryId(recordId) || !await memory.delete(recordId)) {
            throw new HttpError(404, "not_found", "Registro de memória não encontrado.");
          }
          json(response, 200, { id: recordId });
        } else throw new HttpError(405, "method_not_allowed", "Método indisponível.");
      } else if (resource === "voice") {
        // POST /api/voice/sample: the voice panel's test. A fixed text, never one the client sends.
        if (method !== "POST" || sessionId !== "sample" || subresource !== undefined) missing();
        const fetchSite = request.headers["sec-fetch-site"];
        if (fetchSite && fetchSite !== "same-origin") throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
        await logVoice("amostra", { part: "0", ahead: false }, async (heard) => {
          if (Object.keys(await body(request, 1024)).length) invalid();
          if (!voice) throw new VoiceError(503, "voice_not_configured", "ElevenLabs sem configuração válida.");
          const abort = new AbortController();
          response.once("close", () => abort.abort());
          await exclusiveVoice(abort, async () => {
            const audio = await voice.stream({ text: speakableText(voiceSample) }, abort.signal);
            heard(audio.cached);
            heard(audio.cached, await sendAudio(response, audio, { "X-Voice-Part": "0", "X-Voice-Parts": "1" }, abort.signal));
          });
        });
      } else if (resource === "research") {
        // /api/research, /api/research/:id and /api/research/:id/pin. The vault of web researches: its own store, never the memory.
        const noteId = sessionId;
        if (noteId === "" || id !== undefined || (subresource !== undefined && subresource !== "pin")) missing();
        const sameSite = () => {
          const fetchSite = request.headers["sec-fetch-site"];
          if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
            throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
          }
        };
        const absent = () => { throw new HttpError(404, "not_found", "Pesquisa não encontrada."); };
        if (subresource === "pin") {
          if (method !== "POST") throw new HttpError(405, "method_not_allowed", "Método indisponível.");
          const data = await body(request, 1024);
          if (typeof data.pinned !== "boolean" || Object.keys(data).length !== 1) invalid('Envie {"pinned": true} ou {"pinned": false}.');
          if (!isNoteId(noteId) || !await research.setPinned(noteId, data.pinned)) absent();
          json(response, 200, { id: noteId, pinned: data.pinned });
        } else if (method === "GET" && noteId === undefined) {
          sameSite();
          json(response, 200, { notes: await research.list(), limits: research.limits });
        } else if (method === "GET") {
          sameSite();
          const note = (isNoteId(noteId) ? await research.get(noteId) : undefined) ?? absent();
          json(response, 200, { note, pages: await research.pages(note.id) });
        } else if (method === "DELETE" && noteId === undefined) {
          const data = await body(request, 1024);
          if (data.confirm !== clearResearchConfirmation || Object.keys(data).length !== 1) {
            invalid(`Para apagar todas as pesquisas, envie {"confirm":"${clearResearchConfirmation}"}.`);
          }
          json(response, 200, { deleted: await research.clear() });
        } else if (method === "DELETE") {
          if (!isNoteId(noteId) || !await research.delete(noteId)) absent();
          json(response, 200, { id: noteId });
        } else throw new HttpError(405, "method_not_allowed", "Método indisponível.");
      } else if (resource === "system" && sessionId === undefined && method === "GET") {
        json(response, 200, runtime.system(effort(url.searchParams.get("effort") ?? "auto")));
      } else if (resource === "usage" && sessionId === undefined && method === "GET") {
        json(response, 200, await runtime.usage());
      } else if (resource === "provider-usage" && sessionId === undefined) {
        if (method === "POST" && Object.keys(await body(request, 1024)).length) invalid();
        json(response, 200, method === "GET" ? await runtime.providerDashboard() : await runtime.refreshProviderDashboard());
      } else if (resource === "sessions" && sessionId === undefined) {
        if (method === "POST") {
          if (Object.keys(await body(request)).length) invalid();
          const id = randomUUID();
          await conversations.createSession(id);
          json(response, 201, { id, title: "Nova sessão" });
        } else json(response, 200, (await conversations.sessions()).flatMap((row) =>
          typeof row.id === "string" ? [{ id: row.id, title: asString(row.title)?.replace(/\s+/g, " ").slice(0, 72) || "Nova sessão" }] : []));
      } else {
        if (resource !== "sessions" || !sessionId || !sessionPattern.test(sessionId) || !await conversations.hasSession(sessionId)) missing();
        if (method === "GET" && subresource === undefined) json(response, 200, await snapshot(sessionId));
        else if (method === "GET" && subresource === "components" && id && /^[a-f0-9]{64}$/.test(id) &&
            operation && /^[1-9][0-9]{0,14}$/.test(operation)) {
          const fetchSite = request.headers["sec-fetch-site"];
          if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") missing();
          const draft = await runtime.components.preview(sessionId, { id, version: Number(operation) }) ?? missing();
          const { policy, html } = previewDocument(draft.compiled);
          response.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": policy,
            "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
            "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          });
          response.end(html);
        }
        else if (method === "GET" && subresource === "events" && id === undefined) await stream(sessionId, response);
        else if (method === "POST" && subresource === "messages" && id === undefined) {
          const data = await body(request);
          const { id, message, source, spoken } = data;
          const level = effort(data.effort);
          if (typeof id !== "string" || !uuid.test(id) || typeof message !== "string" ||
              !message.trim() || message.length > 16_000 ||
              (source !== undefined && source !== "voice") || (spoken !== undefined && spoken !== true) ||
              Object.keys(data).some((key) => !["id", "message", "effort", "source", "spoken"].includes(key))) invalid();
          const text = message.trim();
          const existing = (await conversations.turns(sessionId)).find((turn) => turn.id === id);
          const pending = jobs.get(sessionId);
          if (existing) {
            if (existing.request !== text) conflict("Identificador já utilizado nesta sessão.");
          } else if (pending?.turnId !== id || pending.request !== text) {
            checkAvailable(level);
            if (jobs.has(sessionId)) conflict("A sessão já está em processamento.");
            const job = reserve(sessionId, id, null, text);
            try {
              if (!await conversations.beginTurn(sessionId, id, text)) conflict("Identificador já utilizado.");
            } catch (error) {
              jobs.delete(sessionId);
              throw error;
            }
            start(sessionId, job, async (signal, sink) => {
              const result = await main.run({
                sessionId, message: text, turnId: id, context: context(sessionId, signal), effort: level,
                limits: runtime.limits, stream: runtime.live, ...(source === "voice" ? { source } : {}), ...(spoken ? { spoken } : {}),
              }, sink);
              if (result.kind === "ignored") await conversations.recordDirect(sessionId, text, "", id);
              return result;
            });
          }
          json(response, 202, { id });
        } else if (method === "POST" && subresource === "messages" && id && uuid.test(id) && operation === "cancel") {
          if (Object.keys(await body(request)).length) invalid();
          const job = jobs.get(sessionId);
          if (!job || job.turnId !== id) conflict("A geração já foi encerrada ou mudou.");
          job.controller.abort();
          json(response, 202, { id });
        } else if (method === "POST" && subresource === "messages" && id && uuid.test(id) && operation === "voice") {
          const fetchSite = request.headers["sec-fetch-site"];
          if (fetchSite && fetchSite !== "same-origin") {
            throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
          }
          const entry = { part: "?", ahead: false };
          await logVoice(id.slice(0, 8), entry, async (heard) => {
            // { part?: n, ahead?: true }. The text always comes from the server: the final reply (or, ahead, the first
            // sentence of the reply still being written). The client only says which part.
            const data = await body(request, 1024);
            const requested: unknown = data.part ?? 0;
            const part = typeof requested === "number" ? requested : -1;
            entry.part = Number.isSafeInteger(part) && part >= 0 && part <= 32 ? String(part) : "?";
            entry.ahead = data.ahead === true;
            if (!Number.isSafeInteger(part) || part < 0 || part > 32 || (data.ahead !== undefined && data.ahead !== true) ||
              Object.keys(data).some((key) => key !== "part" && key !== "ahead")) invalid();
            if (!voice) throw new VoiceError(503, "voice_not_configured", "ElevenLabs sem configuração válida.");
            let script: string;
            if (data.ahead) {
              const job = jobs.get(sessionId);
              if (!job || job.turnId !== id || !job.speech || part !== 0) missing();
              script = speakableText(job.speech);
            } else {
              const current = await snapshot(sessionId);
              const turn = current.turns.find((item) => item.id === id);
              const reply = turn && finalReply(current, turn);
              if (!reply) missing();
              // Over the per-response limit, a short summary is spoken (the researcher's RESUMO when there is one).
              const note = turn.research ? await research.get(turn.research) : undefined;
              script = voiceScript(speakableText(reply), voice.caps.perResponse, note?.summary);
            }
            const parts = data.ahead ? [script] : voiceParts(script);
            const text = parts[part];
            if (!text) missing();
            const ids = stitchesFor(sessionId + "/" + id);
            const abort = new AbortController();
            if (response.destroyed) return;
            response.once("close", () => abort.abort());
            await exclusiveVoice(abort, async () => {
              const audio = await voice.stream({
                text,
                ...(part > 0 ? { previousText: parts[part - 1] } : {}),
                ...(parts[part + 1] ? { nextText: parts[part + 1] } : {}),
                previousRequestIds: ids.slice(0, part).filter((item): item is string => !!item),
              }, abort.signal);
              ids[part] = audio.requestId;
              heard(audio.cached);
              if (abort.signal.aborted) { heard(audio.cached, false); await audio.chunks[Symbol.asyncIterator]().return?.(); return; }
              heard(audio.cached, await sendAudio(response, audio, { "X-Voice-Part": String(part), "X-Voice-Parts": String(parts.length) }, abort.signal));
            });
          });
        } else if (subresource === "executions" && id && uuid.test(id)) {
          if (method === "GET" && operation === undefined) json(response, 200, await execution(sessionId, id) ?? missing());
          else if (method === "POST" && operation === "action") {
            await action(sessionId, id, await body(request));
            json(response, 202, { id });
          } else missing();
        } else missing();
      }
    } catch (error) {
      if (response.headersSent || response.destroyed) { response.destroy(); return; }
      if (error instanceof HttpError || error instanceof VoiceError) {
        json(response, error.status, { error: { code: error.code, message: error.message } });
      }
      else {
        console.error("VOID web: erro interno na API local.");
        json(response, 500, { error: { code: "internal_error", message: "O servidor não conseguiu atender à solicitação." } });
      }
    }
  };
}

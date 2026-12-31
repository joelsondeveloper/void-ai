import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { MainMessageSink } from "../agents/MainAgent.js";
import { isMemoryId, memoryLimits } from "../conversation/MemoryStore.js";
import { isNoteId } from "../research/ResearchVault.js";
import { isTone } from "../conversation/tone.js";
import type { ExecutionCheckpoint } from "../governance/checkpoint.js";
import { positiveInteger, safetyCaps, validateLimits } from "../governance/effort.js";
import { withTurnDeadline } from "../governance/turnDeadline.js";
import { failureCategories, isOutputLimit, type ExecutionFailure, type FailureCategory } from "../types/failure.js";
import { efforts, isFailureDetail, type FailureDetail, type ActionName, type Effort, type Execution, type Extension, type Notice, type Snapshot } from "./contracts.js";
import { clientAddress, createAuth, deviceLabel, maxPasswordLength, type AuthSettings, type Session as AuthSession } from "./auth.js";
import { challengeWaitMs, createPasskeys, passkeyName, type PasskeySettings } from "./passkeys.js";
import { actionSpec, devicePlatforms, platformCapabilities } from "../desktop/catalog.js";
import { maxPcmBytes, minPcmBytes, SttError, sttEngines, transcribe, type SpeechToText } from "../reactor/stt.js";
import { pairingCodePattern } from "../desktop/DesktopStore.js";
import { fcmTokenPattern } from "../desktop/fcm.js";
import { pairingLink, qrRows } from "../desktop/pairingQr.js";
import { cause } from "./logCause.js";
import { previewDocument } from "./component-preview.js";
import { nodeHandler } from "./node-handler.js";
import type { WebRuntime } from "./runtime.js";
import type { Control, RunningTurn } from "./state.js";
import { VoiceError, type VoiceAudio, type VoiceService } from "./voice.js";
import { finalReply, speakableText, spokenReply, spokenScript, voiceParts } from "./voice-text.js";
import { parsePaidSettings } from "../models/paidBudget.js";

/** What the voice panel's "ouvir exemplo" speaks. Fixed text: the cache makes repeated tests free. */
export const voiceSample = "Olá, eu sou o VOID. É assim que eu vou ler as respostas para você.";

/**
 * The audio as it arrives, pulled at the reader's pace. `ended(sent)` is told once whether it went to the end, and is
 * awaited before the stream closes: by then the quota reservation is closed and the outcome logged.
 */
function audioBody(audio: VoiceAudio, abort: AbortController, ended: (sent: boolean) => Promise<unknown>) {
  const iterator = audio.chunks[Symbol.asyncIterator]();
  let over = false;
  let out: ReadableStreamDefaultController<Uint8Array>;
  async function finish(sent: boolean) {
    if (over) return false;
    over = true;
    abort.signal.removeEventListener("abort", letGo);
    try { await iterator.return?.(); }
    finally { await ended(sent); }
    return true;
  }
  const close = async (sent: boolean) => { if (await finish(sent)) { try { out.close(); } catch { /* Already cancelled. */ } } };
  // An abort lets go of the audio at once, also while a chunk is still being awaited: the reservation is free then.
  const letGo = () => void close(false);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      out = controller;
      abort.signal.addEventListener("abort", letGo, { once: true });
    },
    async pull() {
      if (abort.signal.aborted) return close(false);
      try {
        const next = await iterator.next();
        if (over) return;
        if (next.done) return close(!abort.signal.aborted);
        out.enqueue(next.value);
      } catch (error) {
        if (await finish(false)) out.error(error);
      }
    },
    async cancel() {
      abort.abort();
      await finish(false);
    },
  });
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
/** Body required by DELETE /api/sessions/:id. */
export const deleteSessionConfirmation = "apagar-sessao";
/** desktop_settings key of the reactor's private mode ("1" when on). */
export const reactorPrivateKey = "reactor.private";
/** A turn that has to end before the function does says so before the answer it could give. */
export const partialTurnNote = (seconds: number) =>
  `Resposta parcial: o limite de ${seconds} s por turno neste servidor acabou antes de eu terminar.`;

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
function unconfigured(): never { throw new VoiceError(503, "voice_not_configured", "ElevenLabs sem configuração válida."); }
function unprotected(): never {
  throw new HttpError(503, "auth_not_configured", "Login sem configuração: defina VOID_AUTH_PASSWORD_HASH e VOID_SESSION_SECRET.");
}

function json(status: number, value: unknown) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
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

/** The raw bytes of an upload (the reactor's PCM), up to limit. Never logged. */
async function rawBody(request: Request, limit: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
    size += next.value.byteLength;
    if (size > limit) {
      void reader?.cancel().catch(() => {});
      throw new HttpError(413, "too_large", "Frase longa demais.");
    }
    chunks.push(next.value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

async function body(request: Request, limit = 128_000) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") invalid("Envie JSON.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
    size += next.value.byteLength;
    if (size > limit) {
      void reader?.cancel().catch(() => {});
      throw new HttpError(413, "too_large", "Solicitação muito grande.");
    }
    chunks.push(next.value);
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

type Job = RunningTurn & {
  controller: AbortController;
  /** The database slot of this turn. */
  owner?: string;
  /** Draft, speech or execution changed since the last write to the database. */
  dirty?: boolean;
  /** The host's time limit ran out. */
  expired?: boolean;
  beat?: () => Promise<void>;
};

interface Listener { send(snapshot: Snapshot): void }

export interface StreamTimings {
  heartbeatMs: number;
  /** Serverless only: how often an event stream looks for changes made by another instance. */
  pollMs: number;
  /** Serverless only: a stream with no turn running closes after this long; the browser reopens it when needed. */
  idleMs: number;
  /** Serverless only: a stream closes itself before the function is cut, and the browser reconnects. */
  maxMs: number;
}
const streamDefaults: StreamTimings = { heartbeatMs: 15_000, pollMs: 1_000, idleMs: 30_000, maxMs: 280_000 };
/** How often a running turn writes its draft and looks for a request to stop it. */
const beatMs = 1_000;

export interface WebHandlerOptions {
  /** A serverless host (Vercel): other instances share the database, and requests have a time limit. */
  hosted?: boolean;
  /** On this computer only requests for this port of the local address are accepted. */
  port?: () => number;
  voice?: VoiceService | undefined;
  /** VOID_DEBUG_VOICE=1: one line per voice request in the server terminal. Never the text spoken, never the key. */
  voiceLog?: ((line: string) => void) | undefined;
  /** Keeps the function alive for work that goes on after the response (next/server `after`). */
  defer?: (work: Promise<unknown>) => void;
  /** The longest a turn may take. Past it, the answer is what there is, and says so. */
  turnLimitMs?: number | undefined;
  /** Required by /api/cron/*, sent by the scheduler as a bearer token. */
  cronSecret?: string | undefined;
  /** The single user's login. Absent: no login (this computer only; the host always has one). */
  auth?: AuthSettings | undefined;
  /** Signing in with passkeys (VOID_PASSKEY_HOST). Absent, or without `auth`: only the password. */
  passkeys?: PasskeySettings | undefined;
  timings?: Partial<StreamTimings>;
  /** The reactor's speech-to-text engines, in order (src/reactor/stt.ts). Default: what the environment configures. */
  stt?: readonly SpeechToText[];
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

function bearer(request: Request, secret: string | undefined) {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return !!secret && timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest("Bearer " + secret));
}

/** The API over standard requests and responses: the Next route handler uses it as it is. */
export function createWebHandler(runtime: WebRuntime, options: WebHandlerOptions = {}) {
  const { main, conversations, memory, research, state } = runtime;
  const hosted = options.hosted === true;
  const voice = options.voice ?? runtime.voice;
  const voiceLog = options.voiceLog ?? (runtime.voiceDebug ? (line: string) => console.log(line) : undefined);
  const timings = { ...streamDefaults, ...options.timings };
  const auth = options.auth && createAuth(options.auth, runtime.auth, hosted);
  const passkeys = auth?.configured && options.passkeys ? createPasskeys(options.passkeys, auth, runtime.auth) : undefined;
  const stt = options.stt ?? sttEngines(process.env);
  // The turns running in this instance. Their slot, drafts and notices are also in the database (state.ts).
  const jobs = new Map<string, Job>();
  // ElevenLabs takes one synthesis at a time (VoiceCaps.concurrent). The browser asks for the next part as soon as it
  // cuts the current one (the final reply after the sentence spoken ahead, Reproduzir): the newer request supersedes
  // the one still streaming and waits for its reservation to close, instead of being refused as voice_usage_limit.
  let speaking: { abort: AbortController; done: Promise<void> } | undefined;
  async function exclusiveVoice(abort: AbortController, run: () => Promise<void>) {
    const previous = speaking;
    let release!: () => void;
    const entry = { abort, done: new Promise<void>((resolve) => { release = resolve; }) };
    speaking = entry;
    let token: string | undefined;
    let watching: ReturnType<typeof setInterval> | undefined;
    try {
      if (previous) {
        previous.abort.abort();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([previous.done, new Promise<void>((resolve) => { timer = setTimeout(resolve, 2_000); })]);
        clearTimeout(timer);
      }
      // The stream being superseded may be on another instance.
      if (hosted) {
        const claimed = token = await state.claimVoice();
        watching = setInterval(() => {
          void state.voiceSuperseded(claimed).then((yes) => { if (yes) abort.abort(); }).catch(() => {});
        }, 700);
        watching.unref();
        for (let waited = 0; waited < 2_000 && await state.voiceBusy(claimed); waited += 100) await pause(100);
      }
      await run();
    } finally {
      if (watching) clearInterval(watching);
      if (token) await state.releaseVoice(token).catch(() => {});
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

  /**
   * One voice request: `prepare` reads the request and returns what synthesizes it. The response goes out with the
   * first chunk; the rest streams while the voice slot is held.
   */
  function speak(request: Request, turn: string, entry: { part: string; ahead: boolean },
    prepare: () => Promise<(abort: AbortSignal) => Promise<{ audio: VoiceAudio; headers: Record<string, string> }>>) {
    return new Promise<Response>((respond, reject) => {
      const abort = new AbortController();
      const gone = () => abort.abort();
      let answered = false;
      const superseded = () => respond(json(409, { error: { code: "voice_superseded", message: "Um pedido de voz mais novo assumiu." } }));
      const work: Promise<void> = logVoice(turn, entry, async (heard) => {
        const synthesize = await prepare();
        if (request.signal.aborted) return;
        request.signal.addEventListener("abort", gone, { once: true });
        await exclusiveVoice(abort, async () => {
          const { audio, headers } = await synthesize(abort.signal);
          heard(audio.cached);
          if (abort.signal.aborted) { heard(audio.cached, false); await audio.chunks[Symbol.asyncIterator]().return?.(); return; }
          let report!: (sent: boolean) => void;
          const sent = new Promise<boolean>((resolve) => { report = resolve; });
          const stream = audioBody(audio, abort, async (value) => { report(value); await work.catch(() => {}); });
          answered = true;
          respond(new Response(stream, { status: 200, headers: { "Content-Type": "audio/mpeg", ...headers,
            ...(audio.cached ? { "X-Voice-Cache": "hit" } : {}) } }));
          heard(audio.cached, await sent);
        });
      }).finally(() => request.signal.removeEventListener("abort", gone));
      work.then(() => { if (!answered) superseded(); }, (error) => {
        if (!answered && abort.signal.aborted) superseded();
        else reject(error);
      });
      options.defer?.(work.catch(() => {}));
    });
  }

  const subscribers = new Map<string, Set<Listener>>();

  async function execution(sessionId: string, id: string): Promise<Execution | undefined> {
    if (!await conversations.find(sessionId, id)) return;
    const running = async () => (await activeTurn(sessionId))?.executionId === id;
    try {
      const before = await running();
      const { checkpoint } = await main.partial(sessionId, id);
      return project(checkpoint, before || await running());
    } catch { return undefined; }
  }

  /** The turn being answered for a session, here or on another instance. */
  async function activeTurn(sessionId: string): Promise<RunningTurn | undefined> {
    return jobs.get(sessionId) ?? await state.runningTurn(sessionId);
  }

  /** Reading takes several queries. If the session's job started or ended meanwhile, it reads again. */
  async function snapshot(sessionId: string, attempt = 0): Promise<Snapshot> {
    const before = await activeTurn(sessionId);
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
    const uiEvent = await state.latestUi(sessionId);
    const notices = await state.notices(sessionId);
    const active = await activeTurn(sessionId);
    if (active?.turnId !== before?.turnId && attempt < 2) return snapshot(sessionId, attempt + 1);
    return { sessionId, turns, executions, ...(uiEvent ? { ui: uiEvent } : {}), notices,
      active: active ? { turnId: active.turnId, executionId: active.executionId, ...(active.draft ? { draft: active.draft } : {}),
        ...(active.speech ? { speech: active.speech } : {}) } : null };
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
      const current = await snapshot(sessionId);
      for (const listener of listeners) listener.send(current);
    }).catch(() => { console.error("VOID web: falha ao atualizar a sessão."); });
  }

  function append(sessionId: string, entry: Omit<Notice, "id" | "at">) {
    void state.addNotice(sessionId, { id: randomUUID(), at: new Date().toISOString(), ...entry });
  }

  /**
   * The event stream of a session. Every event is the whole snapshot, so a client that reconnects (with or without
   * Last-Event-ID) misses nothing; the id names the content, and the client skips what it already has.
   */
  function stream(sessionId: string, request: Request): Promise<Response> {
    return new Promise((respond, reject) => {
      void inOrder(sessionId, async () => {
        // Read before the snapshot: a change made meanwhile by another instance is then seen by the next look.
        let revision = hosted ? await state.revision(sessionId) : 0;
        const current = await snapshot(sessionId);
        const encoder = new TextEncoder();
        const listeners = subscribers.get(sessionId) ?? new Set<Listener>();
        const timers: ReturnType<typeof setInterval>[] = [];
        let out!: ReadableStreamDefaultController<Uint8Array>;
        let closed = false;
        function drop() {
          if (closed) return false;
          closed = true;
          for (const timer of timers) clearInterval(timer);
          request.signal.removeEventListener("abort", end);
          listeners.delete(listener);
          if (!listeners.size && subscribers.get(sessionId) === listeners) subscribers.delete(sessionId);
          return true;
        }
        function end() { if (drop()) { try { out.close(); } catch { /* Already cancelled. */ } } }
        function write(chunk: string) {
          if (closed) return;
          // A reader that stopped reading is dropped; it reconnects and gets the current state.
          if ((out.desiredSize ?? 0) <= 0) { if (drop()) out.error(new Error("Event stream reader too slow.")); return; }
          out.enqueue(encoder.encode(chunk));
        }
        const listener: Listener = { send(next) {
          const data = JSON.stringify(next);
          write("id: " + createHash("sha256").update(data).digest("hex").slice(0, 24) + "\nevent: snapshot\ndata: " + data + "\n\n");
        } };
        const events = new ReadableStream<Uint8Array>({ start(controller) { out = controller; }, cancel() { drop(); } },
          new ByteLengthQueuingStrategy({ highWaterMark: 512_000 }));
        subscribers.set(sessionId, listeners);
        listeners.add(listener);
        const every = (ms: number, work: () => void) => { const timer = setInterval(work, ms); timer.unref(); timers.push(timer); };
        every(timings.heartbeatMs, () => write(": heartbeat\n\n"));
        if (hosted) {
          write("retry: 1000\n\n");
          let changedAt = Date.now(), looking = false;
          every(timings.pollMs, () => {
            if (looking) return;
            looking = true;
            void (async () => {
              const latest = await state.revision(sessionId);
              if (latest !== revision) {
                revision = latest;
                changedAt = Date.now();
                if (!jobs.has(sessionId)) notify(sessionId);
              } else if (await activeTurn(sessionId)) changedAt = Date.now();
              else if (Date.now() - changedAt >= timings.idleMs) {
                // Nothing is running: an open stream would only keep the function and the database awake.
                write("event: idle\ndata: {}\n\n");
                end();
              }
            })().catch(() => {}).finally(() => { looking = false; });
          });
          const lifetime = setTimeout(() => { write("event: bye\ndata: {}\n\n"); end(); }, timings.maxMs);
          lifetime.unref();
          timers.push(lifetime);
        }
        request.signal.addEventListener("abort", end, { once: true });
        listener.send(current);
        if (request.signal.aborted) end();
        respond(new Response(events, { status: 200, headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store, no-transform",
          "X-Accel-Buffering": "no",
        } }));
      }).catch(reject);
    });
  }

  /**
   * Takes the session's single turn slot: here at once (two requests cannot both take it), then in the database, where
   * another instance may hold it. Returns undefined when that instance is already answering this very message.
   */
  async function reserve(sessionId: string, turnId: string, executionId: string | null, request?: string): Promise<Job | undefined> {
    const job: Job = { turnId, executionId, controller: new AbortController(), ...(request === undefined ? {} : { request }) };
    jobs.set(sessionId, job);
    try {
      const owner = await state.claimTurn(sessionId, job);
      if (owner) { job.owner = owner; return job; }
      const other = await state.runningTurn(sessionId);
      if (request !== undefined && other?.turnId === turnId && other.request === request) { jobs.delete(sessionId); return undefined; }
      return conflict("A sessão já está em processamento.");
    } catch (error) {
      jobs.delete(sessionId);
      throw error;
    }
  }

  async function release(sessionId: string, job: Job) {
    if (job.owner) await state.releaseTurn(sessionId, job.owner).catch(() => { console.error("VOID web: falha ao liberar a sessão."); });
    if (jobs.get(sessionId) === job) jobs.delete(sessionId);
  }

  function obey(sessionId: string, job: Job, control: Control) {
    const { executionId } = job;
    if (control === "abort" || !executionId) { if (control !== "pause") job.controller.abort(); return; }
    void (control === "pause" ? main.pause(sessionId, executionId) : main.cancel(sessionId, executionId))
      .catch(() => { console.warn("VOID web: o pedido de parada chegou tarde."); });
  }

  /** While a turn runs here: renews its slot, publishes the draft for other instances and takes their requests. */
  function watch(sessionId: string, job: Job) {
    let beating: Promise<void> | undefined;
    const beat = () => beating ??= (async () => {
      if (!job.owner) return;
      const changed = job.dirty;
      job.dirty = false;
      const control = await state.beatTurn(sessionId, job.owner, job);
      if (changed) await state.bump(sessionId);
      if (control) obey(sessionId, job, control);
    })().catch(() => { console.warn("VOID web: falha ao renovar a sessão em andamento."); }).finally(() => { beating = undefined; });
    job.beat = beat;
    const timer = setInterval(() => void beat(), beatMs);
    timer.unref();
    return async () => { clearInterval(timer); await beating; };
  }

  /**
   * The host's time limit for one turn. A plan is paused with room to spare, so it can be resumed; whatever else is
   * still running at the limit is stopped, and the answer is what there is.
   */
  function timeLimit(sessionId: string, job: Job) {
    const ms = options.turnLimitMs;
    if (ms === undefined) return () => {};
    const soft = setTimeout(() => {
      const { executionId } = job;
      if (!executionId) return;
      void main.pause(sessionId, executionId).then(() => {
        append(sessionId, { turnId: job.turnId, executionId, type: "action",
          text: "Execução pausada: o limite de tempo deste servidor está perto. Retome para continuar." });
        notify(sessionId);
      }).catch(() => { /* No plan is running: the conversation answers within the limit or is cut at it. */ });
    }, Math.max(ms - 45_000, ms * 0.75));
    const hard = setTimeout(() => { job.expired = true; job.controller.abort(); }, ms);
    soft.unref();
    hard.unref();
    return () => { clearTimeout(soft); clearTimeout(hard); };
  }

  /** The turn ran out of time: keep what was written or completed, and say it is partial. */
  async function salvage(sessionId: string, job: Job, fail: (category: FailureCategory) => void) {
    const note = partialTurnNote(Math.round((options.turnLimitMs ?? 0) / 1000));
    try {
      const { executionId } = job;
      if (executionId && await conversations.find(sessionId, executionId)) {
        const { text } = await main.partial(sessionId, executionId);
        await conversations.complete(sessionId, executionId, [note, text].filter(Boolean).join("\n\n"));
      } else if (job.request !== undefined) {
        await conversations.recordDirect(sessionId, job.request, [job.draft?.trim(), note].filter(Boolean).join("\n\n"), job.turnId);
      }
    } catch { fail("incomplete"); }
  }

  function start(sessionId: string, job: Job, run: (signal: AbortSignal, sink: MainMessageSink) => Promise<{ kind: string }>) {
    const { turnId } = job;
    let failing: Promise<void> = Promise.resolve();
    let reported = false;
    const fail = (category: FailureCategory, detail?: FailureDetail) => {
      failing = conversations.failTurn(sessionId, turnId, detail ? category + ":" + detail : category)
        .catch(() => { console.error("VOID web: falha ao registrar o estado da conversa."); });
    };
    const publish = () => { job.dirty = true; void job.beat?.(); };
    const sink: MainMessageSink = (message) => {
      if (message.executionId && job.executionId !== message.executionId) { job.executionId = message.executionId; publish(); }
      if (message.type === "ui") {
        void state.publishUi(sessionId, { turnId, action: message.action });
      } else if (message.type === "draft") {
        job.draft = message.text;
        job.dirty = true;
      } else if (message.type === "speech") {
        // Only the first one counts: the browser may already be speaking it.
        if (job.speech === undefined) { job.speech = message.text; publish(); }
      } else if (message.type === "error") {
        // Cut by the time limit: not a failure, the partial answer follows.
        if (job.expired) return;
        delete job.draft;
        job.dirty = true;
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
          // What only the user may see (the clipboard) too: a notice is never part of what a model reads.
          ...(message.type === "memory" || message.type === "quota" || message.type === "shown" ? { chatText: message.text } : {}) });
      }
      notify(sessionId);
    };
    const work = (async () => {
      const unwatch = watch(sessionId, job);
      const unlimit = timeLimit(sessionId, job);
      try {
        notify(sessionId);
        const answer = () => run(job.controller.signal, sink);
        const result = options.turnLimitMs === undefined ? await answer()
          : await withTurnDeadline(Date.now() + options.turnLimitMs, answer);
        if (job.expired) await salvage(sessionId, job, fail);
        else if (result.kind === "error" && !reported) {
          console.error("VOID web: o turno terminou em erro sem dizer a causa.");
          fail("internal_error");
        }
      } catch (error) {
        console.error(`VOID web: o turno falhou: ${cause(error)}`);
        if (job.expired) await salvage(sessionId, job, fail);
        else fail("internal_error");
      } finally {
        unlimit();
        await unwatch();
        await failing;
        await state.flush();
        await release(sessionId, job);
        await state.bump(sessionId);
        notify(sessionId);
      }
      // The memory capture and the usage records come after the answer: the function waits for them.
      await main.settled();
      await runtime.flush();
    })().catch((error) => { console.error(`VOID web: falha depois da resposta: ${cause(error)}`); });
    options.defer?.(work);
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
      const elsewhere = jobs.has(sessionId) ? undefined : await state.runningTurn(sessionId);
      const changed = () => conflict("A execução mudou de estado. Atualize os detalhes antes de tentar novamente.");
      if (elsewhere?.executionId === id) {
        if (!await state.controlTurn(sessionId, elsewhere.turnId, requested)) changed();
      } else try {
        if (requested === "pause") await main.pause(sessionId, id);
        else await main.cancel(sessionId, id);
      } catch { changed(); }
      append(sessionId, { turnId, executionId: id, type: "action",
        text: requested === "pause" ? "Pausa solicitada pelo usuário." : "Cancelamento solicitado pelo usuário." });
      notify(sessionId);
      return;
    }
    if (jobs.has(sessionId)) conflict("A sessão já está em processamento.");
    if (!runtime.available) checkAvailable(current.effort);
    const job = await reserve(sessionId, turnId, id) ?? conflict("A sessão já está em processamento.");
    append(sessionId, { turnId, executionId: id, type: "action",
      text: requested === "approve" ? "Extensão autorizada pelo usuário." : "Retomada solicitada pelo usuário." });
    start(sessionId, job, (signal, sink) => main.resume(sessionId, id, context(sessionId, signal), extension, sink));
  }

  /**
   * The kind of device the user speaks from: Chromium's mobile hint, or the user agent. The Void Link acts on that
   * device unless the message names another (src/desktop/targets.ts).
   */
  function deviceKind(request: Request): "phone" | "computer" {
    const mobile = request.headers.get("sec-ch-ua-mobile");
    if (mobile === "?1") return "phone";
    if (mobile === "?0") return "computer";
    return /Android|iPhone|iPad|Mobile/i.test(request.headers.get("user-agent") ?? "") ? "phone" : "computer";
  }

  /** Starts a turn of the user. False when another instance already holds the session's slot for it. */
  async function submit(turn: { sessionId: string; id: string; text: string; level: Effort; from: "phone" | "computer";
    source?: unknown; spoken?: unknown; handsFree?: unknown }): Promise<boolean> {
    const { sessionId, id, text, level, from, source, spoken, handsFree } = turn;
    checkAvailable(level);
    if (jobs.has(sessionId)) conflict("A sessão já está em processamento.");
    const job = await reserve(sessionId, id, null, text);
    if (!job) return false;
    try {
      if (!await conversations.beginTurn(sessionId, id, text)) conflict("Identificador já utilizado.");
    } catch (error) {
      await release(sessionId, job);
      throw error;
    }
    start(sessionId, job, async (signal, sink) => {
      const result = await main.run({
        sessionId, message: text, turnId: id, context: context(sessionId, signal), effort: level, from,
        limits: runtime.limits, stream: runtime.live, ...(source === "voice" ? { source } : {}), ...(spoken ? { spoken: true } : {}),
        ...(handsFree ? { handsFree: true } : {}),
      }, sink);
      if (result.kind === "ignored") await conversations.recordDirect(sessionId, text, "", id);
      return result;
    });
    return true;
  }

  /**
   * /api/reator/*: the reactor (hardware/reator), a Void Link device of platform "reactor", by its device token. It
   * runs no action: it sends the user's phrase and plays the answer. Its turns live in a session of its own, whose id is
   * the device id. The audio of a phrase stays in memory for the transcription and is never stored or logged
   * (docs/research/voice-owner.md, addendum of 22/12/2026).
   */
  async function reactor(request: Request, operation: string | undefined, extra: string | undefined): Promise<Response> {
    const { store } = runtime.desktop;
    if (request.method !== "POST" || extra !== undefined || !operation) missing();
    const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const device = token ? await store.deviceByToken(token) : undefined;
    if (!device || device.platform !== "reactor") throw new HttpError(401, "invalid_device", "Reator não pareado ou revogado.");
    if (!await store.touch(device.id, { mode: undefined, linkPaused: undefined })) {
      const response = json(429, { error: { code: "rate_limited", message: "Muitas solicitações deste dispositivo." } });
      response.headers.set("Retry-After", "60");
      return response;
    }
    const sessionId = device.id;
    const privateMode = await store.setting(reactorPrivateKey) === "1";
    const turnId = (data: Record<string, unknown>, keys: string[]) => {
      if (typeof data.id !== "string" || !uuid.test(data.id) || Object.keys(data).some((key) => !keys.includes(key))) invalid();
      return data.id;
    };
    if (operation === "hello") {
      const data = await body(request, 1024);
      if (Object.keys(data).some((key) => key !== "firmware" && key !== "battery") ||
          (data.firmware !== undefined && (typeof data.firmware !== "string" || !/^[0-9A-Za-z.+-]{1,32}$/.test(data.firmware))) ||
          (data.battery !== undefined && (typeof data.battery !== "number" || !(data.battery >= 0 && data.battery <= 100)))) invalid();
      return json(200, { deviceId: device.id, name: device.name, private: privateMode, stt: stt.length > 0, voice: !!voice });
    }
    if (operation === "turn") {
      // JSON {id, text}: a phrase already transcribed (by Whisper on the PC, in private mode). Raw PCM (audio/L16,
      // 16 kHz 16-bit mono) with X-Turn-Id: a phrase to transcribe here.
      const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      let id: string, text: string, engine: string | undefined;
      if (type === "application/json") {
        const data = await body(request, 8_192);
        id = turnId(data, ["id", "text"]);
        if (typeof data.text !== "string" || !data.text.trim() || data.text.length > 2_000) invalid();
        text = data.text.trim();
      } else if (type === "audio/l16" || type === "application/octet-stream") {
        if (privateMode) throw new HttpError(409, "private_mode", "Modo privado ligado: a fala vai só para o PC.");
        const given = request.headers.get("x-turn-id") ?? "";
        if (!uuid.test(given)) invalid();
        id = given;
        const pcm = await rawBody(request, maxPcmBytes);
        try {
          if (pcm.byteLength < minPcmBytes || pcm.byteLength % 2) invalid("Frase curta demais.");
          const heard = await transcribe(stt, pcm, request.signal);
          text = heard.text;
          engine = heard.engine;
        } catch (error) {
          if (!(error instanceof SttError)) throw error;
          if (error.reason === "limit") throw new HttpError(429, "stt_limit", "A cota grátis de transcrição acabou por hoje.");
          throw new HttpError(503, error.engine === "none" ? "stt_not_configured" : "stt_unavailable", "Transcrição indisponível agora.");
        } finally { pcm.fill(0); }
        if (!text) return json(200, { id, heard: "" });
      } else invalid("Envie a frase em audio/L16 ou JSON.");
      if (!await conversations.hasSession(sessionId)) await conversations.createSession(sessionId);
      const existing = (await conversations.turns(sessionId)).find((turn) => turn.id === id);
      const pending = jobs.get(sessionId);
      if (existing) {
        if (existing.request !== text) conflict("Identificador já utilizado nesta sessão.");
      } else if (pending?.turnId !== id || pending.request !== text) {
        await submit({ sessionId, id, text, level: "auto", from: "computer", source: "voice", spoken: true });
      }
      return json(202, { id, heard: text, ...(engine ? { engine } : {}) });
    }
    if (operation === "reply") {
      const id = turnId(await body(request, 1024), ["id"]);
      const current = await conversations.hasSession(sessionId) ? await snapshot(sessionId) : undefined;
      const turn = current?.turns.find((item) => item.id === id);
      if (!current || !turn) return json(200, { id, status: "none" });
      if (current.active?.turnId === id) return json(200, { id, status: "running" });
      const reply = finalReply(current, turn);
      if (!reply) return json(200, { id, status: turn.failure ? "failed" : turn.response === null ? "running" : "done", text: "" });
      const service = voice;
      const note = turn.research ? await research.get(turn.research) : undefined;
      const parts = service ? voiceParts(spokenScript(current, turn, service.caps.perResponse, note?.summary)).length : 0;
      return json(200, { id, status: "done", text: speakableText(spokenReply(current, turn) ?? reply), parts });
    }
    if (operation === "stop") {
      // Barge-in: the reactor already stopped playing; the turn stops too, if it is still running.
      const id = turnId(await body(request, 1024), ["id"]);
      const job = jobs.get(sessionId);
      if (job?.turnId === id) job.controller.abort();
      else if (!job) await state.controlTurn(sessionId, id, "abort");
      return json(202, { id });
    }
    if (operation === "voice") {
      const entry = { part: "?", ahead: false };
      return speak(request, "reator", entry, async () => {
        const data = await body(request, 1024);
        const id = turnId(data, ["id", "part"]);
        const requested: unknown = data.part ?? 0;
        const part = typeof requested === "number" && Number.isSafeInteger(requested) && requested >= 0 && requested <= 32 ? requested : -1;
        if (part < 0) invalid();
        entry.part = String(part);
        const service = voice ?? unconfigured();
        const current = await conversations.hasSession(sessionId) ? await snapshot(sessionId) : undefined;
        const turn = current?.turns.find((item) => item.id === id);
        const reply = current && turn && finalReply(current, turn);
        if (!reply) missing();
        const note = turn.research ? await research.get(turn.research) : undefined;
        const parts = voiceParts(spokenScript(current, turn, service.caps.perResponse, note?.summary));
        const text = parts[part];
        if (!text) missing();
        return async (abort) => ({
          audio: await service.stream({ text, format: "pcm16", ...(part > 0 ? { previousText: parts[part - 1] } : {}),
            ...(parts[part + 1] ? { nextText: parts[part + 1] } : {}) }, abort),
          headers: { "Content-Type": "audio/L16; rate=16000; channels=1", "X-Voice-Part": String(part), "X-Voice-Parts": String(parts.length) },
        });
      });
    }
    return missing();
  }

  /** /api/desktop/link/*: the Void Link, authenticated by its device token (src/desktop). */
  async function desktopLink(request: Request, operation: string | undefined, extra: string | undefined): Promise<Response> {
    const { store, push } = runtime.desktop;
    if (request.method !== "POST" || extra !== undefined) missing();
    if (operation === "pair") {
      const address = "desktop-pair:" + clientAddress(request, hosted);
      const wait = await runtime.auth.reserveAttempt(address);
      if (wait) return tooMany(wait);
      const data = await body(request, 6144);
      const { code, name, platform, capabilities: declared, fcmToken } = data;
      // The Android app may send its Firebase token with the pairing; the PC Link never has one.
      if (typeof code !== "string" || typeof name !== "string" || typeof platform !== "string" || !Array.isArray(declared) ||
          Object.keys(data).some((key) => !["code", "name", "platform", "capabilities", "fcmToken"].includes(key)) ||
          !/^[\p{L}\p{N} ._-]{1,60}$/u.test(name) || !(devicePlatforms as readonly string[]).includes(platform) ||
          declared.some((item) => !(platformCapabilities(platform) as readonly unknown[]).includes(item)) ||
          (fcmToken !== undefined && (platform !== "android" || typeof fcmToken !== "string" || !fcmTokenPattern.test(fcmToken)))) invalid();
      const typed = code.replace(/\s+/g, "");
      if (!pairingCodePattern.test(typed)) invalid();
      const paired = await store.pair({ code: typed, name: name.trim(), platform, capabilities: [...new Set(declared as string[])] });
      if ("error" in paired) throw new HttpError(401, "invalid_code", "Código inválido ou vencido. Peça um novo ao VOID.");
      if (typeof fcmToken === "string") await store.setFcmToken(paired.device.id, fcmToken);
      if (platform === "android") await runtime.desktop.replaceOld(paired.device.id);
      await runtime.auth.forgetAttempts(address);
      return json(200, { deviceId: paired.device.id, name: paired.device.name, token: paired.token });
    }
    const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const device = token ? await store.deviceByToken(token) : undefined;
    // The reactor has its own routes (/api/reator) and never takes actions.
    if (!device || device.platform === "reactor") throw new HttpError(401, "invalid_device", "Dispositivo não pareado ou revogado.");
    const data = await body(request, 16_384);
    const mode = data.mode === "push" || data.mode === "poll" ? data.mode : undefined;
    const linkPaused = typeof data.paused === "boolean" ? data.paused : undefined;
    if (!await store.touch(device.id, { mode, linkPaused })) {
      const response = json(429, { error: { code: "rate_limited", message: "Muitas solicitações deste dispositivo." } });
      response.headers.set("Retry-After", "60");
      return response;
    }
    if (operation === "token") {
      const minted = push.token(device.channel, device.id);
      if (!minted) throw new HttpError(503, "push_not_configured", "Push sem configuração no servidor: use a consulta.");
      return json(200, { ...minted, channel: device.channel });
    }
    if (operation === "next") {
      // A paused Link takes nothing: the action stays queued and expires.
      // The revision tells a Link that polls when to ask for the coming notices, paused or not.
      const notices = device.secretary ? { secretary: await runtime.secretary.store.revision() } : {};
      if (linkPaused) return json(200, { action: null, ...notices });
      const next = await store.claimNext(device.id);
      if (!next) return json(200, { action: null, ...notices });
      return json(200, { ...notices, action: { id: next.id, name: next.name, params: next.params, risk: next.risk,
        expiresInMs: Math.max(0, next.expiresAt - Date.now()) } });
    }
    if (operation === "result") {
      const { actionId, ok, detail } = data;
      if (typeof actionId !== "string" || !uuid.test(actionId) || typeof ok !== "boolean" || typeof detail !== "string") invalid();
      const done = await store.action(actionId);
      if (!await store.finish(device.id, actionId, ok, detail, !!actionSpec(done?.name)?.privateResult)) missing();
      return json(200, { ok: true });
    }
    if (operation === "secretary") {
      const { op } = data;
      if (op !== "sync" && op !== "claim" && op !== "start" && op !== "answer" && op !== "told") invalid();
      return noticeRoute(op, data, `link-${device.id}`, ["op", "mode", "paused"]);
    }
    if (operation === "fcm") {
      // The Android app's Firebase token, at pairing and whenever Firebase renews it. Never logged.
      const { token: fcmToken } = data;
      if (device.platform !== "android" || typeof fcmToken !== "string" || !fcmTokenPattern.test(fcmToken) || Object.keys(data).length !== 1) invalid();
      await store.setFcmToken(device.id, fcmToken);
      await runtime.desktop.replaceOld(device.id);
      return json(200, { ok: true });
    }
    if (operation === "forget") {
      // "Esquecer este pareamento" in the app: the device withdraws itself.
      await store.revoke(device.id);
      return json(200, { ok: true });
    }
    if (operation === "hello") {
      // A Link updated to a newer catalog declares what it can do now.
      const declared = data.capabilities;
      const allowed = platformCapabilities(device.platform) as readonly unknown[];
      if (Array.isArray(declared) && declared.length <= allowed.length && declared.every((item) => allowed.includes(item))) {
        await store.setCapabilities(device.id, [...new Set(declared as string[])]);
      }
      // Its own field: the capabilities are actions. An app that does not say it gives no notices.
      const secretary = data.secretary === 1;
      if (secretary !== device.secretary) await store.setSecretary(device.id, secretary);
      // Duplicates of before 0.4.21 go away when the app is opened.
      if (device.platform === "android") await runtime.desktop.replaceOld(device.id);
      return json(200, { deviceId: device.id, name: device.name, paused: device.paused, push: push.configured });
    }
    return missing();
  }

  /**
   * /api/secretary/*: what is coming, and who speaks it (src/secretary, docs/research/secretary.md). A page claims what
   * is due, says "start" right before the sound, and only then speaks the text that came back.
   */
  async function secretaryRoute(request: Request, method: string, part: string | undefined): Promise<Response> {
    const { secretary } = runtime;
    if (part === undefined && method === "GET") return json(200, await secretary.overview());
    if (!["sync", "claim", "start", "speech", "answer", "reminders", "tasks", "quiet"].includes(part ?? "") || method !== "POST") missing();
    const fetchSite = request.headers.get("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin") throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
    if (part === "speech") return noticeSpeech(request);
    const data = await body(request, 1024);
    const only = (...keys: string[]) => { if (Object.keys(data).some((key) => !keys.includes(key))) invalid(); };
    const writable = () => { if (secretary.store.readOnly) conflict("Uma prévia não grava lembretes."); };
    const itemId = () => typeof data.id === "string" && uuid.test(data.id) ? data.id : invalid();
    if (part === "reminders") {
      only("id", "action");
      if (data.action !== "cancel") invalid();
      const id = itemId();
      writable();
      return json(200, { ok: await secretary.store.cancelReminders([id]) > 0 });
    }
    if (part === "tasks") {
      only("id", "status");
      const { status } = data;
      if (status !== "done" && status !== "removed") invalid();
      const id = itemId();
      writable();
      return json(200, { ok: await secretary.store.updateTask(id, { status }) });
    }
    if (part === "quiet") {
      only("on");
      if (typeof data.on !== "boolean") invalid();
      writable();
      return json(200, { text: await secretary.quiet(data.on) });
    }
    const op = part as "sync" | "claim" | "start" | "answer";
    return noticeRoute(op, data, op === "claim" || op === "start" ? noticeDevice(data.device) : "", op === "claim" || op === "start" ? ["device"] : []);
  }

  /** The coming notices and who gives each: the same for a page and for a paired device, which may also have given one offline. */
  async function noticeRoute(op: "sync" | "claim" | "start" | "answer" | "told", data: Record<string, unknown>, deviceId: string, also: string[]): Promise<Response> {
    const { secretary } = runtime;
    const only = (...keys: string[]) => { if (Object.keys(data).some((key) => !keys.includes(key) && !also.includes(key))) invalid(); };
    const writable = () => { if (secretary.store.readOnly) conflict("Uma prévia não grava lembretes."); };
    const moment = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : invalid();
    if (op === "sync") {
      only();
      return json(200, await secretary.sync(!!deviceId));
    }
    if (op === "claim") {
      only("can", "locked");
      const { can = ["speak", "notify"], locked = false } = data;
      if (!Array.isArray(can) || !can.length || can.length > 2 || !can.every((manner) => manner === "speak" || manner === "notify") || typeof locked !== "boolean") invalid();
      return json(200, { claim: await secretary.claim(deviceId, can as Array<"speak" | "notify">, locked) ?? null });
    }
    if (op === "start") {
      only("token");
      const token = noticeToken(data.token);
      if (secretary.store.readOnly) return json(200, { speak: null });
      return json(200, { speak: await secretary.start(token, deviceId) ?? null });
    }
    if (op === "told") {
      only("keys", "at");
      const { keys } = data, at = moment(data.at);
      if (!Array.isArray(keys) || !keys.length || keys.length > 20 || !keys.every((key) => typeof key === "string" && noticeKey.test(key))) invalid();
      writable();
      return json(200, { ok: true, changed: await secretary.store.told(keys as string[], at, deviceId) });
    }
    only("key", "answer", "minutes", "at");
    const { key, answer, minutes = 10 } = data;
    if (typeof key !== "string" || !noticeKey.test(key) || (answer !== "done" && answer !== "snoozed" && answer !== "ignored") ||
        !Number.isSafeInteger(minutes) || (minutes as number) < 1 || (minutes as number) > 7 * 1440) invalid();
    const at = data.at === undefined ? undefined : moment(data.at);
    writable();
    return json(200, { ok: await secretary.answer(key, answer, minutes as number, at) > 0 });
  }

  const noticeKey = /^lembrete:[0-9a-f-]{36}:\d{1,16}:\d{1,6}$/;
  const noticeDevice = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : invalid();
  const noticeToken = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{24}$/.test(value) ? value : invalid();

  /** The audio of a notice this device has just started. The page names it; the words come from the database. */
  function noticeSpeech(request: Request): Promise<Response> {
    const entry = { part: "0", ahead: false };
    return speak(request, "aviso", entry, async () => {
      const data = await body(request, 1024);
      const { part = 0 } = data;
      if (typeof part !== "number" || !Number.isSafeInteger(part) || part < 0 || part > 32 ||
          Object.keys(data).some((key) => !["token", "device", "part"].includes(key))) invalid();
      entry.part = String(part);
      const said = await runtime.secretary.speech(noticeToken(data.token), noticeDevice(data.device));
      const parts = said ? voiceParts(speakableText(said)) : [], text = parts[part];
      if (!text) missing();
      const service = voice ?? unconfigured();
      return async (abort) => ({
        audio: await service.stream({ text, ...(part > 0 ? { previousText: parts[part - 1] } : {}), ...(parts[part + 1] ? { nextText: parts[part + 1] } : {}) }, abort),
        headers: { "X-Voice-Part": String(part), "X-Voice-Parts": String(parts.length) },
      });
    });
  }

  /** /api/desktop/*: the owner of the VOID manages pairing and devices (session cookie). */
  async function desktopOwner(request: Request, method: string, part: string | undefined, id: string | undefined, extra: string | undefined,
    host: string): Promise<Response> {
    const { store } = runtime.desktop;
    if (extra !== undefined) missing();
    if (part === "pairing" && id === undefined && method === "POST") {
      const data = await body(request, 1024);
      // {}: six digits for the PC. {"qr": true}: a QR for the Android app (docs/research/android-link.md).
      if (Object.keys(data).length === 1 && data.qr === true) {
        const created = await store.createPairingCode("qr");
        const link = pairingLink((hosted ? "https://" : "http://") + host, created.code);
        return json(200, { expiresAt: created.expiresAt, link, qr: qrRows(link) });
      }
      if (Object.keys(data).length) invalid();
      return json(200, await store.createPairingCode());
    }
    if (part === "devices" && id === undefined && method === "GET") return json(200, { devices: await store.devices() });
    if (part === "devices" && id && uuid.test(id) && method === "DELETE") return json(200, { ok: await store.revoke(id) || missing() });
    if (part === "log" && id === undefined && method === "GET") return json(200, { log: await store.recentLog(100) });
    if (part === "reactor" && id === undefined) {
      // The reactor's private mode: on, only Whisper on the PC transcribes, and the server refuses its audio.
      if (method === "POST") {
        const data = await body(request, 256);
        if (typeof data.private !== "boolean" || Object.keys(data).length !== 1) invalid('Envie {"private": true} ou {"private": false}.');
        await store.setSetting(reactorPrivateKey, data.private ? "1" : undefined);
      } else if (method !== "GET") missing();
      return json(200, { private: await store.setting(reactorPrivateKey) === "1", engines: stt.map((engine) => engine.name) });
    }
    return missing();
  }

  /**
   * /api/spotify: the switch, the connection and its callback (src/desktop/spotifyApi.ts). Absent without Spotify's
   * variables. The callback comes back from accounts.spotify.com, so the session cookie (SameSite=Strict) does not
   * come with it: the single-use state, created by a signed-in request, is what proves it.
   */
  async function spotifyRoute(request: Request, method: string, part: string | undefined, extra: string | undefined,
    url: URL, host: string): Promise<Response> {
    const spotify = runtime.desktop.spotify;
    if (!spotify || extra !== undefined) missing();
    const status = async () => json(200, { enabled: await spotify.enabled(), connected: await spotify.connected() });
    const redirect = (location: string) => new Response(null, { status: 302,
      headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
    if (part === undefined && method === "GET") return status();
    if (part === undefined && method === "POST") {
      const data = await body(request, 256);
      if (typeof data.enabled !== "boolean" || Object.keys(data).length !== 1) invalid();
      await spotify.setEnabled(data.enabled);
      return status();
    }
    if (part === undefined && method === "DELETE") {
      await spotify.disconnect();
      return status();
    }
    if (part === "connect" && method === "GET") {
      if (!await spotify.enabled()) conflict("O Spotify está desligado em Avançado.");
      // The address registered in Spotify's dashboard: the host itself, or the loopback IP locally ("localhost" is refused there).
      const callback = hosted ? `https://${host}/api/spotify/callback` : `http://127.0.0.1:${options.port?.() ?? ""}/api/spotify/callback`;
      return redirect(await spotify.authorizeUrl(callback));
    }
    if (part === "callback" && method === "GET") {
      const result = await spotify.finish(url.searchParams.get("code"), url.searchParams.get("state"));
      return redirect("/?spotify=" + result);
    }
    return missing();
  }

  function tooMany(wait: number): Response {
    const seconds = Math.ceil(wait / 1000);
    const response = json(429, { error: { code: "too_many_attempts", message: `Muitas tentativas. Tente de novo em ${seconds} s.` } });
    response.headers.set("Retry-After", String(seconds));
    return response;
  }

  /**
   * /api/auth/*: signing in and out, the open sessions, the passkeys and the log (docs/auth.md). `current` is the session
   * asking; only signing in goes without one.
   */
  async function authRoute(request: Request, method: string, host: string, current: AuthSession | undefined,
    part: string | undefined, id: string | undefined, extra: string | undefined): Promise<Response> {
    if (extra !== undefined) missing();
    if (part === "session" && id === undefined && method === "GET") return json(200, { required: !!auth });
    if (!auth) missing();
    if (!auth.configured) unprotected();
    const visitor = { address: clientAddress(request, hosted), device: deviceLabel(request) };
    const withCookie = (value: unknown, cookie: string | undefined) => {
      const response = json(200, value);
      if (cookie) response.headers.set("Set-Cookie", cookie);
      return response;
    };
    const empty = async () => { if (Object.keys(await body(request, 1024)).length) invalid(); };
    const password = (value: unknown) => typeof value === "string" && value && value.length <= maxPasswordLength ? value : invalid("Informe a senha.");

    if (part === "login" && id === undefined && method === "POST") {
      const data = await body(request, 4096);
      if (Object.keys(data).length !== 1) invalid("Informe a senha.");
      const result = await auth.login(password(data.password), visitor);
      if ("wait" in result) return tooMany(result.wait);
      if ("wrong" in result) throw new HttpError(401, "wrong_password", "Senha incorreta.");
      return withCookie({ ok: true }, result.cookie);
    }
    if (part === "passkey" && method === "POST") {
      if (!passkeys?.serves(host)) missing();
      if (id === "options") {
        await empty();
        const asked = await passkeys.loginOptions(visitor);
        return asked ? json(200, { options: asked }) : tooMany(challengeWaitMs);
      }
      if (id !== "login") missing();
      const data = await body(request, 16_384);
      if (Object.keys(data).length !== 1 || !isRecord(data.response)) invalid();
      const result = await passkeys.login(data.response, visitor);
      if ("wait" in result) return tooMany(result.wait);
      if ("wrong" in result) throw new HttpError(401, "passkey_refused", "Não reconheci esta passkey. Tente de novo ou use a senha.");
      return withCookie({ ok: true }, result.cookie);
    }

    // From here on, only with a session: the route already asked for it.
    if (!current) missing();
    if (part === "logout" && id === undefined && method === "POST") {
      await empty();
      return withCookie({ ok: true }, await auth.logout(request, visitor));
    }
    if (part === "log" && id === undefined && method === "GET") return json(200, { log: await auth.recentLog(visitor) });
    if (part === "sessions") {
      if (id === undefined && method === "GET") return json(200, { sessions: await auth.sessions(current) });
      if (id === "end-others" && method === "POST") {
        await empty();
        const { ended, cookie } = await auth.endOthers(current, visitor);
        return withCookie({ ok: true, ended }, cookie);
      }
      if (id && sessionPattern.test(id) && method === "DELETE") return json(200, { ok: await auth.endSession(id, visitor) || missing() });
    }
    if (part === "passkeys") {
      // Listing and removing stay even where they cannot be used: a lost device is removed from anywhere.
      if (id === undefined && method === "GET") return json(200, { available: !!passkeys?.serves(host), passkeys: await passkeys?.list() ?? [] });
      if (!passkeys) missing();
      if (id && /^[\w-]{1,1400}$/.test(id) && method === "DELETE") return json(200, { ok: await passkeys.remove(id, visitor) || missing() });
      if (method !== "POST" || !passkeys.serves(host)) missing();
      if (id === "options") {
        const data = await body(request, 4096);
        if (Object.keys(data).length !== 1) invalid("Informe a senha.");
        const result = await passkeys.registerOptions(password(data.password), current, visitor);
        if ("wait" in result) return tooMany(result.wait);
        // Not 401: the session is fine, and the page takes a 401 as signed out.
        if ("wrong" in result) throw new HttpError(403, "wrong_password", "Senha incorreta.");
        return json(200, result);
      }
      if (id !== undefined) missing();
      const data = await body(request, 16_384);
      const name = passkeyName(data.name) ?? invalid("Dê um nome ao aparelho (até 60 letras e números).");
      if (Object.keys(data).length !== 2 || !isRecord(data.response)) invalid();
      const result = await passkeys.register(data.response, name, current, visitor);
      if ("id" in result) return json(201, { id: result.id, name });
      if (result.refused === "exists") conflict("Este aparelho já tem uma passkey, ou há passkeys demais.");
      throw new HttpError(400, "passkey_refused", "O cadastro da passkey não foi aceito ou demorou demais. Tente de novo.");
    }
    return missing();
  }

  /**
   * /api/voice-print/*: the owner's voiceprint between the person's devices (owner-vault.ts). Everything here arrives
   * sealed; the code that opens it never does. Used only to tell voices apart: no route accepts a voice as a credential.
   */
  async function voicePrint(request: Request, method: string, action: string | undefined): Promise<Response> {
    const vault = runtime.ownerVault;
    if (action === undefined && method === "GET") return json(200, await vault.status());
    if (method !== "POST") missing();
    const data = await body(request, 4096);
    const text = (name: string, pattern: RegExp): string => {
      const value = data[name];
      return typeof value === "string" && pattern.test(value) ? value : invalid();
    };
    const shortId = /^[\w-]{22}$/;
    const generation = () => {
      const value = data.generation;
      return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
    };
    // AES-GCM adds 16 bytes: 792 of the voiceprint, 48 of the key.
    const sealed = (size: number) => ({ iv: text("iv", /^[\w-]{16}$/), data: text("data", new RegExp(`^[\\w-]{${Math.ceil(size * 4 / 3)}}$`)) });
    const fields = (...names: string[]) => { if (Object.keys(data).sort().join() !== names.sort().join()) invalid(); };
    const by = () => ({ id: text("device", shortId), label: deviceLabel(request) });
    if (action === undefined) {
      fields("device", "group", "generation", "format", "consent", "iv", "data");
      const saved = await vault.save({ group: text("group", shortId), generation: generation(), format: text("format", /^[\w./-]{1,200}$/), ...sealed(792) },
        text("consent", /^\d{4}-\d{2}-\d{2}$/), by());
      if (!saved) conflict("A voz sincronizada mudou em outro aparelho. Confira de novo.");
      return json(201, { ok: true });
    }
    if (action === "invite") {
      fields("id", "group", "iv", "data");
      const expiresAt = await vault.invite(text("id", /^[\w-]{43}$/), text("group", shortId), sealed(48));
      return json(201, { expiresAt: expiresAt ?? conflict("A sincronização da voz mudou em outro aparelho. Confira de novo.") });
    }
    if (action === "join") {
      fields("id", "device");
      const joined = await vault.join(text("id", /^[\w-]{43}$/), by());
      if (!joined) throw new HttpError(404, "invite_not_found", "Código errado, vencido ou já usado. Gere outro no aparelho que já tem a sua voz.");
      return json(200, joined);
    }
    if (action === "check") {
      fields("device", "group", "generation");
      return json(200, await vault.check(text("device", shortId), text("group", shortId), generation()));
    }
    if (action === "confirm") {
      fields("device");
      await vault.confirm(text("device", shortId));
      return json(200, { ok: true });
    }
    if (action === "erase" || action === "stop") {
      fields("group");
      // Another group is there now, or none ever was: what this device knew is already gone.
      return json(200, { ok: true, ended: await vault.end(text("group", shortId), action === "erase") });
    }
    return missing();
  }

  async function route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const host = request.headers.get("host") ?? url.host;
    const method = request.method;
    const port = options.port?.();
    if (!hosted && host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
      throw new HttpError(403, "invalid_host", "Acesso permitido apenas pelo endereço local.");
    }
    if (method !== "GET" && method !== "POST" && method !== "DELETE") throw new HttpError(405, "method_not_allowed", "Método indisponível.");
    const [, api, resource, sessionId, subresource, id, operation, ...extra] = url.pathname.split("/");
    // The Void Link is a program, not a page: it sends no Origin and no cookie, and proves itself with its device token.
    const link = api === "api" && ((resource === "desktop" && sessionId === "link") || resource === "reator");
    if (method !== "GET" && !link && request.headers.get("origin") !== (hosted ? "https://" : "http://") + host) {
      throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
    }
    // Everything needs the session, also what does not exist, except signing in, the health check and the
    // scheduler, which has its own secret.
    const open = (resource === "health" && sessionId === undefined) || (resource === "cron" && sessionId === "purge") ||
      (resource === "auth" && sessionId === "login" && subresource === undefined) || link ||
      (resource === "auth" && sessionId === "passkey" && (subresource === "options" || subresource === "login") && id === undefined) ||
      (resource === "spotify" && sessionId === "callback" && subresource === undefined && method === "GET");
    let current: AuthSession | undefined;
    if (auth && !open) {
      if (!auth.configured) unprotected();
      current = await auth.session(request);
      if (!current && resource === "auth" && sessionId === "session" && subresource === undefined && method === "GET") {
        // The login screen asks this first. `passkeys`: they work at this address, not that any exists.
        return json(401, { error: { code: "unauthenticated", message: "Entre com a sua senha." }, passkeys: !!passkeys?.serves(host) });
      }
      if (!current) throw new HttpError(401, "unauthenticated", "Entre com a sua senha.");
    }
    if (api !== "api" || extra.length) missing();
    if (method === "DELETE" && resource !== "memory" && resource !== "research" &&
        !(resource === "sessions" && sessionId && subresource === undefined) &&
        !(resource === "desktop" && sessionId === "devices" && subresource && id === undefined) &&
        !(resource === "auth" && (sessionId === "passkeys" || sessionId === "sessions") && subresource && id === undefined) &&
        !(resource === "spotify" && sessionId === undefined)) {
      throw new HttpError(405, "method_not_allowed", "Método indisponível.");
    }
    if (resource === "health" && sessionId === undefined && method === "GET") {
      const status = { mode: runtime.live ? "LIVE" : "MOCK", storage: runtime.storage };
      try { await state.revision("health"); }
      catch { return json(503, { ok: false, ...status }); }
      return json(200, { ok: true, ...status });
    } else if (resource === "cron" && sessionId === "purge" && subresource === undefined && method === "GET") {
      if (!bearer(request, options.cronSecret)) throw new HttpError(401, "unauthorized", "Segredo do agendador ausente ou inválido.");
      return json(200, { ok: true, research: await research.purgeExpired(),
        state: await state.sweep() + await runtime.auth.sweep() + await runtime.ownerVault.sweep() + await runtime.desktop.store.sweep() +
          await runtime.secretary.store.sweep() });
    } else if (resource === "spotify") {
      return spotifyRoute(request, method, sessionId, subresource, url, host);
    } else if (resource === "secretary") {
      if (subresource !== undefined) missing();
      return secretaryRoute(request, method, sessionId);
    } else if (resource === "reator") {
      return reactor(request, sessionId, subresource);
    } else if (resource === "desktop") {
      if (link) return desktopLink(request, subresource, id);
      return desktopOwner(request, method, sessionId, subresource, id, host);
    } else if (resource === "auth") {
      return authRoute(request, method, host, current, sessionId, subresource, id);
    } else if (resource === "voice-print") {
      if (subresource !== undefined) missing();
      return voicePrint(request, method, sessionId);
    } else if (resource === "memory") {
      // /api/memory and /api/memory/:id. The memory belongs to the host's user, not to a session.
      const recordId = sessionId;
      if (subresource !== undefined || recordId === "") missing();
      if (method === "GET" && recordId === undefined) {
        const fetchSite = request.headers.get("sec-fetch-site");
        if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
          throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
        }
        return json(200, { records: await memory.list(), limits: { records: memoryLimits.records } });
      } else if (method === "DELETE" && recordId === undefined) {
        const data = await body(request, 1024);
        if (data.confirm !== clearMemoryConfirmation || Object.keys(data).length !== 1) {
          invalid(`Para apagar toda a memória, envie {"confirm":"${clearMemoryConfirmation}"}.`);
        }
        const deleted = await memory.clear();
        await state.forgetMemoryNotices();
        return json(200, { deleted });
      } else if (method === "DELETE" && recordId !== undefined) {
        if (!isMemoryId(recordId) || !await memory.delete(recordId)) {
          throw new HttpError(404, "not_found", "Registro de memória não encontrado.");
        }
        await state.forgetMemoryNotices();
        return json(200, { id: recordId });
      } else throw new HttpError(405, "method_not_allowed", "Método indisponível.");
    } else if (resource === "voice") {
      // POST /api/voice/sample: the voice panel's test. A fixed text, never one the client sends.
      if (method !== "POST" || sessionId !== "sample" || subresource !== undefined) missing();
      const fetchSite = request.headers.get("sec-fetch-site");
      if (fetchSite && fetchSite !== "same-origin") throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
      return speak(request, "amostra", { part: "0", ahead: false }, async () => {
        if (Object.keys(await body(request, 1024)).length) invalid();
        const service = voice ?? unconfigured();
        return async (abort) => ({ audio: await service.stream({ text: speakableText(voiceSample) }, abort),
          headers: { "X-Voice-Part": "0", "X-Voice-Parts": "1" } });
      });
    } else if (resource === "research") {
      // /api/research, /api/research/:id and /api/research/:id/pin. The vault of web researches: its own store, never the memory.
      const noteId = sessionId;
      if (noteId === "" || id !== undefined || (subresource !== undefined && subresource !== "pin")) missing();
      const sameSite = () => {
        const fetchSite = request.headers.get("sec-fetch-site");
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
        return json(200, { id: noteId, pinned: data.pinned });
      } else if (method === "GET" && noteId === undefined) {
        sameSite();
        // Expired notes also go when the list is read: a serverless host has no timer of its own.
        await research.purgeExpired().catch(() => {});
        return json(200, { notes: await research.list(), limits: research.limits });
      } else if (method === "GET") {
        sameSite();
        const note = (isNoteId(noteId) ? await research.get(noteId) : undefined) ?? absent();
        return json(200, { note, pages: await research.pages(note.id) });
      } else if (method === "DELETE" && noteId === undefined) {
        const data = await body(request, 1024);
        if (data.confirm !== clearResearchConfirmation || Object.keys(data).length !== 1) {
          invalid(`Para apagar todas as pesquisas, envie {"confirm":"${clearResearchConfirmation}"}.`);
        }
        return json(200, { deleted: await research.clear() });
      } else if (method === "DELETE") {
        if (!isNoteId(noteId) || !await research.delete(noteId)) absent();
        return json(200, { id: noteId });
      } else throw new HttpError(405, "method_not_allowed", "Método indisponível.");
    } else if (resource === "system" && sessionId === undefined && method === "GET") {
      return json(200, runtime.system(effort(url.searchParams.get("effort") ?? "auto")));
    } else if (resource === "usage" && sessionId === undefined && method === "GET") {
      return json(200, await runtime.usage());
    } else if (resource === "provider-usage" && sessionId === undefined) {
      if (method === "POST" && Object.keys(await body(request, 1024)).length) invalid();
      return json(200, method === "GET" ? await runtime.providerDashboard() : await runtime.refreshProviderDashboard());
    } else if (resource === "paid-settings" && sessionId === undefined && method === "POST") {
      const settings = parsePaidSettings(await body(request, 1024)) ?? invalid("Informe tetos válidos, em dólares.");
      return json(200, await runtime.configurePaid(settings) ?? conflict("Nenhum modelo pago está configurado neste servidor."));
    } else if (resource === "sessions" && sessionId === undefined) {
      if (method === "POST") {
        if (Object.keys(await body(request)).length) invalid();
        const id = randomUUID();
        await conversations.createSession(id);
        return json(201, { id, title: "Nova sessão" });
      } else return json(200, (await conversations.sessions()).flatMap((row) =>
        typeof row.id === "string" ? [{ id: row.id, title: asString(row.title)?.replace(/\s+/g, " ").slice(0, 72) || "Nova sessão" }] : []));
    } else {
      if (resource !== "sessions" || !sessionId || !sessionPattern.test(sessionId) || !await conversations.hasSession(sessionId)) missing();
      if (method === "DELETE") {
        const data = await body(request, 1024);
        if (data.confirm !== deleteSessionConfirmation || Object.keys(data).length !== 1) {
          invalid(`Para apagar a sessão, envie {"confirm":"${deleteSessionConfirmation}"}.`);
        }
        if (await activeTurn(sessionId)) conflict("A sessão está em processamento. Pare a geração antes de apagá-la.");
        await runtime.deleteSession(sessionId);
        return json(200, { id: sessionId });
      } else if (method === "GET" && subresource === undefined) return json(200, await snapshot(sessionId));
      else if (method === "GET" && subresource === "components" && id && /^[a-f0-9]{64}$/.test(id) &&
          operation && /^[1-9][0-9]{0,14}$/.test(operation)) {
        const fetchSite = request.headers.get("sec-fetch-site");
        if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") missing();
        const draft = await runtime.components.preview(sessionId, { id, version: Number(operation) }) ?? missing();
        const { policy, html } = previewDocument(draft.compiled);
        return new Response(html, { status: 200, headers: {
          "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": policy,
          "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
          "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        } });
      }
      else if (method === "GET" && subresource === "events" && id === undefined) return stream(sessionId, request);
      else if (method === "POST" && subresource === "messages" && id === undefined) {
        const data = await body(request);
        const { id, message, source, spoken, handsFree } = data;
        const level = effort(data.effort);
        if (typeof id !== "string" || !uuid.test(id) || typeof message !== "string" ||
            !message.trim() || message.length > 16_000 ||
            (source !== undefined && source !== "voice") || (spoken !== undefined && spoken !== true) ||
            (handsFree !== undefined && handsFree !== true) ||
            Object.keys(data).some((key) => !["id", "message", "effort", "source", "spoken", "handsFree"].includes(key))) invalid();
        const text = message.trim();
        const existing = (await conversations.turns(sessionId)).find((turn) => turn.id === id);
        const pending = jobs.get(sessionId);
        if (existing) {
          if (existing.request !== text) conflict("Identificador já utilizado nesta sessão.");
        } else if (pending?.turnId !== id || pending.request !== text) {
          if (!await submit({ sessionId, id, text, level, from: deviceKind(request), source, spoken, handsFree })) return json(202, { id });
        }
        return json(202, { id });
      } else if (method === "POST" && subresource === "messages" && id && uuid.test(id) && operation === "cancel") {
        if (Object.keys(await body(request)).length) invalid();
        const job = jobs.get(sessionId);
        if (job?.turnId === id) job.controller.abort();
        else if (job || !await state.controlTurn(sessionId, id, "abort")) conflict("A geração já foi encerrada ou mudou.");
        return json(202, { id });
      } else if (method === "POST" && subresource === "messages" && id && uuid.test(id) && operation === "voice") {
        const fetchSite = request.headers.get("sec-fetch-site");
        if (fetchSite && fetchSite !== "same-origin") {
          throw new HttpError(403, "invalid_origin", "Origem da solicitação não autorizada.");
        }
        const entry = { part: "?", ahead: false };
        return speak(request, id.slice(0, 8), entry, async () => {
          // { part?: n, ahead?: true }. The text always comes from the server: the final reply (or, ahead, the first
          // sentence of the reply still being written). The client only says which part.
          const data = await body(request, 1024);
          const requested: unknown = data.part ?? 0;
          const part = typeof requested === "number" ? requested : -1;
          entry.part = Number.isSafeInteger(part) && part >= 0 && part <= 32 ? String(part) : "?";
          entry.ahead = data.ahead === true;
          if (!Number.isSafeInteger(part) || part < 0 || part > 32 || (data.ahead !== undefined && data.ahead !== true) ||
            Object.keys(data).some((key) => key !== "part" && key !== "ahead")) invalid();
          const service = voice ?? unconfigured();
          let script: string;
          if (data.ahead) {
            const turn = await activeTurn(sessionId);
            if (!turn || turn.turnId !== id || !turn.speech || part !== 0) missing();
            script = speakableText(turn.speech);
          } else {
            const current = await snapshot(sessionId);
            const turn = current.turns.find((item) => item.id === id);
            const reply = turn && finalReply(current, turn);
            if (!reply) missing();
            // Over the per-response limit, a short summary is spoken (the researcher's RESUMO when there is one).
            const note = turn.research ? await research.get(turn.research) : undefined;
            script = spokenScript(current, turn, service.caps.perResponse, note?.summary);
          }
          const parts = data.ahead ? [script] : voiceParts(script);
          const text = parts[part];
          if (!text) missing();
          const key = sessionId + "/" + id;
          return async (abort) => {
            // Read with the voice slot held: the part before this one has saved its request id by now.
            const ids = await state.stitches(key);
            const audio = await service.stream({
              text,
              ...(part > 0 ? { previousText: parts[part - 1] } : {}),
              ...(parts[part + 1] ? { nextText: parts[part + 1] } : {}),
              previousRequestIds: ids.slice(0, part).filter((item): item is string => !!item),
            }, abort);
            await state.saveStitch(key, part, audio.requestId);
            return { audio, headers: { "X-Voice-Part": String(part), "X-Voice-Parts": String(parts.length) } };
          };
        });
      } else if (subresource === "executions" && id && uuid.test(id)) {
        if (method === "GET" && operation === undefined) return json(200, await execution(sessionId, id) ?? missing());
        else if (method === "POST" && operation === "action") {
          await action(sessionId, id, await body(request));
          return json(202, { id });
        } else missing();
      } else missing();
    }
    return missing();
  }

  return async (request: Request): Promise<Response> => {
    let response: Response;
    try {
      response = await route(request);
    } catch (error) {
      if (error instanceof HttpError || error instanceof VoiceError) {
        response = json(error.status, { error: { code: error.code, message: error.message } });
      } else {
        console.error("VOID web: erro interno na API.");
        response = json(500, { error: { code: "internal_error", message: "O servidor não conseguiu atender à solicitação." } });
      }
    }
    if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    // The component preview brings its own policy; everything else here is data, never a page.
    if (!response.headers.has("Content-Security-Policy")) {
      response.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    }
    if (!response.headers.has("Referrer-Policy")) response.headers.set("Referrer-Policy", "no-referrer");
    if (options.defer && request.method !== "GET") options.defer(runtime.flush().catch(() => {}));
    return response;
  };
}

/** The same API behind a Node server, on this computer (the tests drive it this way). */
export function createWebApi(runtime: WebRuntime, port: () => number, voice: VoiceService | undefined = runtime.voice,
  voiceLog?: (line: string) => void) {
  return nodeHandler(createWebHandler(runtime, { port, voice, voiceLog }));
}

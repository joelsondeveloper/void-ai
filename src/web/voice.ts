import { createHash } from "node:crypto";
import { retryAfter } from "../models/providers/retryAfter.js";
import { ProviderUsage, voiceCaps, type VoiceCaps, type VoiceOutcome } from "./provider-usage.js";

/** Flash is the default: the fastest start. Multilingual v2 sounds more natural in pt-BR and takes longer. */
export const voiceModels = ["eleven_flash_v2_5", "eleven_multilingual_v2", "eleven_turbo_v2_5"] as const;
const maxAudio = 4 * 1024 * 1024;
const unavailable = "ElevenLabs indisponível.";

export class VoiceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

/** ElevenLabs voice_settings, per request. */
export interface VoiceSettings {
  stability: number;
  similarity_boost: number;
  style: number;
  use_speaker_boost: boolean;
  speed: number;
}
/** Natural defaults for pt-BR: a little expressive, close to the voice, no extra style (style adds latency). */
export const defaultVoiceSettings: Readonly<VoiceSettings> = Object.freeze({
  stability: 0.45, similarity_boost: 0.75, style: 0, use_speaker_boost: true, speed: 1,
});

const settingVariables = [
  ["ELEVENLABS_STABILITY", "stability", 0, 1],
  ["ELEVENLABS_SIMILARITY_BOOST", "similarity_boost", 0, 1],
  ["ELEVENLABS_STYLE", "style", 0, 1],
  ["ELEVENLABS_SPEED", "speed", 0.7, 1.2],
] as const;

function range(raw: string | undefined, min: number, max: number) {
  const text = raw?.trim();
  if (!text) return undefined;
  const value = Number(text);
  return /^\d+(?:\.\d+)?$/.test(text) && value >= min && value <= max ? value : null;
}

/** VOID_VOICE_RESPONSE_CHARS, VOID_VOICE_DAILY_CHARS, VOID_VOICE_MINUTE_REQUESTS. Missing or invalid keeps the defaults. */
export function voiceCapsFrom(env: NodeJS.ProcessEnv): VoiceCaps {
  const integer = (raw: string | undefined, fallback: number, min: number, max: number) => {
    const value = range(raw, min, max);
    return value === undefined || value === null || !Number.isInteger(value) ? fallback : value;
  };
  return {
    perResponse: integer(env.VOID_VOICE_RESPONSE_CHARS, voiceCaps.perResponse, 100, 5_000),
    daily: integer(env.VOID_VOICE_DAILY_CHARS, voiceCaps.daily, 0, 1_000_000),
    minute: integer(env.VOID_VOICE_MINUTE_REQUESTS, voiceCaps.minute, 1, 60),
    concurrent: voiceCaps.concurrent,
  };
}

export function voiceConfiguration(env: NodeJS.ProcessEnv) {
  const voice = env.ELEVENLABS_VOICE_ID?.trim() ?? "";
  const requested = env.ELEVENLABS_MODEL_ID?.trim() || voiceModels[0];
  const model = (voiceModels as readonly string[]).includes(requested) ? requested : null;
  const key = env.ELEVENLABS_API_KEY?.trim();
  const settings: VoiceSettings = { ...defaultVoiceSettings };
  const invalid: string[] = [];
  for (const [name, field, min, max] of settingVariables) {
    const value = range(env[name], min, max);
    if (value === null) invalid.push(`${name} (${min} a ${max})`);
    else if (value !== undefined) settings[field] = value;
  }
  const boost = env.ELEVENLABS_SPEAKER_BOOST?.trim().toLowerCase();
  if (boost === "true" || boost === "1" || boost === "on") settings.use_speaker_boost = true;
  else if (boost === "false" || boost === "0" || boost === "off") settings.use_speaker_boost = false;
  else if (boost) invalid.push("ELEVENLABS_SPEAKER_BOOST (true ou false)");
  const cacheMb = range(env.VOID_VOICE_CACHE_MB, 0, 64);
  const issue = invalid.length ? "Valor inválido em " + invalid.join(", ") + "." : null;
  return { voice, model, key, settings, caps: voiceCapsFrom(env), cacheBytes: Math.round((cacheMb ?? 8) * 1024 * 1024), issue,
    valid: !!key && /^[A-Za-z0-9_-]{1,64}$/.test(voice) && !!model && !issue };
}

/** One synthesis: the text, and what comes around it when a reply is spoken in parts (request stitching). */
export interface SpeakRequest {
  text: string;
  previousText?: string;
  nextText?: string;
  /** ElevenLabs request ids of the earlier parts of the same reply, at most 3. They take precedence over previousText. */
  previousRequestIds?: string[];
  /** "pcm16": raw 16 kHz 16-bit mono PCM, for the reactor (hardware/reator), which has no MP3 decoder. Default MP3. */
  format?: "mp3" | "pcm16";
}
export interface VoiceAudio {
  /** The ElevenLabs request id, for stitching the next part. Null when the provider sent none. */
  requestId: string | null;
  /** Served from the local cache: no request, no quota spent. */
  cached: boolean;
  /** The audio as it arrives. Iterate it to the end (or break): the quota reservation is closed then. */
  chunks: AsyncIterable<Uint8Array>;
}

async function readLimited(response: Response, max: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of limited(response, max)) { size += chunk.byteLength; chunks.push(chunk); }
  return Buffer.concat(chunks, size);
}

/** `cancel`: stops a read that is still waiting, which a generator's return() cannot do while it is suspended in it. */
async function* limited(response: Response, max: number, cancel?: AbortSignal): AsyncGenerator<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return;
  let size = 0, done = false;
  const stop = () => void reader.cancel().catch(() => {});
  cancel?.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) { done = true; break; }
      size += next.value.byteLength;
      if (size > max) throw new Error("Resposta acima do limite.");
      yield next.value;
    }
  } finally {
    cancel?.removeEventListener("abort", stop);
    if (!done) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** A small LRU of synthesized audio, by voice, model, settings and normalized text. Repeated phrases cost nothing. */
class AudioCache {
  private readonly entries = new Map<string, { audio: Buffer; requestId: string | null }>();
  private bytes = 0;
  constructor(private readonly limit: number) {}
  get(key: string) {
    const entry = this.entries.get(key);
    if (entry) { this.entries.delete(key); this.entries.set(key, entry); }
    return entry;
  }
  set(key: string, audio: Buffer, requestId: string | null) {
    if (audio.byteLength > this.limit) return;
    const previous = this.entries.get(key);
    if (previous) { this.bytes -= previous.audio.byteLength; this.entries.delete(key); }
    this.entries.set(key, { audio, requestId });
    this.bytes += audio.byteLength;
    for (const [oldest, entry] of this.entries) {
      if (this.bytes <= this.limit) break;
      this.entries.delete(oldest);
      this.bytes -= entry.audio.byteLength;
    }
  }
  get size() { return this.entries.size; }
}

const normalizeText = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();
const requestIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function createVoiceService(env: NodeJS.ProcessEnv, send: typeof fetch = fetch, now = Date.now, shared?: ProviderUsage) {
  const { voice, model, key, valid, settings, caps, cacheBytes } = voiceConfiguration(env);
  const usage = shared ?? new ProviderUsage(":memory:", now, caps);
  const cache = new AudioCache(cacheBytes);
  const cacheKey = (text: string, format: string) => createHash("sha256")
    .update(JSON.stringify([voice, model, settings, normalizeText(text), ...(format === "mp3" ? [] : [format])])).digest("hex");

  async function stream(request: SpeakRequest, signal: AbortSignal): Promise<VoiceAudio> {
    const { text } = request;
    if (!valid || !model || !key) throw new VoiceError(503, "voice_not_configured", "ElevenLabs sem configuração válida.");
    if (!text || text.length > caps.perResponse) {
      throw new VoiceError(422, "voice_text_limit", `Resposta fora do limite de ${caps.perResponse.toLocaleString("pt-BR")} caracteres para ElevenLabs.`);
    }
    signal.throwIfAborted();
    const pcm = request.format === "pcm16";
    const id = cacheKey(text, pcm ? "pcm16" : "mp3");
    const hit = cache.get(id);
    if (hit) return { requestId: hit.requestId, cached: true, chunks: (async function* () { yield hit.audio; })() };
    const reservation = await usage.reserveVoice(model, text.length);
    if (reservation.state === "cooldown") {
      throw new VoiceError(429, "voice_cooldown", "ElevenLabs em pausa após uma resposta de limite.");
    }
    if (reservation.state === "local_limit") {
      throw new VoiceError(429, "voice_usage_limit", "Limite local de geração de voz atingido.");
    }
    const outcome: VoiceOutcome = { failed: true, httpStatus: null, credits: null, limit: null, retryAt: null };
    let handedOver = false;
    // A failed bookkeeping write never turns audio that arrived into an error: the reservation lapses by itself.
    const finish = () => usage.finishVoice(reservation.id, outcome)
      .catch(() => console.warn("VOID: falha ao encerrar a reserva de voz."));
    try {
      const previousIds = (request.previousRequestIds ?? []).filter((item) => requestIdPattern.test(item)).slice(-3);
      const response = await send("https://api.elevenlabs.io/v1/text-to-speech/" + voice + "/stream?output_format=" + (pcm ? "pcm_16000" : "mp3_44100_128"), {
        method: "POST", redirect: "error",
        headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: pcm ? "audio/pcm" : "audio/mpeg" },
        body: JSON.stringify({
          text, model_id: model, ...(model === "eleven_multilingual_v2" ? {} : { language_code: "pt" }),
          voice_settings: settings,
          // Stitching: the intonation continues across the parts of one reply.
          ...(previousIds.length ? { previous_request_ids: previousIds }
            : request.previousText ? { previous_text: request.previousText.slice(-1_000) } : {}),
          ...(request.nextText ? { next_text: request.nextText.slice(0, 1_000) } : {}),
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      outcome.httpStatus = response.status;
      if (!response.ok) {
        let codes: unknown[] = [];
        try {
          const error = JSON.parse((await readLimited(response, 16_384)).toString("utf8"));
          codes = [error?.detail?.status, error?.detail?.code, error?.error?.code];
        } catch { /* Only allowlisted codes are used. */ }
        const quota = codes.some((code) => code === "quota_exceeded" || code === "insufficient_credits");
        if (quota || response.status === 429) {
          const time = now();
          outcome.limit = quota ? "quota" : "rate";
          outcome.retryAt = retryAfter(response.headers, time) ?? time + 5 * 60_000;
          throw new VoiceError(429, quota ? "voice_quota" : "voice_rate_limit",
            quota ? "ElevenLabs informou cota esgotada." : "ElevenLabs limitou as requisições.");
        }
        if (codes.includes("missing_permissions")) {
          throw new VoiceError(502, "voice_tts_permission", "A chave da ElevenLabs precisa da permissão Text to Speech.");
        }
        if (codes.some((code) => code === "voice_not_found" || code === "invalid_voice_id" || code === "voice_access_denied")) {
          throw new VoiceError(502, "voice_unavailable", "A voz configurada está indisponível para esta chave da ElevenLabs.");
        }
        if (response.status === 401 || response.status === 403) {
          throw new VoiceError(502, "voice_access_denied", "A ElevenLabs recusou a síntese. Confira a chave e o acesso à voz e ao modelo.");
        }
        throw new VoiceError(502, "voice_provider_error", unavailable);
      }
      const credits = response.headers.get("character-cost")?.trim();
      if (credits && /^\d+(?:\.\d+)?$/.test(credits) && Number.isFinite(Number(credits))) outcome.credits = Number(credits);
      const type = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      if (pcm ? /^(?:application\/json|text\/)/.test(type) : type !== "audio/mpeg") {
        void response.body?.cancel().catch(() => {});
        throw new Error("Tipo de áudio inválido.");
      }
      const requestId = response.headers.get("request-id")?.trim() ?? "";
      const drop = new AbortController();
      const source = limited(response, maxAudio, drop.signal);
      // The first chunk arrives before the caller answers its own client: an empty or broken stream is an error here,
      // where the reply can still fall back, and not halfway through playback.
      const first = await source.next();
      if (first.done || !first.value.byteLength) throw new Error("Áudio vazio.");
      handedOver = true;
      // An explicit iterator, not an async generator: a generator's return() before its first next() never runs its
      // body, so a reservation closed there stayed pending when the caller let go early (an aborted request).
      const parts: Uint8Array[] = [first.value];
      let sentFirst = false, closed = false;
      let closing = Promise.resolve();
      /** Closes once. Every later caller waits for the same reservation write. */
      const close = (complete: boolean) => {
        if (closed) return closing;
        closed = true;
        if (complete) outcome.failed = false;
        else { drop.abort(); void source.return(undefined).catch(() => {}); }
        if (complete) cache.set(id, Buffer.concat(parts), requestIdPattern.test(requestId) ? requestId : null);
        return closing = finish();
      };
      const finished = { done: true, value: undefined } as const;
      const iterator: AsyncIterator<Uint8Array> = {
        async next() {
          if (closed) { await closing; return finished; }
          if (!sentFirst) { sentFirst = true; return { done: false, value: first.value }; }
          try {
            const next = await source.next();
            if (closed) { await closing; return finished; }
            if (next.done) { await close(true); return finished; }
            parts.push(next.value);
            return { done: false, value: next.value };
          } catch (error) { await close(false); throw error; }
        },
        async return() { await close(false); return finished; },
      };
      const chunks: AsyncIterable<Uint8Array> = { [Symbol.asyncIterator]: () => iterator };
      return { requestId: requestIdPattern.test(requestId) ? requestId : null, cached: false, chunks };
    } catch (error) {
      if (error instanceof VoiceError) throw error;
      throw new VoiceError(502, "voice_provider_error", unavailable);
    } finally {
      if (!handedOver) await finish();
    }
  }

  /** The whole audio of one text. Kept for callers that do not stream. */
  async function speak(text: string, signal: AbortSignal): Promise<Buffer> {
    const audio = await stream({ text }, signal);
    const chunks: Uint8Array[] = [];
    try {
      for await (const chunk of audio.chunks) chunks.push(chunk);
    } catch { throw new VoiceError(502, "voice_provider_error", unavailable); }
    return Buffer.concat(chunks);
  }

  return Object.assign(speak, { stream, caps, cacheSize: () => cache.size });
}

export type VoiceService = ReturnType<typeof createVoiceService>;

/**
 * Speech to text for the reactor (hardware/reator): the chest device that has no recognizer of its own. Its phrase,
 * recorded only after the wake word or during the awake session, arrives as 16 kHz 16-bit mono PCM and becomes text
 * here. Joelson's rules (docs/research/voice-owner.md, addendum of 22/12/2026):
 * - Groq's free Whisper first, Cloudflare Workers AI's free Whisper when Groq fails or hits its limit. Never a paid
 *   engine: both accounts stay on free plans, and a limit is an error, never a charge.
 * - The audio lives only in memory for the call. It is never written, logged or put in an error message.
 * - The private mode (Whisper on the PC) never reaches this file: the reactor sends its audio to the PC directly and
 *   the server refuses audio while that mode is on.
 */

export const sttLimits = {
  sampleRate: 16_000,
  /** Shorter than this is a cough or a click, not a phrase. */
  minMs: 300,
  /** One phrase, as the reactor cuts it. */
  maxMs: 30_000,
  /** Each engine gets this long; then the next one is tried. */
  timeoutMs: 12_000,
} as const;
export const maxPcmBytes = (sttLimits.sampleRate * 2 * sttLimits.maxMs) / 1000;
export const minPcmBytes = (sttLimits.sampleRate * 2 * sttLimits.minMs) / 1000;

export type SttFailure = "limit" | "unavailable" | "rejected";

export class SttError extends Error {
  constructor(readonly engine: string, readonly reason: SttFailure, readonly status: number | null) {
    super(`STT ${engine}: ${reason}${status ? " (" + status + ")" : ""}`);
  }
}

export interface SpeechToText {
  readonly name: string;
  /** The transcript, possibly empty (silence, noise). Throws SttError, never with the audio in it. */
  transcribe(pcm: Uint8Array, signal: AbortSignal): Promise<string>;
}

/** A RIFF/WAVE header in front of the raw PCM: Whisper APIs take files, not bare samples. */
export function wav(pcm: Uint8Array, sampleRate: number = sttLimits.sampleRate): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(out.buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) out[offset + i] = value.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, 36 + pcm.byteLength, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, pcm.byteLength, true);
  out.set(pcm, 44);
  return out;
}

const failure = (status: number): SttFailure => status === 429 || status === 402 ? "limit" : status >= 500 ? "unavailable" : "rejected";

async function call(engine: string, send: typeof fetch, url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await send(url, { ...init, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(sttLimits.timeoutMs)]) });
  } catch {
    signal.throwIfAborted();
    throw new SttError(engine, "unavailable", null);
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new SttError(engine, failure(response.status), response.status);
  }
  try { return await response.json(); } catch { throw new SttError(engine, "unavailable", response.status); }
}

/** Groq's OpenAI-compatible transcription endpoint, whisper-large-v3-turbo, Portuguese. */
export function groqStt(key: string, send: typeof fetch = fetch): SpeechToText {
  return {
    name: "groq",
    async transcribe(pcm, signal) {
      const form = new FormData();
      form.append("file", new Blob([wav(pcm)], { type: "audio/wav" }), "frase.wav");
      form.append("model", "whisper-large-v3-turbo");
      form.append("language", "pt");
      form.append("temperature", "0");
      form.append("response_format", "json");
      const data = await call("groq", send, "https://api.groq.com/openai/v1/audio/transcriptions",
        { method: "POST", headers: { Authorization: "Bearer " + key }, body: form }, signal) as { text?: unknown };
      if (typeof data?.text !== "string") throw new SttError("groq", "unavailable", null);
      return data.text.trim();
    },
  };
}

/** Cloudflare Workers AI's REST API (no AI Gateway: it could log), @cf/openai/whisper-large-v3-turbo. */
export function cloudflareStt(accountId: string, token: string, send: typeof fetch = fetch): SpeechToText {
  return {
    name: "cloudflare",
    async transcribe(pcm, signal) {
      const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/openai/whisper-large-v3-turbo`;
      const data = await call("cloudflare", send, url, {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ audio: Buffer.from(wav(pcm)).toString("base64"), language: "pt", vad_filter: true }),
      }, signal) as { success?: unknown; result?: { text?: unknown } };
      if (data?.success === false || typeof data?.result?.text !== "string") throw new SttError("cloudflare", "unavailable", null);
      return data.result.text.trim();
    },
  };
}

/** The engines the environment configures, in order. Keys come only from the environment (Vercel, Sensitive). */
export function sttEngines(env: NodeJS.ProcessEnv, send: typeof fetch = fetch): SpeechToText[] {
  const engines: SpeechToText[] = [];
  const groq = env.GROQ_API_KEY?.trim();
  if (groq) engines.push(groqStt(groq, send));
  const account = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = env.CLOUDFLARE_AI_TOKEN?.trim();
  if (account && token && /^[a-f0-9]{32}$/.test(account)) engines.push(cloudflareStt(account, token, send));
  return engines;
}

export interface Transcript { text: string; engine: string; ms: number }

/**
 * The first engine that answers. A limit or an outage moves on to the next one; when all fail, the error says
 * whether it was the free limits ("limit") so the reactor can say the quota ran out until tomorrow.
 */
export async function transcribe(engines: readonly SpeechToText[], pcm: Uint8Array, signal: AbortSignal,
  now: () => number = performance.now.bind(performance)): Promise<Transcript> {
  if (!engines.length) throw new SttError("none", "unavailable", null);
  const failures: SttError[] = [];
  for (const engine of engines) {
    const started = now();
    try {
      return { text: await engine.transcribe(pcm, signal), engine: engine.name, ms: Math.round(now() - started) };
    } catch (error) {
      signal.throwIfAborted();
      failures.push(error instanceof SttError ? error : new SttError(engine.name, "unavailable", null));
    }
  }
  const limited = failures.every((item) => item.reason === "limit");
  throw new SttError(failures.map((item) => item.engine).join("+"), limited ? "limit" : "unavailable", null);
}

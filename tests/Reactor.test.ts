/**
 * The reactor (hardware/reator), stage F0 (server): the "reactor" device platform, its routes under /api/reator, the
 * speech-to-text chain (Groq's free Whisper, then Cloudflare's) and the rules of docs/research/voice-owner.md, addendum
 * of 22/12/2026: audio only in memory, never stored or logged; private mode refuses audio; never a paid engine; the
 * reactor never runs an action. No network, no model and no hardware are touched here.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { MainMessage } from "../src/agents/MainAgent.js";
import { cloudflareStt, groqStt, maxPcmBytes, minPcmBytes, SttError, sttEngines, transcribe, wav, type SpeechToText } from "../src/reactor/stt.js";
import { pcmOf } from "../scripts/reactor-sim.js";
import { wer, words } from "../scripts/reactor-stt-bench.js";
import { createWebHandler } from "../src/web/api.js";
import { createWebRuntime } from "../src/web/runtime.js";
import type { SpeakRequest, VoiceService } from "../src/web/voice.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const site = "void.example";
const marker = "AUDIO-DO-JOELSON-NAO-GUARDAR!";

/** One second of "audio" whose bytes spell a marker, so a copy of it anywhere can be found. */
function phrase(ms = 1_000): Uint8Array {
  const bytes = new Uint8Array((16_000 * 2 * ms) / 1000);
  const text = Buffer.from(marker);
  for (let i = 0; i < bytes.length; i++) bytes[i] = text[i % text.length]!;
  return bytes;
}

function fakeEngine(name: string, answer: string | number, calls: Uint8Array[] = []): SpeechToText {
  return {
    name,
    async transcribe(pcm) {
      calls.push(pcm.slice());
      if (typeof answer === "number") throw new SttError(name, answer === 429 ? "limit" : "unavailable", answer);
      return answer;
    },
  };
}

// --- STT ------------------------------------------------------------------------------------------------------

test("the PCM goes out as a 16 kHz mono 16-bit WAV", () => {
  const pcm = new Uint8Array([1, 2, 3, 4]);
  const file = wav(pcm);
  const view = new DataView(file.buffer);
  assert.equal(Buffer.from(file.slice(0, 4)).toString(), "RIFF");
  assert.equal(Buffer.from(file.slice(8, 16)).toString(), "WAVEfmt ");
  assert.equal(view.getUint16(22, true), 1, "mono");
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 4);
  assert.deepEqual([...file.slice(44)], [1, 2, 3, 4]);
  assert.equal(minPcmBytes, 9_600);
  assert.equal(maxPcmBytes, 960_000);
});

test("Groq first; a limit or an outage moves to Cloudflare; both limited says so; nothing paid exists to fall to", async () => {
  const signal = new AbortController().signal;
  const pcm = phrase();
  assert.deepEqual(await transcribe([fakeEngine("groq", " oi "), fakeEngine("cloudflare", "x")], pcm, signal).then(({ text, engine }) => ({ text, engine })),
    { text: " oi ", engine: "groq" });
  const fallback = await transcribe([fakeEngine("groq", 429), fakeEngine("cloudflare", "que horas são")], pcm, signal);
  assert.equal(fallback.engine, "cloudflare");
  assert.equal((await transcribe([fakeEngine("groq", 503), fakeEngine("cloudflare", "ok")], pcm, signal)).engine, "cloudflare");
  await assert.rejects(transcribe([fakeEngine("groq", 429), fakeEngine("cloudflare", 429)], pcm, signal),
    (error: unknown) => error instanceof SttError && error.reason === "limit");
  await assert.rejects(transcribe([fakeEngine("groq", 429), fakeEngine("cloudflare", 500)], pcm, signal),
    (error: unknown) => error instanceof SttError && error.reason === "unavailable");
  await assert.rejects(transcribe([], pcm, signal), (error: unknown) => error instanceof SttError && error.engine === "none");
});

test("the engines call the free endpoints with the key only in the header, and their errors never carry the audio", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  let answer: Response = Response.json({ text: " que horas são " });
  const send: typeof fetch = async (input, init) => { calls.push({ url: String(input), init: init! }); return answer; };
  const pcm = phrase(400);
  assert.equal(await groqStt("gsk_teste", send).transcribe(pcm, new AbortController().signal), "que horas são");
  assert.equal(calls[0]!.url, "https://api.groq.com/openai/v1/audio/transcriptions");
  assert.equal(new Headers(calls[0]!.init.headers).get("authorization"), "Bearer gsk_teste");
  const form = calls[0]!.init.body as FormData;
  assert.equal(form.get("model"), "whisper-large-v3-turbo");
  assert.equal(form.get("language"), "pt");
  assert.equal((form.get("file") as Blob).size, 44 + pcm.byteLength);
  assert.equal(calls[0]!.init.redirect, "error");

  answer = Response.json({ success: true, result: { text: "abre o spotify" } });
  const account = "0123456789abcdef0123456789abcdef";
  assert.equal(await cloudflareStt(account, "cf_teste", send).transcribe(pcm, new AbortController().signal), "abre o spotify");
  assert.equal(calls[1]!.url, `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/openai/whisper-large-v3-turbo`);
  const sent = JSON.parse(String(calls[1]!.init.body)) as { audio: string; language: string };
  assert.equal(sent.language, "pt");
  assert.deepEqual(Buffer.from(sent.audio, "base64").subarray(44), Buffer.from(pcm));
  assert.ok(!calls[1]!.url.includes("gateway.ai.cloudflare.com"), "no AI Gateway: it could log the audio");

  answer = new Response(marker, { status: 429 });
  const failed = await groqStt("gsk_teste", send).transcribe(pcm, new AbortController().signal).catch((error: unknown) => error);
  assert.ok(failed instanceof SttError && failed.reason === "limit");
  assert.ok(!String(failed.message).includes(marker));
});

test("the engines come only from the environment, in order; a malformed Cloudflare account is left out", () => {
  assert.deepEqual(sttEngines({}).map(({ name }) => name), []);
  assert.deepEqual(sttEngines({ GROQ_API_KEY: "gsk", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", CLOUDFLARE_AI_TOKEN: "t" })
    .map(({ name }) => name), ["groq", "cloudflare"]);
  assert.deepEqual(sttEngines({ CLOUDFLARE_ACCOUNT_ID: "../outra-conta", CLOUDFLARE_AI_TOKEN: "t" }).map(({ name }) => name), []);
});

test("the simulator takes only the WAV the reactor records: 16 kHz, mono, 16-bit PCM", () => {
  const pcm = phrase(300);
  assert.deepEqual(Buffer.from(pcmOf(Buffer.from(wav(pcm)))), Buffer.from(pcm));
  const stereo = Buffer.from(wav(pcm));
  stereo.writeUInt16LE(2, 22);
  assert.throws(() => pcmOf(stereo), /16 kHz, mono, 16 bits/);
  assert.throws(() => pcmOf(Buffer.from("nada disso")), /Não é um WAV/);
});

test("the F2 bench scores words without case, accents or punctuation", () => {
  assert.deepEqual(words("Que horas SÃO?"), ["que", "horas", "sao"]);
  assert.equal(wer("abre o spotify", "Abre o Spotify."), 0);
  assert.equal(wer("abre o spotify", "abre spotify"), 1 / 3);
  assert.equal(wer("toca a playlist", "toca a play list"), 2 / 3);
  assert.equal(wer("", ""), 0);
});

// --- API ------------------------------------------------------------------------------------------------------

function fakeVoice(requests: SpeakRequest[]): VoiceService {
  return {
    caps: { perResponse: 2_500 },
    async stream(request: SpeakRequest) {
      requests.push(request);
      return { requestId: null, cached: false, chunks: (async function* () { yield new Uint8Array(3_200); })() };
    },
  } as unknown as VoiceService;
}

function host(t: TestContext, stt: SpeechToText[], voiceRequests: SpeakRequest[] = []) {
  const directory = tempDirectory("void-reator-");
  const runtime = createWebRuntime({ filename: join(directory, "web.sqlite"), mockDelay: 0, periodicPurge: false,
    push: { configured: false, token: () => undefined, async wake() { return false; } }, spotify: null, desktopOptions: { waitMs: 300, pollMs: 10 } });
  const handler = createWebHandler(runtime, { hosted: true, stt, voice: fakeVoice(voiceRequests) });
  t.after(() => runtime.close());
  const send = (path: string, method = "GET", payload?: object) =>
    handler(new Request("https://" + site + path, { method, headers: { host: site, ...(method === "GET" ? {} : { origin: "https://" + site }),
      ...(payload ? { "content-type": "application/json" } : {}) }, ...(payload ? { body: JSON.stringify(payload) } : {}) }));
  const device = (path: string, token: string | undefined, payload: object | Uint8Array, headers: Record<string, string> = {}) =>
    handler(new Request(`https://${site}${path}`, { method: "POST",
      headers: { host: site, "content-type": payload instanceof Uint8Array ? "audio/L16; rate=16000" : "application/json",
        ...(token ? { authorization: "Bearer " + token } : {}), ...headers },
      body: (payload instanceof Uint8Array ? payload : JSON.stringify(payload)) as BodyInit }));
  const pair = async (platform: string, capabilities: string[], name = "Reator") => {
    const { code } = await (await send("/api/desktop/pairing", "POST", {})).json() as { code: string };
    return device("/api/desktop/link/pair", undefined, { code, name, platform, capabilities });
  };
  const reply = async (token: string, id: string) => {
    for (let i = 0; i < 400; i++) {
      const state = await (await device("/api/reator/reply", token, { id })).json() as { status: string; text?: string; parts?: number };
      if (state.status !== "running") return state;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    throw new Error("the turn never ended");
  };
  return { runtime, directory, send, device, pair, reply };
}

test("the reactor pairs with the six digits as a device that declares no capability, and the two token worlds stay apart", async (t) => {
  const { device, pair } = host(t, []);
  assert.equal((await pair("reactor", ["web"])).status, 400, "a reactor runs nothing");
  const reactor = await (await pair("reactor", [])).json() as { token: string; deviceId: string };
  assert.match(reactor.token, /^vdl_/);
  const pc = await (await pair("windows", ["web", "apps"], "PC")).json() as { token: string };
  assert.equal((await device("/api/desktop/link/next", reactor.token, {})).status, 401, "the reactor never takes actions");
  assert.equal((await device("/api/reator/hello", pc.token, {})).status, 401, "a Link is not a reactor");
  assert.equal((await device("/api/reator/hello", undefined, {})).status, 401);
  const hello = await (await device("/api/reator/hello", reactor.token, { firmware: "0.1.0", battery: 87 })).json();
  assert.deepEqual(hello, { deviceId: reactor.deviceId, name: "Reator", private: false, stt: false, voice: true });
  assert.equal((await device("/api/reator/hello", reactor.token, { senha: "x" })).status, 400);
});

test("a spoken phrase becomes a turn in the reactor's own session, and its answer comes back as text and 16 kHz PCM", async (t) => {
  const heard: Uint8Array[] = [];
  const voiceRequests: SpeakRequest[] = [];
  const { runtime, device, pair, reply } = host(t, [fakeEngine("groq", 429), fakeEngine("cloudflare", "que horas são", heard)], voiceRequests);
  const { token, deviceId } = await (await pair("reactor", [])).json() as { token: string; deviceId: string };
  const id = randomUUID();
  const response = await device("/api/reator/turn", token, phrase(), { "x-turn-id": id });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { id, heard: "que horas são", engine: "cloudflare" });
  assert.equal(heard.length, 1);
  assert.ok(await runtime.conversations.hasSession(deviceId), "the session is the device's");
  const done = await reply(token, id);
  assert.equal(done.status, "done");
  assert.ok(done.text && done.parts && done.parts >= 1);
  const voice = await device("/api/reator/voice", token, { id, part: 0 });
  assert.equal(voice.status, 200);
  assert.equal(voice.headers.get("content-type"), "audio/L16; rate=16000; channels=1");
  assert.equal((await voice.arrayBuffer()).byteLength, 3_200);
  assert.equal(voiceRequests[0]!.format, "pcm16");
  // The same id with the same text is the same turn; with another text it is a conflict.
  assert.equal((await device("/api/reator/turn", token, { id, text: "que horas são" })).status, 202);
  assert.equal((await device("/api/reator/turn", token, { id, text: "outra coisa" })).status, 409);
  const unknown = randomUUID();
  assert.deepEqual(await (await device("/api/reator/reply", token, { id: unknown })).json(), { id: unknown, status: "none" });
});

test("the audio is never stored or logged: not in the database files, not in any console line", async (t) => {
  const { directory, device, pair, reply } = host(t, [fakeEngine("groq", "abre a agenda")]);
  const { token } = await (await pair("reactor", [])).json() as { token: string };
  const lines: string[] = [];
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const level of ["log", "warn", "error", "info"] as const) console[level] = (...items: unknown[]) => { lines.push(items.map(String).join(" ")); };
  try {
    const id = randomUUID();
    assert.equal((await device("/api/reator/turn", token, phrase(2_000), { "x-turn-id": id })).status, 202);
    await reply(token, id);
  } finally { Object.assign(console, originals); }
  assert.ok(!lines.some((line) => line.includes(marker)));
  for (const file of readdirSync(directory)) {
    assert.ok(!readFileSync(join(directory, file)).includes(Buffer.from(marker)), file);
  }
});

test("private mode: the server refuses the audio and never calls a cloud engine, while a phrase transcribed on the PC still works", async (t) => {
  const calls: Uint8Array[] = [];
  const { send, device, pair, reply } = host(t, [fakeEngine("groq", "x", calls)]);
  const { token } = await (await pair("reactor", [])).json() as { token: string };
  assert.deepEqual(await (await send("/api/desktop/reactor", "POST", { private: true })).json(), { private: true, engines: ["groq"] });
  assert.equal((await (await device("/api/reator/hello", token, {})).json() as { private: boolean }).private, true);
  const refused = await device("/api/reator/turn", token, phrase(), { "x-turn-id": randomUUID() });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json() as { error: { code: string } }).error.code, "private_mode");
  assert.equal(calls.length, 0);
  const id = randomUUID();
  assert.equal((await device("/api/reator/turn", token, { id, text: "que horas são" })).status, 202);
  assert.equal((await reply(token, id)).status, "done");
  assert.equal((await send("/api/desktop/reactor", "POST", { private: "sim" })).status, 400);
  assert.deepEqual(await (await send("/api/desktop/reactor", "POST", { private: false })).json(), { private: false, engines: ["groq"] });
});

test("too short, too long, the free limits over and no engine configured each answer with their own code", async (t) => {
  const { device, pair } = host(t, [fakeEngine("groq", 429), fakeEngine("cloudflare", 429)]);
  const { token } = await (await pair("reactor", [])).json() as { token: string };
  const turn = (pcm: Uint8Array) => device("/api/reator/turn", token, pcm, { "x-turn-id": randomUUID() });
  assert.equal((await turn(phrase(100))).status, 400);
  assert.equal((await turn(new Uint8Array(maxPcmBytes + 2))).status, 413);
  const limited = await turn(phrase());
  assert.equal(limited.status, 429);
  assert.equal((await limited.json() as { error: { code: string } }).error.code, "stt_limit");
  assert.equal((await device("/api/reator/turn", token, phrase(), {})).status, 400, "the turn id is required");

  const none = host(t, []);
  const other = await (await none.pair("reactor", [])).json() as { token: string };
  const unconfigured = await none.device("/api/reator/turn", other.token, phrase(), { "x-turn-id": randomUUID() });
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json() as { error: { code: string } }).error.code, "stt_not_configured");
});

test("the reactor is never the device an action runs on", async (t) => {
  const { runtime, pair } = host(t, []);
  await pair("reactor", []);
  assert.equal(await runtime.desktop.hasDevice(), false, "a reactor alone is no Void Link");
  const messages: MainMessage[] = [];
  await runtime.main.run({ sessionId: "s", message: "abre o youtube", from: "computer", context: { executionId: "e-" + randomUUID(),
    signal: new AbortController().signal, permissions: runtime.permissions, budgetLimit: 0, metadata: {} } }, (m) => { messages.push(m); });
  assert.ok(!(await runtime.desktop.store.recentLog(20)).some(({ event }) => event === "requested"));
});

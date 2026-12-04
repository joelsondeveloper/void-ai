import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderUsage } from "../src/web/provider-usage.js";
import { createVoiceService, defaultVoiceSettings, voiceCapsFrom, voiceConfiguration, VoiceError } from "../src/web/voice.js";

const env = { ELEVENLABS_API_KEY: "mock-key", ELEVENLABS_VOICE_ID: "BrazilVoice" };
const signal = new AbortController().signal;
const mp3 = (bytes = [0xff], headers: Record<string, string> = {}) =>
  new Response(new Uint8Array(bytes), { headers: { "Content-Type": "audio/mpeg", ...headers } });
type Call = { url: string; body: Record<string, unknown> };
function recorder(reply: (call: Call) => Response | Promise<Response> = () => mp3()) {
  const calls: Call[] = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> };
    calls.push(call);
    return reply(call);
  }) as typeof fetch;
  return { calls, send };
}
async function collect(chunks: AsyncIterable<Uint8Array>) {
  const out: number[] = [];
  for await (const chunk of chunks) out.push(...chunk);
  return out;
}

test("voice_settings come from ELEVENLABS_* with natural pt-BR defaults, validated", async () => {
  const { calls, send } = recorder();
  await createVoiceService(env, send)("Olá.", signal);
  assert.deepEqual(calls[0]?.body.voice_settings, { ...defaultVoiceSettings });
  assert.equal(calls[0]?.url, "https://api.elevenlabs.io/v1/text-to-speech/BrazilVoice/stream?output_format=mp3_44100_128");
  const custom = { ...env, ELEVENLABS_STABILITY: "0.3", ELEVENLABS_SIMILARITY_BOOST: "0.9", ELEVENLABS_STYLE: "0.2",
    ELEVENLABS_SPEAKER_BOOST: "false", ELEVENLABS_SPEED: "1.1" };
  await createVoiceService(custom, send)("Olá.", signal);
  assert.deepEqual(calls[1]?.body.voice_settings, { stability: 0.3, similarity_boost: 0.9, style: 0.2, use_speaker_boost: false, speed: 1.1 });
  for (const [name, value] of [["ELEVENLABS_STABILITY", "1.5"], ["ELEVENLABS_SPEED", "2"], ["ELEVENLABS_SPEED", "0.5"],
    ["ELEVENLABS_STYLE", "-1"], ["ELEVENLABS_SIMILARITY_BOOST", "alto"], ["ELEVENLABS_SPEAKER_BOOST", "talvez"]] as const) {
    const config = voiceConfiguration({ ...env, [name]: value });
    assert.equal(config.valid, false, name + "=" + value);
    assert.match(config.issue ?? "", new RegExp(name));
    assert.doesNotMatch(config.issue ?? "", /mock-key/);
  }
  await assert.rejects(createVoiceService({ ...env, ELEVENLABS_SPEED: "9" }, send)("Olá.", signal), { code: "voice_not_configured" });
});

test("the model is chosen from the allowed list, flash by default; multilingual drops the language code", async () => {
  const { calls, send } = recorder();
  await createVoiceService(env, send)("Um.", signal);
  await createVoiceService({ ...env, ELEVENLABS_MODEL_ID: "eleven_multilingual_v2" }, send)("Dois.", signal);
  assert.equal(calls[0]?.body.model_id, "eleven_flash_v2_5");
  assert.equal(calls[0]?.body.language_code, "pt");
  assert.equal(calls[1]?.body.model_id, "eleven_multilingual_v2");
  assert.equal("language_code" in (calls[1]?.body ?? {}), false);
  assert.equal(voiceConfiguration({ ...env, ELEVENLABS_MODEL_ID: "eleven_v9_paid" }).valid, false);
});

test("stitching: earlier request ids win over previous_text, next_text continues the intonation", async () => {
  const { calls, send } = recorder(() => mp3([0xff], { "request-id": "req_1" }));
  const voice = createVoiceService(env, send);
  const first = await voice.stream({ text: "Primeira parte.", nextText: "Segunda parte." }, signal);
  assert.equal(first.requestId, "req_1");
  await collect(first.chunks);
  await collect((await voice.stream({ text: "Segunda parte.", previousText: "Primeira parte.", previousRequestIds: ["req_1", "bad id!", "a", "b", "c"] }, signal)).chunks);
  await collect((await voice.stream({ text: "Terceira.", previousText: "Segunda parte." }, signal)).chunks);
  assert.equal(calls[0]?.body.next_text, "Segunda parte.");
  assert.equal("previous_text" in (calls[0]?.body ?? {}), false);
  assert.deepEqual(calls[1]?.body.previous_request_ids, ["a", "b", "c"], "at most 3, malformed ids dropped");
  assert.equal("previous_text" in (calls[1]?.body ?? {}), false, "ignored by ElevenLabs when ids are sent");
  assert.equal(calls[2]?.body.previous_text, "Segunda parte.");
  const unsafe = recorder(() => mp3([0xff], { "request-id": "<script>" }));
  assert.equal((await createVoiceService(env, unsafe.send).stream({ text: "Oi." }, signal)).requestId, null);
});

test("streaming hands over the first chunk before the provider finishes, and closes the reservation at the end", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(new Uint8Array([1, 2]));
      await gate;
      controller.enqueue(new Uint8Array([3]));
      controller.close();
    },
  });
  let clock = 0;
  const usage = new ProviderUsage(":memory:", () => clock);
  let calls = 0;
  const voice = createVoiceService(env, async () => ++calls === 1
    ? new Response(body, { headers: { "Content-Type": "audio/mpeg" } }) : mp3(), () => clock, usage);
  const audio = await voice.stream({ text: "Em partes." }, signal);
  const iterator = audio.chunks[Symbol.asyncIterator]();
  assert.deepEqual([...(await iterator.next()).value!], [1, 2], "first chunk before the rest exists");
  await assert.rejects(voice("Outra ao mesmo tempo.", signal), { code: "voice_usage_limit" }, "still reserved while streaming");
  release();
  assert.deepEqual([...(await iterator.next()).value!], [3]);
  assert.equal((await iterator.next()).done, true);
  await voice("Depois do fim.", signal);
  assert.equal((await usage.report("elevenlabs", [])).totals.failed, 0);
  await usage.close();
});

// A caller can let go of the audio before reading anything: the request was aborted between the provider's first chunk
// and the answer to the browser. An async generator's return() before its first next() never runs its body, so a
// reservation closed only in that body stayed "pending" and refused every request for the 15 s lease.
test("a caller that lets go before reading the first chunk still closes the reservation and cancels the provider", async () => {
  let clock = 0;
  const usage = new ProviderUsage(":memory:", () => clock);
  let cancelled = 0, calls = 0;
  const voice = createVoiceService(env, async () => ++calls === 1
    ? new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1])); }, cancel() { cancelled++; } }),
      { headers: { "Content-Type": "audio/mpeg" } })
    : mp3(), () => clock, usage);
  const abandoned = await voice.stream({ text: "Abandonada." }, signal);
  await abandoned.chunks[Symbol.asyncIterator]().return?.();
  assert.equal((await usage.report("elevenlabs", [])).totals.pending, 0, "no reservation left pending");
  assert.equal(cancelled, 1, "the provider stream was cancelled");
  await voice("Logo em seguida.", signal);
  assert.equal(calls, 2, "the next request is not refused as concurrent");
  // The same when the caller starts reading and stops before the end.
  const second = createVoiceService(env, async () => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([2])); } }),
    { headers: { "Content-Type": "audio/mpeg" } }), () => clock, usage);
  const partial = await second.stream({ text: "Pela metade." }, signal);
  const iterator = partial.chunks[Symbol.asyncIterator]();
  await iterator.next();
  await iterator.return?.();
  assert.equal((await usage.report("elevenlabs", [])).totals.pending, 0);
  assert.equal((await iterator.next()).done, true, "nothing after return()");
  await usage.close();
});

test("an empty or oversized stream is an error before playback, never a broken half", async () => {
  for (const response of [
    () => new Response(new ReadableStream({ start(c) { c.close(); } }), { headers: { "Content-Type": "audio/mpeg" } }),
    () => new Response(new Uint8Array(0), { headers: { "Content-Type": "audio/mpeg" } }),
  ]) {
    await assert.rejects(createVoiceService(env, async () => response()).stream({ text: "Oi." }, signal), { code: "voice_provider_error" });
  }
  const big = createVoiceService(env, async () => mp3(Array(4 * 1024 * 1024 + 1).fill(0)));
  await assert.rejects(big("Grande.", signal), { code: "voice_provider_error" });
});

// The cache belongs to one service, whose voice, model and settings are fixed by its environment. The key still
// includes them (a configuration change never replays old audio), but within one service only the text varies.
test("the audio cache serves repeated phrases without a request or quota", async () => {
  const { calls, send } = recorder(() => mp3([7, 7], { "request-id": "req_9" }));
  let clock = 0;
  const usage = new ProviderUsage(":memory:", () => clock);
  const voice = createVoiceService(env, send, () => clock, usage);
  assert.deepEqual([...await voice("Pronto,   feito.", signal)], [7, 7]);
  const again = await voice.stream({ text: "Pronto, feito." }, signal);
  assert.equal(again.cached, true);
  assert.equal(again.requestId, "req_9");
  assert.deepEqual(await collect(again.chunks), [7, 7]);
  assert.equal(calls.length, 1, "whitespace-normalized text hits the cache");
  assert.equal((await usage.voiceLimits()).daily.used, "Pronto,   feito.".length, "a hit spends no characters");
  // Another configuration is another service with its own cache: the audio is synthesized again.
  const other = createVoiceService({ ...env, ELEVENLABS_SPEED: "1.1" }, send, () => clock, usage);
  await other("Pronto, feito.", signal);
  assert.equal(calls.length, 2);
  // A failed synthesis is never cached.
  let fail = true;
  const flaky = createVoiceService(env, async () => fail ? Response.json({}, { status: 500 }) : mp3(), () => clock, usage);
  await assert.rejects(flaky("Falhou.", signal));
  fail = false;
  await flaky("Falhou.", signal);
  await usage.close();
});

test("the cache keeps its byte limit (VOID_VOICE_CACHE_MB) and 0 turns it off", async () => {
  const { calls, send } = recorder(() => mp3(Array(400_000).fill(1)));
  const small = createVoiceService({ ...env, VOID_VOICE_CACHE_MB: "1" }, send);
  for (const text of ["Um.", "Dois.", "Três."]) await small(text, signal);
  assert.equal(small.cacheSize(), 2, "the oldest entry was evicted");
  await small("Um.", signal);
  assert.equal(calls.length, 4, "evicted text is synthesized again");
  const off = createVoiceService({ ...env, VOID_VOICE_CACHE_MB: "0" }, send);
  await off("Um.", signal);
  await off("Um.", signal);
  assert.equal(off.cacheSize(), 0);
  assert.equal(calls.length, 6);
});

test("voice limits are configurable by VOID_VOICE_*, keep the defaults, and the per-response cap applies", async () => {
  assert.deepEqual(voiceCapsFrom({}), { perResponse: 2_000, daily: 6_000, minute: 6, concurrent: 1 });
  assert.deepEqual(voiceCapsFrom({ VOID_VOICE_RESPONSE_CHARS: "500", VOID_VOICE_DAILY_CHARS: "100000", VOID_VOICE_MINUTE_REQUESTS: "12" }),
    { perResponse: 500, daily: 100_000, minute: 12, concurrent: 1 });
  assert.deepEqual(voiceCapsFrom({ VOID_VOICE_RESPONSE_CHARS: "50", VOID_VOICE_DAILY_CHARS: "-1", VOID_VOICE_MINUTE_REQUESTS: "1.5" }),
    { perResponse: 2_000, daily: 6_000, minute: 6, concurrent: 1 }, "out of range keeps the default");
  let clock = 0;
  const limited = { ...env, VOID_VOICE_RESPONSE_CHARS: "100", VOID_VOICE_DAILY_CHARS: "150", VOID_VOICE_MINUTE_REQUESTS: "2" };
  const caps = voiceCapsFrom(limited);
  const usage = new ProviderUsage(":memory:", () => clock, caps);
  const voice = createVoiceService(limited, async () => mp3(), () => clock, usage);
  await assert.rejects(voice("x".repeat(101), signal), (error: unknown) => error instanceof VoiceError && error.code === "voice_text_limit" && /100/.test(error.message));
  await voice("a".repeat(100), signal);
  await assert.rejects(voice("b".repeat(60), signal), { code: "voice_usage_limit" }, "daily characters");
  await voice("c".repeat(40), signal);
  await assert.rejects(voice("d", signal), { code: "voice_usage_limit" }, "two requests per minute");
  assert.equal((await usage.voiceLimits()).daily.limit, 150);
  assert.equal((await usage.voiceLimits()).perResponse, 100);
  await usage.close();
});

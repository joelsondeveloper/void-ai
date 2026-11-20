import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Snapshot, Turn } from "../src/web/contracts.js";
import { localSample, RemoteVoiceError, VoiceController, type RemoteRequest, type VoiceState } from "../web/app/voice-controller.js";

const voice = (name: string): SpeechSynthesisVoice => ({ name, lang: "pt-BR", localService: true, voiceURI: name, default: false });
class SpeechMock extends EventTarget {
  voices: SpeechSynthesisVoice[] = [voice("Daniel")];
  spoken: SpeechSynthesisUtterance[] = [];
  cancelled = 0;
  getVoices() { return this.voices; }
  speak(utterance: SpeechSynthesisUtterance) { this.spoken.push(utterance); }
  cancel() { this.cancelled++; }
}
function audioMock(parts?: number) {
  const audio = {
    volume: 1, playbackRate: 1,
    onplaying: null as HTMLAudioElement["onplaying"], onended: null as HTMLAudioElement["onended"], onerror: null as HTMLAudioElement["onerror"],
    async play() {},
  };
  let disposed = 0;
  return { audio, ...(parts ? { parts } : {}), dispose() { disposed++; }, disposed: () => disposed };
}
type Audio = ReturnType<typeof audioMock>;
const fire = (remote: Audio, name: "onplaying" | "onended") => remote.audio[name]?.call(remote.audio as unknown as GlobalEventHandlers, new Event(name));
const end = (utterance: SpeechSynthesisUtterance) => utterance.onend?.(new Event("end") as SpeechSynthesisEvent);

function setup(load?: (request: RemoteRequest, key: string) => Promise<Audio>) {
  const engine = new SpeechMock();
  let state!: VoiceState;
  const requests: (RemoteRequest & { key: string })[] = [];
  const controller = new VoiceController(engine, (text) => ({ text }) as SpeechSynthesisUtterance, (next) => { state = next; },
    load ? async (_session, key, _signal, request) => { requests.push({ ...request, key }); return load(request, key); } : undefined);
  controller.configure({ enabled: true });
  controller.selectSession("a");
  return { controller, engine, requests, state: () => state };
}
const turn = (id: string, response: string | null, extra: Partial<Turn> = {}): Turn =>
  ({ id, response, request: "Pergunta", executionId: null, failure: null, model: null, ...extra });
const snapshot = (turns: Turn[], active: Snapshot["active"] = null): Snapshot =>
  ({ sessionId: "a", turns, active, executions: [], notices: [] });
const reply = "Primeira frase. Segunda frase com mais detalhes. Terceira.";

test("ElevenLabs plays a reply part by part, asking the server for each part in order", async () => {
  const remotes: Audio[] = [];
  const { controller, requests, state } = setup(async () => { const remote = audioMock(2); remotes.push(remote); return remote; });
  controller.observe(snapshot([]));
  controller.observe(snapshot([turn("t", reply)]));
  await setImmediate();
  fire(remotes[0]!, "onplaying");
  assert.equal(state().playback, "speaking");
  fire(remotes[0]!, "onended");
  await setImmediate();
  assert.deepEqual(requests.map(({ part, ahead }) => [part, !!ahead]), [[0, false], [1, false]]);
  assert.equal(state().playback, "speaking", "no flicker between parts");
  fire(remotes[1]!, "onended");
  assert.equal(state().playback, "idle");
  assert.equal(remotes[0]!.disposed(), 1);
  assert.equal(requests.length, 2, "the server said two parts");
});

test("speaking ahead: the first sentence starts while the reply is written and the rest follows the final reply", async () => {
  const remotes: Audio[] = [];
  const { controller, requests } = setup(async () => { const remote = audioMock(); remotes.push(remote); return remote; });
  controller.observe(snapshot([]));
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, draft: "Primeira frase. Seg", speech: "Primeira frase." }));
  await setImmediate();
  assert.deepEqual(requests.map(({ part, ahead }) => [part, !!ahead]), [[0, true]]);
  // The same speech in the next snapshot does not start again.
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, speech: "Primeira frase." }));
  fire(remotes[0]!, "onplaying");
  fire(remotes[0]!, "onended");
  await setImmediate();
  assert.equal(requests.length, 1, "waits for the final reply at the end of the first sentence");
  controller.observe(snapshot([turn("t", reply)]));
  await setImmediate();
  assert.deepEqual(requests.map(({ part, ahead }) => [part, !!ahead]), [[0, true], [1, false]], "continues with part 1 of the final");
});

// The ahead request answers X-Voice-Parts: 1 (only the first sentence exists then). When the final reply arrived while
// that request was still loading, the job was no longer "ahead" by the time the answer came, and the 1 became the
// count of the whole reply: only the first sentence was spoken.
test("speaking ahead: a final reply that arrives while the ahead audio is still loading is spoken to the end", async () => {
  const remotes: Audio[] = [];
  let answerAhead!: (audio: Audio) => void;
  const { controller, requests, state } = setup(({ ahead }) => {
    if (ahead) return new Promise<Audio>((resolve) => { answerAhead = resolve; });
    const remote = audioMock(2);
    remotes.push(remote);
    return Promise.resolve(remote);
  });
  controller.observe(snapshot([]));
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, speech: "Primeira frase." }));
  await setImmediate();
  controller.observe(snapshot([turn("t", reply)]));
  const ahead = audioMock(1);
  answerAhead(ahead);
  await setImmediate();
  fire(ahead, "onplaying");
  fire(ahead, "onended");
  await setImmediate();
  assert.deepEqual(requests.map(({ part, ahead: early }) => [part, !!early]), [[0, true], [1, false]], "goes on with part 1 of the final");
  fire(remotes[0]!, "onplaying");
  assert.equal(state().playback, "speaking");
  fire(remotes[0]!, "onended");
  assert.equal(state().playback, "idle", "the reply's two parts were spoken");
  assert.equal(requests.length, 2);
});

test("speaking ahead stops and starts over when the final reply begins differently", async () => {
  const remotes: Audio[] = [];
  const { controller, requests } = setup(async () => { const remote = audioMock(); remotes.push(remote); return remote; });
  controller.observe(snapshot([]));
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, speech: "Anotei tudo." }));
  await setImmediate();
  fire(remotes[0]!, "onplaying");
  controller.observe(snapshot([turn("t", "Não anotei nada ainda. Quer que eu guarde?")]));
  await setImmediate();
  assert.equal(remotes[0]!.disposed(), 1, "the ahead sentence is cut");
  assert.deepEqual(requests.map(({ part, ahead }) => [part, !!ahead]), [[0, true], [0, false]], "the final is spoken from its start");
});

test("an ahead sentence ElevenLabs could not synthesize waits for the final reply and speaks it remotely from the start", async () => {
  const remotes: Audio[] = [];
  const { controller, engine, requests, state } = setup(async ({ ahead }) => {
    if (ahead) throw new RemoteVoiceError("Não encontrado.", "not_found");
    const remote = audioMock(1);
    remotes.push(remote);
    return remote;
  });
  controller.observe(snapshot([]));
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, speech: "Primeira frase." }));
  await setImmediate();
  assert.equal(engine.spoken.length, 0, "no switch to the browser voice");
  assert.equal(state().error, "");
  controller.observe(snapshot([turn("t", reply)]));
  await setImmediate();
  assert.deepEqual(requests.map(({ part, ahead }) => [part, !!ahead]), [[0, true], [0, false]]);
  fire(remotes[0]!, "onplaying");
  assert.equal(state().playingProvider, "elevenlabs");
});

test("speaking ahead stops when the turn fails or turns out to be noise", async () => {
  const { controller, engine, state } = setup();
  controller.observe(snapshot([]));
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, speech: "Vou responder." }));
  assert.equal(engine.spoken[0]?.text, "Vou responder.");
  controller.observe(snapshot([turn("t", null, { failure: "http" })]));
  assert.equal(engine.cancelled, 1);
  assert.equal(state().playback, "idle");
  controller.observe(snapshot([turn("t", null, { failure: "http" })]));
  assert.equal(engine.spoken.length, 1);
});

test("the local voice speaks ahead too, then one sentence at a time", () => {
  const { controller, engine, state } = setup();
  controller.observe(snapshot([]));
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, speech: "Primeira frase." }));
  controller.observe(snapshot([turn("t", reply)]));
  assert.equal(engine.spoken.length, 1, "the first sentence is still playing");
  end(engine.spoken[0]!);
  end(engine.spoken[1]!);
  end(engine.spoken[2]!);
  assert.deepEqual(engine.spoken.map(({ text }) => text), ["Primeira frase.", "Segunda frase com mais detalhes.", "Terceira."]);
  assert.equal(state().playback, "idle");
});

test("a spent quota is announced once, then the browser voice takes over silently", async () => {
  const { controller, engine, state } = setup(async () => { throw new RemoteVoiceError("ElevenLabs informou cota esgotada.", "voice_quota"); });
  controller.play("one", "Resposta um.");
  await setImmediate();
  assert.match(state().error, /cota esgotada\. Usando voz local pt-BR/);
  assert.equal(engine.spoken[0]?.text, "Resposta um.");
  end(engine.spoken[0]!);
  assert.match(state().error, /cota esgotada/, "the notice stays until the next reply");
  controller.play("two", "Resposta dois.");
  await setImmediate();
  assert.equal(state().error, "", "no second notice");
  assert.equal(engine.spoken[1]?.text, "Resposta dois.");
  const other = setup(async () => { throw new RemoteVoiceError("ElevenLabs indisponível.", "voice_provider_error"); });
  other.controller.play("x", "A.");
  await setImmediate();
  other.controller.play("y", "B.");
  await setImmediate();
  assert.match(other.state().error, /indisponível\. Usando voz local/, "other failures are reported every time");
});

// Which voice actually spoke, and why the system voice did when ElevenLabs was expected. The quota notice is shown
// once, but the reason behind every later fallback stays visible next to the reply.
test("the interface is told which voice spoke a reply and why the system voice did", async () => {
  let fail = false;
  const { controller, engine, state } = setup(async () => {
    if (fail) throw new RemoteVoiceError("ElevenLabs informou cota esgotada.", "voice_quota");
    return audioMock(1);
  });
  assert.equal(state().spokenBy, null);
  controller.play("one", "Resposta um.");
  await setImmediate();
  assert.equal(state().spokenBy, null, "nothing heard yet");
  const remote = (controller as unknown as { active: { remote: Audio } }).active.remote;
  fire(remote, "onplaying");
  assert.deepEqual(state().spokenBy, { provider: "elevenlabs", reason: "" });
  fire(remote, "onended");
  assert.deepEqual(state().spokenBy, { provider: "elevenlabs", reason: "" }, "kept after the reply ends");
  fail = true;
  for (const key of ["two", "three"]) {
    controller.play(key, "Resposta " + key + ".");
    await setImmediate();
    engine.spoken.at(-1)!.onstart?.(new Event("start") as SpeechSynthesisEvent);
    assert.equal(state().spokenBy?.provider, "local");
    assert.match(state().spokenBy?.reason ?? "", /cota esgotada/, key);
    end(engine.spoken.at(-1)!);
  }
  assert.equal(state().error, "", "the second quota fallback has no notice, but the reason is still shown");
  // The system voice chosen in the settings is not a fallback.
  controller.configure({ provider: "local" });
  controller.play("four", "Resposta quatro.");
  engine.spoken.at(-1)!.onstart?.(new Event("start") as SpeechSynthesisEvent);
  assert.deepEqual(state().spokenBy, { provider: "local", reason: "" });
  // ElevenLabs off on the server (/api/system voice.enabled false): the server's reason.
  controller.configure({ provider: "elevenlabs" });
  controller.setRemoteStatus({ enabled: false, issue: "ElevenLabs desativada no servidor." });
  controller.play("five", "Resposta cinco.");
  engine.spoken.at(-1)!.onstart?.(new Event("start") as SpeechSynthesisEvent);
  assert.deepEqual(state().spokenBy, { provider: "local", reason: "ElevenLabs desativada no servidor." });
});

test("barge-in duck: the voice goes down to about 0.3 and back, and the parts being spoken are known for the echo check", async () => {
  const remotes: Audio[] = [];
  const { controller, engine } = setup(async () => { const remote = audioMock(2); remotes.push(remote); return remote; });
  controller.configure({ volume: 0.8 });
  assert.deepEqual(controller.speaking(), []);
  controller.play("t", reply);
  await setImmediate();
  fire(remotes[0]!, "onplaying");
  assert.equal(remotes[0]!.audio.volume, 0.8);
  controller.duck(true);
  assert.ok(Math.abs(remotes[0]!.audio.volume - 0.24) < 1e-9, "ducked to 0.3 of the volume");
  controller.duck(false);
  assert.equal(remotes[0]!.audio.volume, 0.8);
  fire(remotes[0]!, "onended");
  await setImmediate();
  assert.equal(controller.speaking().length, 2, "the part now and the one before");
  assert.equal(controller.speaking()[1], "Primeira frase.");
  controller.duck(true);
  controller.stop();
  assert.deepEqual(controller.speaking(), []);
  // The local voice cannot change an utterance already playing: the next sentences come out lower.
  controller.configure({ provider: "local", volume: 1 });
  controller.play("u", reply);
  assert.equal(engine.spoken[0]!.volume, 1, "a stop clears the duck");
  controller.duck(true);
  end(engine.spoken[0]!);
  assert.ok(Math.abs(engine.spoken[1]!.volume - 0.3) < 1e-9);
  controller.duck(false);
  end(engine.spoken[1]!);
  assert.equal(engine.spoken[2]!.volume, 1);
});

test("when a later part fails, the browser voice continues from there without repeating", async () => {
  const first = audioMock(2);
  const { controller, engine } = setup(async ({ part }) => {
    if (part === 0) return first;
    throw new RemoteVoiceError("Limite local de geração de voz atingido.", "voice_usage_limit");
  });
  controller.play("t", reply);
  await setImmediate();
  fire(first, "onplaying");
  fire(first, "onended");
  await setImmediate();
  assert.deepEqual(engine.spoken.map(({ text }) => text), ["Segunda frase com mais detalhes."]);
  end(engine.spoken[0]!);
  assert.deepEqual(engine.spoken.map(({ text }) => text), ["Segunda frase com mais detalhes.", "Terceira."]);
});

test("the voice panel sample: the fixed text locally, the server sample with ElevenLabs", async () => {
  const local = setup();
  local.controller.preview();
  end(local.engine.spoken[0]!);
  assert.deepEqual(local.engine.spoken.map(({ text }) => text), ["Olá, eu sou o Vóid.", "É assim que eu vou ler as respostas para você."],
    "the sample goes through the same speech preparation as a reply");
  assert.match(localSample, /VOID/);
  const remote = setup(async () => audioMock());
  remote.controller.preview();
  await setImmediate();
  assert.deepEqual(remote.requests.map(({ sample, part }) => [sample, part]), [[true, 0]]);
});

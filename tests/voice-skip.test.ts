import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Snapshot, Turn } from "../src/web/contracts.js";
import { browserVoice, RemoteVoiceError, VoiceController, type VoiceState } from "../web/app/voice-controller.js";

// A reply that is not spoken must always say why, with a way to play it: never silence without explanation.

const voice = (name: string): SpeechSynthesisVoice => ({ name, lang: "pt-BR", localService: true, voiceURI: name, default: false });
class SpeechMock extends EventTarget {
  voices: SpeechSynthesisVoice[] = [voice("Daniel")];
  spoken: SpeechSynthesisUtterance[] = [];
  getVoices() { return this.voices; }
  speak(utterance: SpeechSynthesisUtterance) { this.spoken.push(utterance); }
  cancel() {}
}
const turn = (id: string, response: string | null): Turn =>
  ({ id, response, request: "Pergunta", executionId: null, failure: null, model: null });
const snapshot = (turns: Turn[], active: Snapshot["active"] = null): Snapshot =>
  ({ sessionId: "a", turns, active, executions: [], notices: [] });

function setup(options: { remote?: () => Promise<never> } = {}) {
  const engine = new SpeechMock();
  let state!: VoiceState;
  const logs: string[] = [];
  const controller = new VoiceController(engine, (text) => ({ text }) as SpeechSynthesisUtterance, (next) => { state = next; },
    options.remote ? async () => options.remote!() : undefined,
    { enabled: true, debug: (line) => logs.push(line) });
  controller.selectSession("a");
  controller.observe(snapshot([]));
  return { controller, engine, logs, state: () => state };
}

// navigator.userActivation.hasBeenActive is false on a page nobody clicked yet, but the browser may still allow
// autoplay there (site engagement, an installed app, a permissive policy). The old wiring refused to speak before
// trying; now playback is attempted and only a real refusal (NotAllowedError, "not-allowed") is reported.
test("no gesture yet: the browser wiring still tries to speak instead of guessing that autoplay is blocked", async (t) => {
  const engine = new SpeechMock();
  const values: Record<string, unknown> = {
    window: { speechSynthesis: engine, SpeechSynthesisUtterance: class { constructor(readonly text: string) {} } },
    navigator: { userActivation: { hasBeenActive: false, isActive: false } },
  };
  for (const [key, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  let state!: VoiceState;
  const controller = browserVoice((next) => { state = next; }, true, true)!;
  controller.selectSession("a");
  controller.observe(snapshot([]));
  controller.observe(snapshot([turn("t", "Resposta sem clique.")]));
  assert.deepEqual(engine.spoken.map(({ text }) => text), ["Resposta sem clique."], "playback was attempted");
  assert.equal(state.skipped, null);
  controller.dispose();
});

test("autoplay really refused: the reason and Reproduzir are shown, and the first click or key plays it", async () => {
  const { controller, engine, logs, state } = setup();
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, speech: "Primeira frase." }));
  assert.equal(engine.spoken.length, 1, "the ahead sentence is tried");
  engine.spoken[0]!.onerror?.({ error: "not-allowed" } as SpeechSynthesisErrorEvent);
  assert.equal(state().skipped?.key, "t");
  assert.match(state().skipped?.reason ?? "", /bloqueou a leitura automática/);
  controller.observe(snapshot([turn("t", "Primeira frase. Segunda.")]));
  assert.match(state().skipped?.reason ?? "", /bloqueou a leitura automática/, "the final reply keeps the reason");
  controller.replay();
  assert.deepEqual(engine.spoken.map(({ text }) => text).slice(1), ["Primeira frase."], "Reproduzir speaks the skipped reply");
  assert.equal(state().skipped, null);
  assert.ok(logs.some((line) => /falar: sim, provedor: local/.test(line)));

  // ElevenLabs: audio.play() rejects; the first click or key anywhere on the page plays it (unlock()).
  let allowed = false;
  const audio = { volume: 1, playbackRate: 1, onplaying: null, onended: null, onerror: null,
    async play() { if (!allowed) throw new DOMException("", "NotAllowedError"); } } as unknown as HTMLAudioElement;
  const remote = setup({ remote: async () => ({ audio, dispose() {} }) as never });
  remote.controller.setRemoteStatus({ enabled: true, issue: null });
  remote.controller.observe(snapshot([turn("r", "Resposta remota.")]));
  await setImmediate(); await setImmediate();
  assert.equal(remote.state().playback, "blocked");
  assert.match(remote.state().skipped?.reason ?? "", /bloqueou/);
  allowed = true;
  remote.controller.unlock();
  await setImmediate();
  audio.onplaying?.call(audio, new Event("playing"));
  assert.equal(remote.state().playback, "speaking");
  assert.equal(remote.state().skipped, null, "the notice goes away once it plays");
});

test("voice off or volume at zero: the reply is skipped with the reason, and Reproduzir still plays it", () => {
  const { controller, engine, state } = setup();
  controller.configure({ enabled: false });
  controller.observe(snapshot([turn("t", "Resposta.")]));
  assert.match(state().skipped?.reason ?? "", /Voz desligada/);
  controller.replay();
  assert.equal(engine.spoken[0]?.text, "Resposta.", "an explicit replay plays even with automatic reading off");
  controller.configure({ enabled: true, volume: 0 });
  controller.observe(snapshot([turn("t", "Resposta."), turn("u", "Outra.")]));
  assert.match(state().skipped?.reason ?? "", /Volume da voz em zero/);
  assert.equal(state().skipped?.key, "u");
});

test("no local voice and no remote: the reason is visible with a replay, not only in the settings", () => {
  const { controller, engine, state } = setup();
  engine.voices = [];
  engine.dispatchEvent(new Event("voiceschanged"));
  controller.observe(snapshot([turn("t", "Resposta.")]));
  assert.equal(state().playback, "idle");
  assert.match(state().skipped?.reason ?? "", /Nenhuma voz local pt-BR/);
});

test("a remote failure that cannot fall back is shown as skipped with the reason", async () => {
  const { controller, engine, state } = setup({ remote: async () => { throw new RemoteVoiceError("ElevenLabs indisponível.", "voice_provider_error"); } });
  controller.setRemoteStatus({ enabled: true, issue: null });
  engine.voices = [];
  engine.dispatchEvent(new Event("voiceschanged"));
  controller.observe(snapshot([turn("t", "Resposta.")]));
  await setImmediate();
  assert.match(state().skipped?.reason ?? "", /ElevenLabs indisponível\..*Nenhuma voz local/);
});

test("an interruption (barge-in) says the reply was cut and offers to play it again", () => {
  const { controller, engine, logs, state } = setup();
  controller.observe(snapshot([turn("t", "Resposta longa. Com duas frases.")]));
  assert.equal(engine.spoken.length, 1);
  controller.stop(undefined, "interrupted");
  assert.equal(state().skipped?.key, "t");
  assert.match(state().skipped?.reason ?? "", /interrompida/);
  assert.ok(logs.some((line) => /interrompida/.test(line)));
  // Stopping on purpose (Parar) is not a skipped reply.
  controller.observe(snapshot([turn("t", "Resposta longa. Com duas frases."), turn("u", "Outra.")]));
  controller.stop("u");
  assert.equal(state().skipped, null);
});

test("a spoken reply clears the previous notice and logs the decision", () => {
  const { controller, logs, state } = setup();
  controller.configure({ enabled: false });
  controller.observe(snapshot([turn("t", "Um.")]));
  assert.ok(state().skipped);
  controller.configure({ enabled: true });
  controller.observe(snapshot([turn("t", "Um."), turn("u", "Dois.")]));
  assert.equal(state().skipped, null);
  assert.ok(logs.some((line) => line.startsWith("falar: sim")), logs.join(" | "));
});

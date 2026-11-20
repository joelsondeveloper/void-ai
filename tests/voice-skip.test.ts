import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Snapshot, Turn } from "../src/web/contracts.js";
import { RemoteVoiceError, VoiceController, type VoiceState } from "../web/app/voice-controller.js";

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

function setup(options: { canPlay?: () => boolean; remote?: () => Promise<never> } = {}) {
  const engine = new SpeechMock();
  let state!: VoiceState;
  const logs: string[] = [];
  const controller = new VoiceController(engine, (text) => ({ text }) as SpeechSynthesisUtterance, (next) => { state = next; },
    options.remote ? async () => options.remote!() : undefined,
    { enabled: true, ...(options.canPlay ? { canPlay: options.canPlay } : {}), debug: (line) => logs.push(line) });
  controller.selectSession("a");
  controller.observe(snapshot([]));
  return { controller, engine, logs, state: () => state };
}

test("blocked autoplay: the ahead sentence and the final reply are skipped with a visible reason and a replay", () => {
  let gesture = false;
  const { controller, engine, logs, state } = setup({ canPlay: () => gesture });
  controller.observe(snapshot([turn("t", null)], { turnId: "t", executionId: null, speech: "Primeira frase." }));
  assert.equal(engine.spoken.length, 0);
  assert.ok(state().skipped, "the ahead sentence skipped for autoplay says so");
  controller.observe(snapshot([turn("t", "Primeira frase. Segunda.")]));
  assert.equal(state().skipped?.key, "t");
  assert.match(state().skipped?.reason ?? "", /bloqueou a leitura automática/);
  assert.ok(logs.some((line) => /falar: não, provedor: local, motivo: .*bloqueou/.test(line)), "debug decision: " + logs.join(" | "));
  gesture = true;
  controller.replay();
  assert.deepEqual(engine.spoken.map(({ text }) => text), ["Primeira frase."], "Reproduzir speaks the skipped reply");
  assert.equal(state().skipped, null);
  assert.ok(logs.some((line) => /falar: sim, provedor: local/.test(line)));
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

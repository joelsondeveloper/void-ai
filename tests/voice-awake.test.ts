import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { RecognitionMock, sleep, until, voiceInputHarness } from "./support/voiceInputHarness.js";

// After "void", VOID stays awake for the whole idle window (5 minutes by default) and sends everything said, without
// the wake word again. Only an explicit stop, a long hidden tab or an unrecoverable error ends it early.

/** VOID works on a turn: the console closes the microphone (setProcessing) and the machine thinks (setWorking). */
function work(h: ReturnType<typeof voiceInputHarness>, on: boolean) {
  h.input.setProcessing(on);
  h.input.setWorking(on);
}

async function awake(h: ReturnType<typeof voiceInputHarness>) {
  await setImmediate();
  await h.input.startAutomatically();
  await until(() => h.state().phase === "wake", "the wake phase");
  assert.equal(h.state().voice, "dormindo");
  assert.equal(await h.say("abre o uso"), false, "asleep: nothing is sent without the wake word");
  assert.equal(h.state().voice, "dormindo");
  assert.equal(h.state().notice, "Dormindo — diga “void” ou clique no microfone", "never a silent drop");
  await h.say("void");
  assert.equal(h.state().phase, "listening");
  assert.equal(h.state().voice, "acordado");
  assert.equal(h.state().notice, "");
}

test("awake across recognizer restarts, a refused start, the switch to the browser engine and a network drop", async (t) => {
  const debug: string[] = [];
  const h = voiceInputHarness(t, { debug });
  await awake(h);
  assert.ok(h.state().awakeMs > 295_000 && h.state().awakeMs <= 300_000, "the window is shown: " + h.state().awakeMs);
  for (const error of ["no-speech", "aborted"]) { RecognitionMock.current!.onerror?.({ error }); await sleep(400); }
  RecognitionMock.current!.onend?.();
  await sleep(400);
  assert.equal(await h.say("primeira mensagem"), true, "still awake after the recognizer restarted");
  // The browser refuses to start a recognizer right after the previous one ended: retried, not the end.
  RecognitionMock.startError = "InvalidStateError";
  RecognitionMock.current!.onend?.();
  await until(() => RecognitionMock.current !== null && h.state().phase === "listening", "the retried start", 3_000);
  assert.equal(h.state().mode, "hands-free");
  assert.equal(await h.say("segunda mensagem"), true, "still awake after a refused start");
  // The local engine fails and the browser engine (allowed in the settings) takes over.
  h.input.configureFallback(true);
  RecognitionMock.current!.onerror?.({ error: "service-not-allowed" });
  await sleep(100);
  assert.equal(h.state().engine, "browser");
  assert.equal(await h.say("terceira mensagem"), true, "still awake after the switch to the browser engine");
  // The browser service drops its connection once: retried, still awake.
  RecognitionMock.current!.onerror?.({ error: "network" });
  await until(() => RecognitionMock.current !== null && h.state().mode === "hands-free" && h.state().phase === "listening", "the retry", 3_000);
  assert.equal(await h.say("quarta mensagem"), true, "still awake after a network error");
  assert.deepEqual(h.sent, ["primeira mensagem", "segunda mensagem", "terceira mensagem", "quarta mensagem"]);
  assert.ok(debug.some((line) => /\[voz\] acordado: sim, 5:00 \(wake\)/.test(line)), debug.join("\n"));
  assert.ok(debug.some((line) => /estado de=acordado para=acordado motivo="frase acordado"/.test(line)), "each message renews the window");
  assert.ok(!debug.some((line) => /acordado: não/.test(line)), "never asleep: " + debug.filter((line) => /acordado/.test(line)).join(" | "));
});

test("processing, VOID's voice and a barge-in that restores keep the window; it is held, not counted, meanwhile", async (t) => {
  const h = voiceInputHarness(t);
  await awake(h);
  work(h, true);
  // Longer than a second, so a countdown that kept running would show 4:58 or less.
  await sleep(2_100);
  assert.equal(h.state().phase, "paused");
  assert.equal(h.state().awakeMs, 300_000, "held while VOID works");
  h.input.setPlayback(true, true);
  work(h, false);
  await until(() => h.state().phase === "barge", "the microphone reopened over the voice");
  assert.equal(h.state().awakeMs, 300_000, "held while VOID speaks");
  h.setLevel(0.1);
  await until(() => h.ducks.length === 1, "duck");
  h.setLevel(0);
  await until(() => h.ducks.length === 2, "restore");
  h.input.setPlayback(false);
  await until(() => h.state().phase === "listening" && RecognitionMock.current !== null, "listening again");
  assert.equal(await h.say("depois da voz"), true, "still awake after processing, playback and a restored barge-in");
});

test("a short hidden tab keeps the window; a long one, an explicit stop and the end of the window put VOID back to sleep", async (t) => {
  const debug: string[] = [];
  const h = voiceInputHarness(t, { debug });
  h.input.configure({ pauseMs: 300, idleMs: 300_000, hiddenGraceMs: 400 });
  await awake(h);
  h.document.hidden = true;
  h.input.stopActive();
  assert.equal(h.state().mode, null);
  h.document.hidden = false;
  await h.input.startAutomatically();
  await until(() => h.state().phase === "listening" && RecognitionMock.current !== null, "listening after a short hide");
  assert.equal(await h.say("voltei"), true, "a short hidden tab keeps VOID awake");
  h.document.hidden = true;
  h.input.stopActive();
  await sleep(500);
  h.document.hidden = false;
  await h.input.startAutomatically();
  await until(() => h.state().phase === "wake", "asleep after a long hide");
  assert.ok(debug.some((line) => /acordado: não \(aba oculta por muito tempo\)/.test(line)), debug.join("\n"));
  assert.equal(await h.say("sem wake"), false);
  await h.say("void");
  h.input.stop();
  await h.input.startAutomatically();
  await until(() => h.state().phase === "wake", "asleep after an explicit stop");
  assert.equal(h.state().awakeMs, 0);
  assert.equal(await h.say("sem wake de novo"), false);
  assert.deepEqual(h.sent, ["voltei"]);
});

test("when the window ends VOID says so, goes back to waiting for its name, and sends nothing without it", async (t) => {
  const debug: string[] = [];
  const h = voiceInputHarness(t, { debug, idleMs: 1_500 });
  await awake(h);
  assert.equal(await h.say("dentro da janela"), true);
  // About 1.7 s after the wake word: past the first window, but the message renewed it.
  await sleep(500);
  assert.equal(h.state().phase, "listening", "a message renews the window");
  await until(() => h.state().phase === "wake", "the end of the window", 3_000);
  assert.equal(h.state().awakeMs, 0);
  assert.ok(debug.some((line) => /acordado: não \(fim da janela\)/.test(line)), debug.join("\n"));
  assert.equal(await h.say("fora da janela"), false);
  assert.deepEqual(h.sent, ["dentro da janela"]);
});

// ui.voiceSleep: the model understood that the user wants to stop. The farewell is heard to the end, then VOID waits
// for its name again; the microphone stays open in hands-free mode, so the wake word still works.
test("ui.voiceSleep: after the farewell is spoken VOID goes back to its name, with the microphone still open", async (t) => {
  const debug: string[] = [];
  const h = voiceInputHarness(t, { debug });
  await awake(h);
  work(h, true);
  h.input.sleepAfterReply();
  assert.ok(h.state().awakeMs > 0, "still awake while the turn ends");
  h.input.setPlayback(true, true);
  work(h, false);
  await until(() => h.state().phase === "barge", "the farewell playing");
  assert.ok(h.state().awakeMs > 0, "still awake during the farewell");
  h.input.setPlayback(false);
  await until(() => h.state().phase === "wake" && RecognitionMock.current !== null, "waiting for the name again");
  assert.equal(h.state().mode, "hands-free", "the microphone stays on");
  assert.equal(h.state().awakeMs, 0);
  assert.ok(debug.some((line) => /acordado: não \(pode dormir\)/.test(line)), debug.join("\n"));
  assert.equal(await h.say("ainda está aí?"), false, "nothing is sent without the wake word");
  await h.say("void");
  assert.equal(await h.say("voltei"), true, "the wake word still works");

  // With the voice off there is no playback: listening ends when the turn ends.
  work(h, true);
  h.input.sleepAfterReply();
  work(h, false);
  await until(() => h.state().phase === "wake", "asleep without a voice");
  assert.deepEqual(h.sent, ["voltei"]);
});

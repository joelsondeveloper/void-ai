import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { bargeVerdict, onlyStops } from "../src/web/voice-listening.ts";
import { classicVoiceFlags, type VoiceFlags } from "../src/web/voice-flags.ts";
import { unit } from "../src/web/voice-owner.ts";
import { dropsWord, keepOwner, pieceVerdict, WordClock } from "../src/web/owner-filter.ts";
import { voiceTrace } from "../web/app/voice-recorder.ts";
import { RecognitionMock, voiceInputHarness } from "./support/voiceInputHarness.js";

// The owner's test of 2026-12-26 (Chrome): six barge-ins undone because the recognizer only started at the duck, and
// someone else's voice sent together with the owner's.

const recognition = () => RecognitionMock.current as RecognitionMock | null;
const reply = "Amanhã tem reunião às dez. Parabéns pelo projeto, que ficou pronto para a entrega.";

async function setup(t: TestContext, flags: Partial<VoiceFlags>, options: Parameters<typeof voiceInputHarness>[1] = {}, print?: Float32Array) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const original = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => Date.now() } });
  t.after(() => { if (original) Object.defineProperty(globalThis, "performance", original); });
  voiceTrace.enabled = true;
  voiceTrace.clear();
  t.after(() => { voiceTrace.enabled = false; voiceTrace.clear(); });
  const h = voiceInputHarness(t, { worklet: true, speaking: () => [reply], listening: { bargeConfirmMs: 3_000 }, ...options });
  const settle = async () => { for (let i = 0; i < 6; i++) await setImmediate(); };
  let ticks = 0;
  const step = async () => { t.mock.timers.tick(10); if (++ticks % 3 === 0) h.frame(); await settle(); };
  const advance = async (ms: number) => { for (let spent = 0; spent < ms; spent += 10) await step(); };
  const until = async (condition: () => boolean, what: string, ms = 8_000) => {
    await settle();
    for (let spent = 0; !condition(); spent += 10) { if (spent > ms) throw new Error("timed out waiting for " + what); await step(); }
  };
  h.input.configure({ pauseMs: 1_000, idleMs: 300_000 });
  h.input.configureFlags({ ...classicVoiceFlags, ...flags });
  if (print) h.input.configureOwner(print);
  await settle();
  h.input.start("hands-free");
  await until(() => h.state().phase === "listening", "listening");
  return { h, settle, advance, until, of: (type: string) => voiceTrace.list().filter((event) => event.type === type) };
}

test("stop words alone interrupt; VOID's own voice never does, not even misheard", () => {
  const verdict = (heard: string, said = [reply]) => bargeVerdict(heard, said, undefined, "anywhere", 2, true);
  for (const heard of ["espera", "chega", "silêncio", "void", "Espera, chega!", "ah, espera"]) assert.deepEqual(verdict(heard), { commit: true, stop: true }, heard);
  assert.deepEqual(verdict("para", ["Bom dia."]), { commit: true, stop: true });
  // The reply says "Parabéns" and "para": a "para" heard over it may be VOID.
  assert.deepEqual(verdict("para"), { commit: false, reason: "eco" });
  assert.deepEqual(verdict("void", ["Eu sou o VOID."]), { commit: false, reason: "eco" });
  assert.deepEqual(verdict("reuniões às dez parabéns"), { commit: false, reason: "eco" }, "misheard echo");
  assert.deepEqual(verdict("hum"), { commit: false, reason: "ruído" });
  assert.deepEqual(verdict("beleza"), { commit: false, reason: "poucas palavras" });
  assert.deepEqual(verdict("abre o youtube"), { commit: true });
  assert.equal(onlyStops("para a música"), false, "a request, not an order to stop talking");
});

test("the recognizer already runs while VOID speaks and is not restarted by the duck; a word 2.5 s later still interrupts", async (t) => {
  const { h, advance, until, of } = await setup(t, { bargeEstrito: true, bargeAberto: true });
  h.input.setPlayback(true, true);
  await until(() => of("rec.inicio").length === 2, "recognition over the voice");
  const session = recognition()!;
  // VOID's own voice leaks into the recognizer: nothing is shown, lowered or sent.
  session.partial("amanhã tem reunião");
  assert.equal(h.state().partial, "");
  assert.deepEqual(h.ducks, []);
  await advance(800);
  h.setLevel(0.1);
  await until(() => h.ducks.length === 1, "duck");
  assert.equal(recognition(), session, "the same session goes on");
  await advance(2_500);
  assert.deepEqual(h.ducks, [true], "the window is 3 s, not 1.5 s");
  session.partial("amanhã tem reunião abre o youtube");
  assert.equal(h.stops(), 1);
  assert.equal(of("barge.confirmado").length, 1);
  session.final("amanhã tem reunião abre o youtube");
  h.setLevel(0);
  await until(() => h.sent.length === 1, "the message");
  assert.deepEqual(h.sent, ["abre o youtube"], "without what VOID was saying before the duck");
  assert.equal(recognition() === session, false, "a new session only after the message");
});

test("\"espera\" stops VOID at once and is not sent as a message; what comes after it is", async (t) => {
  const { h, advance, until, of } = await setup(t, { bargeEstrito: true, bargeAberto: true });
  const interrupt = async (words: string) => {
    const stops = h.stops();
    h.input.setPlayback(true, true);
    await advance(900);
    h.setLevel(0.1);
    await until(() => h.ducks.at(-1) === true, "duck");
    recognition()!.partial("espera");
    assert.equal(h.stops(), stops + 1, "at the first word");
    h.input.setPlayback(false);
    recognition()!.final(words);
    h.setLevel(0);
    h.ducks.length = 0;
  };
  await interrupt("espera");
  await until(() => of("barge.parada").length === 1, "the order taken");
  assert.deepEqual(h.sent, []);
  assert.equal(h.state().voice, "acordado");
  await until(() => h.state().phase === "listening", "listening again");
  await interrupt("espera, abre o spotify");
  await until(() => h.sent.length === 1, "the message");
  assert.deepEqual(h.sent, ["espera, abre o spotify"]);
});

test("VOID's own voice over the threshold: ducked, given back, never interrupted, for the whole reply", async (t) => {
  const { h, advance, until, of } = await setup(t, { bargeEstrito: true, bargeAberto: true });
  h.input.setPlayback(true, true);
  await advance(900);
  h.setLevel(0.1);
  for (let at = 0; at < 8; at++) {
    await advance(1_000);
    recognition()!.partial("reunião às dez parabéns pelo projeto que ficou pronto para a entrega".split(" ").slice(0, 3 + at).join(" "));
  }
  assert.equal(h.stops(), 0);
  assert.ok(of("barge.desfeito").length >= 1);
  assert.equal(of("barge.confirmado").length, 0);
  h.setLevel(0);
  h.input.setPlayback(false);
  await until(() => h.state().phase === "listening", "listening after the reply", 5_000);
  await advance(3_000);
  assert.deepEqual(h.sent, []);
});

test("the reply ends while the person is already answering: the answer is not lost", async (t) => {
  const { h, advance, until } = await setup(t, { bargeEstrito: true, bargeAberto: true });
  h.input.setPlayback(true, true);
  await advance(900);
  h.setLevel(0.1);
  await until(() => h.ducks.length === 1, "duck");
  h.input.setPlayback(false);
  await advance(600);
  recognition()!.final("sim");
  h.setLevel(0);
  await until(() => h.sent.length === 1, "the answer");
  assert.deepEqual(h.sent, ["sim"]);
  assert.equal(h.stops(), 0, "there was no voice left to stop");
});

// The owner's test of 2026-12-26 with 0.4.55: ElevenLabs was not speaking, and nothing at all interrupted the system voice.
for (const [said, sent] of [["espera", []], ["abre o youtube", ["abre o youtube"]]] as const) {
  test(`the system voice, which cannot be lowered, is interrupted too: "${said}"`, async (t) => {
    const { h, advance, until, of } = await setup(t, { bargeEstrito: true, bargeAberto: true }, { duckable: () => false });
    h.input.setPlayback(true, true);
    await until(() => of("rec.inicio").length === 2, "recognition over the voice");
    await advance(1_500);
    h.setLevel(0.1);
    await until(() => of("barge.provisorio").length === 1, "the first stage");
    recognition()!.partial(said);
    assert.equal(h.stops(), 1);
    recognition()!.final(said);
    h.setLevel(0);
    await until(() => sent.length ? h.sent.length === 1 : of("barge.parada").length === 1, "the end of the sentence");
    assert.deepEqual(h.sent, sent);
  });
}

test("a system voice still being prepared is not listened over: nothing sounds yet", async (t) => {
  const { h, advance, until, of } = await setup(t, { bargeEstrito: true, bargeAberto: true }, { duckable: () => false });
  h.input.setPlayback(true, false);
  await advance(1_500);
  assert.equal(of("rec.inicio").length, 1);
  h.input.setPlayback(true, true);
  await until(() => of("rec.inicio").length === 2, "recognition once it sounds");
});

test("the system voice at full volume in the microphone never interrupts itself", async (t) => {
  const { h, advance, of } = await setup(t, { bargeEstrito: true, bargeAberto: true }, { duckable: () => false });
  h.input.setPlayback(true, true);
  await advance(900);
  h.setLevel(0.1);
  const words = reply.replace(/[.,]/g, "").toLowerCase().split(" ");
  for (let at = 1; at <= words.length; at++) {
    recognition()!.partial(words.slice(0, at).join(" "));
    await advance(500);
  }
  assert.ok(of("barge.provisorio").length >= 1);
  assert.equal(h.stops(), 0);
  assert.deepEqual(h.sent, []);
});

// ---------- the owner's filter ----------

test("words by when they were said: someone else's go, the owner's stay, and in doubt they stay", () => {
  assert.deepEqual([0.66, 0.5, 0.45, 0.24].map(pieceVerdict), [true, true, undefined, false]);
  const pieces = [{ from: 0, to: 2_000, mine: true }, { from: 2_000, to: 6_000, mine: false }];
  const out = keepOwner(["abre o youtube", "e hoje na novela"], [[900, 1_200, 1_900], [4_000, 4_200, 4_500, 5_000]], pieces);
  assert.deepEqual(out, { texts: ["abre o youtube"], dropped: 4 });
  // One result with both voices is cut inside.
  assert.deepEqual(keepOwner(["abre o youtube hoje na novela"], [[900, 1_200, 1_900, 4_200, 4_500, 5_000]], pieces).texts, ["abre o youtube"]);
  assert.equal(dropsWord(2_600, pieces), false, "at the border it may still be the owner's last word");
  assert.equal(dropsWord(9_000, pieces), false, "far from any piece nothing is known");
  assert.equal(dropsWord(4_500, [{ from: 2_000, to: 6_000, mine: undefined }]), false);
});

test("nothing of a sentence said only by others is left, not even between the judged pieces", () => {
  // The owner's log: 15 s of a video, three pieces of 0.13 to 0.16, and 14 words that went through between them.
  const words = Array.from({ length: 45 }, (_, i) => "palavra" + i).join(" ");
  const times = Array.from({ length: 45 }, (_, i) => 367_060 + i * 296);
  const pieces = [[368_010, 370_010], [372_250, 374_250], [376_730, 378_730]].map(([from, to]) => ({ from: from!, to: to!, mine: false as boolean | undefined }));
  assert.deepEqual(keepOwner(["cabelos não", words], [[365_960, 365_960], times], pieces), { texts: [], dropped: 47 });
  // A piece in doubt, or the owner's: only the words around it stay.
  for (const mine of [undefined, true]) {
    const { texts, dropped } = keepOwner([words], [times], [...pieces, { from: 378_800, to: 380_800, mine }]);
    assert.ok(texts.length === 1 && dropped >= 30, String(mine));
  }
  // One piece alone does not condemn a short request said before it.
  assert.deepEqual(keepOwner(["abre o youtube", "novela das nove"], [[900, 900, 1_000], [4_000, 4_200, 4_500]],
    [{ from: 2_500, to: 4_500, mine: false }]).texts, ["abre o youtube"]);
  // Pieces of an earlier sentence do not count for this one.
  assert.deepEqual(keepOwner(["sim"], [[400_000]], pieces).texts, ["sim"]);
});

test("a word keeps its time when the browser moves it to another result or corrects it", () => {
  const clock = new WordClock();
  clock.hear([2], 100);
  clock.hear([2, 1], 200);
  clock.hear([4], 300);
  assert.deepEqual(clock.of(0, 300), [100, 100, 200, 300]);
  clock.settle(1);
  clock.hear([4, 2], 400);
  assert.deepEqual(clock.of(1, 400), [400, 400]);
});

const mine = unit(Array.from({ length: 192 }, (_, i) => Math.sin(i)));
const theirs = unit(Array.from({ length: 192 }, (_, i) => Math.cos(i * 3)));
const filter = { vozDoDono: true, filtroDono: true };

test("filter: the owner's request, then someone else talking on: the sentence closes and only the request is sent", async (t) => {
  let who = mine;
  const { h, advance, until, of } = await setup(t, filter, { owner: { print: () => who } }, mine);
  await until(() => of("dono.modelo").length === 1, "the model");
  h.setLevel(0.1);
  await advance(900);
  recognition()!.results([["abre o youtube", false]]);
  await advance(1_200);
  who = theirs;
  recognition()!.results([["abre o youtube", true]]);
  // The other person never stops.
  let words = "";
  for (let at = 0; at < 12 && !h.sent.length; at++) {
    await advance(500);
    if (h.sent.length) break;
    words += " palavra";
    recognition()?.results([["abre o youtube", true], [words.trim(), false]], 1);
  }
  await until(() => h.sent.length === 1, "the message, with the other voice still talking");
  assert.match(h.sent[0]!, /^abre o youtube( palavra){0,2}$/);
  assert.ok(of("dono.trecho").some(({ data }) => data.meu === false));
});

test("filter: only someone else, awake: nothing is sent; then the owner speaks and is heard whole", async (t) => {
  let who = theirs;
  const { h, advance, until, of } = await setup(t, filter, { owner: { print: () => who } }, mine);
  await until(() => of("dono.modelo").length === 1, "the model");
  h.setLevel(0.1);
  const heard: [string, boolean][] = [["", false]];
  for (let at = 0; at < 14; at++) {
    await advance(500);
    heard[0]![0] += " novela";
    recognition()!.results(heard);
  }
  const session = recognition();
  assert.deepEqual(h.sent, []);
  who = mine;
  h.setLevel(0);
  await advance(900);
  h.setLevel(0.1);
  await advance(700);
  assert.equal(recognition(), session, "the recognizer was never stopped by the other voice");
  heard[0]![1] = true;
  heard.push(["que horas são agora em lisboa", false]);
  recognition()!.results(heard);
  await advance(900);
  h.setLevel(0);
  await until(() => h.sent.length === 1, "the owner's message");
  assert.equal(h.sent[0], "que horas são agora em lisboa");
  assert.ok(of("dono.descartado").length >= 1);
});

test("filter: too short to judge, in doubt, or the model failing: the words are sent", async (t) => {
  const doubt = unit(Array.from(mine, (value, i) => value * 0.45 + theirs[i]! * 0.89));
  for (const [name, speech, print] of [["short", 500, () => theirs], ["in doubt", 1_600, () => doubt],
    ["failing", 1_600, () => { throw new Error("sem memória"); }]] as const) {
    await t.test(name, async (t) => {
      const { h, advance, until, of } = await setup(t, filter, { owner: { print } }, mine);
      await until(() => of("dono.modelo").length === 1, "the model");
      h.setLevel(0.1);
      await advance(speech);
      recognition()!.final("abre o youtube");
      h.setLevel(0);
      await until(() => h.sent.length === 1, "the message");
      assert.deepEqual(h.sent, ["abre o youtube"]);
    });
  }
});

test("filter off, or asleep: someone else's words go on as before", async (t) => {
  const { h, advance, until, of } = await setup(t, { vozDoDono: true }, { owner: { print: () => theirs } }, mine);
  await until(() => of("dono.modelo").length === 1, "the model");
  h.setLevel(0.1);
  await advance(1_600);
  recognition()!.final("abre o youtube");
  h.setLevel(0);
  await until(() => h.sent.length === 1, "the message");
  assert.equal(of("dono.trecho").length, 0);
});

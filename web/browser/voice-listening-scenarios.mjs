import { fact, mockInput, openDiagnostics } from "./voice-input-scenarios.mjs";

// Listening behavior with simulated audio: the level the analyser reads, what the recognizer delivers and when.
// Messages and replies use the real MOCK server; only browser audio APIs are replaced.
/**
 * `asleep`: the permission was granted on an earlier visit, so the microphone opens by itself and VOID starts dormindo,
 * listening for its name (a click on the microphone would wake it: docs/voice.md, máquina de estados).
 */
export async function listeningPage(t, open, { system, phrases = false, asleep = false, setup } = {}) {
  const sent = [];
  const logs = [];
  const page = await open(t, { width: 390, height: 844 }, async (page) => {
    // Before the page loads: the microphone may open by itself, and a level meter started on the real clock would not
    // follow the simulated one (the phrases of talk() would run together).
    await page.clock.install();
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/messages") && request.postDataJSON().source === "voice") {
        sent.push(request.postDataJSON().message);
      }
    });
    page.on("console", (message) => { if (message.type() === "debug") logs.push(message.text()); });
    if (system) {
      await page.route("**/api/system?*", async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        await route.fulfill({ response, json: { ...json, listening: { ...json.listening, ...system } } });
      });
    }
    if (asleep) {
      await page.addInitScript(() => {
        sessionStorage.setItem("mic-test-permission", "granted");
        localStorage.setItem("void:voice-hands-free-mic", "granted");
      });
    }
    await setup?.(page);
    await page.addInitScript(mockInput);
    await page.addInitScript((phrases) => {
      localStorage.setItem("void:voice-idle", "5");
      if (phrases) window.SpeechRecognitionPhrase = class { constructor(phrase, boost = 1) { this.phrase = phrase; this.boost = boost; } };
      const engine = new EventTarget();
      engine.getVoices = () => [{ name: "Daniel", lang: "pt-BR", voiceURI: "daniel", localService: true }];
      engine.speak = (utterance) => { window.inputMock.spoken.push(utterance); utterance.onstart?.(); };
      engine.cancel = () => { window.inputMock.cancelled = (window.inputMock.cancelled ?? 0) + 1; };
      Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
      window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    }, phrases);
  });
  const mic = page.getByRole("region", { name: "Conversa" });
  const live = () => page.evaluate(() => window.inputMock.live);
  // Speech: the level rises for `speakMs`, the recognizer shows a partial result, then the room goes back to `rest`.
  // `partial`: what the recognizer shows while listening, when it differs from the final it delivers at stop().
  const talk = async (text, { alternatives = [], rest = 0, speakMs = 160, after = 2_400, partial = text } = {}) => {
    await page.evaluate(([text, alternatives, partial]) => {
      Object.assign(window.inputMock, { pending: text, alternatives, level: 0.1 });
      if (partial) window.inputMock.interim(partial);
    }, [text, alternatives, partial]);
    await page.clock.runFor(speakMs);
    await page.evaluate((rest) => { window.inputMock.level = rest; }, rest);
    if (after) await page.clock.runFor(after);
  };
  const finishAudio = async () => {
    await page.locator('.ws-state[data-voice="speaking"]').waitFor();
    // One sentence at a time: end each one until the reply is over.
    for (let i = 0; i < 30 && !(await page.locator('.ws-state[data-voice="idle"]').count()); i++) {
      await page.evaluate(() => { const last = window.inputMock.spoken.at(-1); if (last && !last.ended) { last.ended = true; last.onend(); } });
    }
    await page.locator('.ws-state[data-voice="idle"]').waitFor();
  };
  return { page, mic, sent, logs, live, talk, finishAudio };
}

export function voiceListeningTests(test, open, assert) {
  test("listening · wake anywhere in the sentence, variants, greetings and alternatives; weak forms and other words stay silent", { timeout: 60_000 }, async (t) => {
    const { page, mic, sent, logs, talk, finishAudio } = await listeningPage(t, open, { system: { debug: true }, phrases: true, asleep: true });
    await mic.getByText(/diga “VOID”/).waitFor();
    for (const text of ["a gente quer avoid isso", "devoide", "o boi do pasto"]) await talk(text);
    assert.deepEqual(sent, [], "avoid, devoide and a weak form in the middle never wake");
    // VOID_WAKE_MODE=anywhere (default): "void" at the end wakes and the whole sentence is the message.
    await talk("você poderia me ajudar num projeto void");
    await mic.getByText("você poderia me ajudar num projeto void", { exact: true }).waitFor();
    assert.deepEqual(sent, ["você poderia me ajudar num projeto void"]);
    await finishAudio();
    assert.ok(logs.some((line) => /\[voz\] falar: sim, provedor: local/.test(line)), "speak decision in the debug log");
    await page.clock.fastForward(301_000);
    await mic.getByText(/diga “VOID”/).waitFor();
    // The first alternative misheard the name; the second one has it.
    await talk("boy qual é a boa", { alternatives: ["void qual é a boa"] });
    await mic.getByText("qual é a boa", { exact: true }).waitFor();
    await finishAudio();
    await page.clock.fastForward(301_000);
    await mic.getByText(/diga “VOID”/).waitFor();
    await talk("ei vóide, conta uma novidade");
    await mic.getByText("conta uma novidade", { exact: true }).waitFor();
    assert.deepEqual(sent, ["você poderia me ajudar num projeto void", "qual é a boa", "conta uma novidade"]);
    assert.ok(logs.some((line) => line.includes("projeto void") && /wake aceito no meio da frase/.test(line)), "debug log says where the wake was");
    // Contextual biasing where the browser offers it, with a moderate boost.
    const phrases = await page.evaluate(() => window.inputMock.phrases);
    assert.ok(phrases?.some(([phrase, boost]) => phrase === "Void" && boost === 6), "the wake word goes with its own boost");
    assert.ok(phrases?.some(([phrase, boost]) => phrase === "workspace" && boost === 3), "the other names keep the moderate boost");
    // VOID_DEBUG_VOICE=1: the raw text, the alternatives and the wake decision, in the console only.
    assert.ok(logs.some((line) => line.includes("boy qual é a boa") && line.includes("void qual é a boa") && /wake aceito/.test(line)),
      "debug log shows the alternatives and the accepted wake");
    assert.ok(logs.some((line) => line.includes("avoid") && /wake recusado/.test(line)), "debug log shows the refused wake");
    await page.getByRole("button", { name: "Configurações", exact: true }).click();
    const listening = (await openDiagnostics(page)).getByLabel("Diagnóstico da escuta");
    await fact(listening, "Última frase reconhecida").getByText("ei vóide, conta uma novidade").waitFor();
    await fact(listening, "Motor em uso").getByText("reconhecimento no aparelho").waitFor();
  });

  test("listening · VOID_WAKE_MODE=start: a mention in the middle stays silent, the start still wakes", { timeout: 30_000 }, async (t) => {
    const { mic, sent, talk } = await listeningPage(t, open, { system: { wakeMode: "start" }, asleep: true });
    await mic.getByText(/diga “VOID”/).waitFor();
    for (const text of ["o void do TypeScript é estranho", "você poderia me ajudar num projeto void"]) await talk(text);
    assert.deepEqual(sent, []);
    await talk("void, diga oi");
    await mic.getByText("diga oi", { exact: true }).waitFor();
    assert.deepEqual(sent, ["diga oi"]);
  });

  test("listening · next to a fan, the adaptive noise floor still ends the utterance", { timeout: 30_000 }, async (t) => {
    const { page, mic, sent, talk } = await listeningPage(t, open);
    await page.evaluate(() => { window.inputMock.level = 0.02; });
    await mic.getByRole("button", { name: "Clique para falar" }).click();
    await mic.getByText("Escutando · fale agora").waitFor();
    await page.clock.runFor(1_600);
    await talk("teste com ventilador", { rest: 0.02, speakMs: 400, after: 2_500 });
    await mic.getByText("teste com ventilador", { exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual(sent, ["teste com ventilador"]);
  });

  test("listening · a final result that arrives late after stop is not lost", { timeout: 30_000 }, async (t) => {
    const { page, mic, sent, talk, finishAudio } = await listeningPage(t, open);
    await page.evaluate(() => { window.inputMock.finalDelay = 2_200; });
    await mic.getByRole("button", { name: "Clique para falar" }).click();
    await mic.getByText("Escutando · fale agora").waitFor();
    await talk("resultado atrasado", { partial: "resultado atra", after: 4_500 });
    await mic.getByText("resultado atrasado", { exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual(sent, ["resultado atrasado"]);
    await finishAudio();
    // The final never comes in time: the last partial is sent instead of being dropped.
    await page.evaluate(() => { window.inputMock.finalDelay = 9_000; });
    await mic.getByRole("button", { name: "Clique para falar" }).click();
    await mic.getByText("Escutando · fale agora").waitFor();
    await talk("o último trecho", { after: 6_000 });
    await mic.getByText("o último trecho", { exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual(sent, ["resultado atrasado", "o último trecho"]);
  });

  test("listening · a pause after a connector waits for the rest of the sentence", { timeout: 30_000 }, async (t) => {
    const { page, mic, sent, talk } = await listeningPage(t, open);
    await mic.getByRole("button", { name: "Clique para falar" }).click();
    await mic.getByText("Escutando · fale agora").waitFor();
    await talk("quero saber o clima e", { after: 1_300 });
    await talk("quero saber o clima e a previsão de amanhã", { after: 2_400 });
    await mic.getByText("quero saber o clima e a previsão de amanhã", { exact: true }).waitFor({ timeout: 5_000 });
    assert.deepEqual(sent, ["quero saber o clima e a previsão de amanhã"]);
  });

  // Barge-in in three states. Sound over the voice only lowers it (duck); words that would be sent and are not VOID's own
  // voice stop it (commit) and become the next message; anything else gives the volume back after 3 s (restore).
  test("listening · barge-in: noise and VOID's own echo only duck the voice; real words stop it and are sent", { timeout: 40_000 }, async (t) => {
    const { page, mic, sent, live, talk, logs } = await listeningPage(t, open, { system: { debug: true }, asleep: true,
      // The page speaks with the system's voice here, with the classic rule; the default is the next test.
      setup: (page) => page.addInitScript(() => localStorage.setItem("void:voz-flags", JSON.stringify({ v: 2, bargeEstrito: false }))) });
    const speaking = page.locator('.ws-state[data-voice="speaking"]');
    const loud = async (ms) => { await page.evaluate(() => { window.inputMock.level = 0.1; }); await page.clock.runFor(ms); };
    const quiet = async (ms) => { await page.evaluate(() => { window.inputMock.level = 0; }); await page.clock.runFor(ms); };
    const logged = (pattern) => logs.filter((line) => pattern.test(line)).length;
    await mic.getByText(/diga “VOID”/).waitFor();
    await talk("void, me conta uma história");
    await page.locator('.ws-state[data-voice="speaking"]').waitFor();
    assert.equal(await live(), 1, "the microphone stays open (echo cancelled) for barge-in");
    const constraints = await page.evaluate(() => window.inputMock.constraints.at(-1));
    assert.deepEqual(constraints.audio.echoCancellation, { ideal: "all" });
    // A burst right when playback starts is the speaker's own tail: the guard window ignores it.
    await talk("", { speakMs: 400, after: 600 });
    await speaking.waitFor();
    assert.deepEqual(sent, ["me conta uma história"]);
    assert.equal(logged(/barge: duck/), 0, "the guard window ignores the speaker's own first syllables");

    // A noise with no words: duck, then restore. The voice never stops and nothing is sent.
    await loud(400);
    assert.ok(await page.evaluate(() => window.inputMock.recognition !== null), "recognition runs over the lowered voice");
    assert.equal(logged(/\[voz\] barge: duck/), 1);
    await quiet(3_200);
    assert.equal(logged(/\[voz\] barge: restore \(sem palavras\)/), 1, logs.join("\n"));
    assert.ok(await page.evaluate(() => window.inputMock.recognition !== null), "the recognizer goes on over the voice");
    await speaking.waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.cancelled ?? 0), 0);

    // VOID's own sentence heard back (echo): duck, then restore (eco). After a restore the guard window applies again.
    await loud(1_000);
    assert.ok(await page.evaluate(() => window.inputMock.recognition !== null), "recognition runs over the lowered voice");
    await page.evaluate(() => window.inputMock.interim(window.inputMock.spoken.at(-1).text.toUpperCase()));
    await quiet(3_200);
    assert.equal(logged(/barge: restore \(eco\)/), 1, logs.join("\n"));
    await speaking.waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.cancelled ?? 0), 0, "the echo did not stop the voice");
    assert.deepEqual(sent, ["me conta uma história"]);

    // Real words over the voice: commit. The voice stops at once and what was said is the next message, no wake word.
    await loud(1_000);
    assert.ok(await page.evaluate(() => window.inputMock.recognition !== null), "recognition runs over the lowered voice");
    // They come after the echo, in the same result of the recognizer, which never stopped.
    await page.evaluate(() => {
      const text = window.inputMock.spoken.at(-1).text.toUpperCase() + " para, já entendi";
      window.inputMock.pending = text;
      window.inputMock.interim(text);
    });
    await page.locator('.ws-state[data-voice="idle"]').waitFor();
    assert.equal(logged(/barge: commit/), 1);
    assert.ok(await page.evaluate(() => window.inputMock.cancelled >= 1), "the voice was cancelled");
    // The cut reply says why and can be heard again.
    await mic.locator(".voice-skip").filter({ hasText: /interrompida/ }).getByRole("button", { name: "Reproduzir" }).waitFor();
    await page.evaluate(() => { window.inputMock.level = 0; });
    await page.clock.runFor(2_400);
    await mic.getByText("para, já entendi", { exact: true }).waitFor();
    assert.deepEqual(sent, ["me conta uma história", "para, já entendi"]);
  });

  test("listening · strict barge-in, the default: over the system's voice a “tá” does not stop it, “espera” does and is not sent", { timeout: 40_000 }, async (t) => {
    // The mock's sound is not speech to the VAD, so the volume decides here.
    const { page, mic, sent, talk, logs } = await listeningPage(t, open, { system: { debug: true }, asleep: true,
      setup: (page) => page.addInitScript(() => localStorage.setItem("void:voz-flags", JSON.stringify({ v: 2, vad: false }))) });
    const over = async (words) => {
      await page.evaluate(() => { window.inputMock.level = 0.1; });
      await page.clock.runFor(1_100);
      await page.evaluate((text) => { window.inputMock.pending = text; window.inputMock.interim(text); }, words);
      await page.evaluate(() => { window.inputMock.level = 0; });
    };
    await mic.getByText(/diga “VOID”/).waitFor();
    await talk("void, me conta uma história");
    const speaking = page.locator('.ws-state[data-voice="speaking"]');
    await speaking.waitFor();
    await page.clock.runFor(1_000);
    await over("tá");
    await page.clock.runFor(3_400);
    await speaking.waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.cancelled ?? 0), 0);
    assert.equal(logs.filter((line) => /barge: commit/.test(line)).length, 0);
    // The recognizer goes on in the same result: what came before the duck is not part of the message.
    await over("tá espera");
    await page.locator('.ws-state[data-voice="idle"]').waitFor();
    assert.equal(logs.filter((line) => /barge: commit/.test(line)).length, 1);
    await page.clock.runFor(2_400);
    assert.deepEqual(sent, ["me conta uma história"]);
  });

  test("listening · repeated empty local results suggest the browser engine without switching alone", { timeout: 30_000 }, async (t) => {
    const { page, mic, talk } = await listeningPage(t, open);
    // Opened by a click: acordado at once, on the local engine.
    await mic.getByRole("button", { name: "Permitir microfone" }).click();
    await mic.getByText("Escutando · fale agora").waitFor();
    for (let i = 0; i < 3; i++) await talk("", { speakMs: 400 });
    // The page clock is fake: let it run a moment so the suggestion is checked after it rendered.
    await page.clock.runFor(100);
    await mic.getByText(/reconhecimento local não entendeu as últimas falas/).waitFor();
    assert.equal(await mic.getByText(/Serviço do navegador/).count(), 0, "still the local engine");
    await mic.getByRole("button", { name: "Usar o serviço do navegador" }).click();
    await mic.getByText(/Serviço do navegador/).first().waitFor();
  });
}

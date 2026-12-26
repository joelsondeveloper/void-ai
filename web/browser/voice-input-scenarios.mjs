export function mockInput() {
  const mock = { contexts: 0, level: 0, pending: "", alternatives: [], finalDelay: 0, live: 0, spoken: [], recognition: null, requests: 0, starts: 0,
    permission: sessionStorage.getItem("mic-test-permission") ?? "prompt",
    pack: sessionStorage.getItem("mic-test-pack") ?? "available", deferred: false, audioError: sessionStorage.getItem("mic-test-audio-error") === "on",
    captureError: "", localFailure: "", constraints: [], phrases: null };
  window.inputMock = mock;
  // A partial result, as a recognizer with interimResults delivers it while the person is still talking.
  mock.interim = (text) => {
    const recognition = mock.recognition;
    if (recognition?.interimResults) recognition.onresult?.({ resultIndex: 0, results: [{ isFinal: false, length: 1, 0: { transcript: text } }] });
  };
  navigator.permissions.query = async () => ({ state: mock.permission });
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    mock.requests++;
    mock.constraints.push(constraints);
    if (mock.deferred) await new Promise((resolve, reject) => { mock.grant = resolve; mock.reject = reject; });
    if (mock.captureError) throw new DOMException("", mock.captureError);
    mock.permission = "granted";
    sessionStorage.setItem("mic-test-permission", "granted");
    mock.live++;
    const track = Object.assign(new EventTarget(), { readyState: "live", stop() { this.readyState = "ended"; mock.live--; } });
    return { getAudioTracks: () => [track], getTracks: () => [track] };
  };
  window.AudioContext = class {
    state = "running";
    constructor() { mock.contexts++; }
    resume() { return mock.audioError ? Promise.reject(new DOMException("", "NotAllowedError")) : Promise.resolve(); }
    close() { return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { getFloatTimeDomainData: (samples) => samples.fill(mock.level) }; }
  };
  window.SpeechRecognition = class {
    processLocally = false;
    static available() { return Promise.resolve(mock.pack); }
    start(track) {
      if (this.lang !== "pt-BR" || (this.processLocally ? track?.readyState !== "live" : track !== undefined)) throw new Error("unexpected STT input");
      mock.recognition = this;
      mock.starts++;
      if (this.phrases?.length) mock.phrases = [...this.phrases].map(({ phrase, boost }) => [phrase, boost]);
      if (this.processLocally && mock.localFailure) this.onerror?.({ error: mock.localFailure });
      else this.onstart?.();
    }
    stop() {
      const transcript = mock.pending;
      const alternatives = mock.alternatives;
      mock.pending = "";
      mock.alternatives = [];
      const result = { isFinal: true, length: 1 + alternatives.length, 0: { transcript } };
      alternatives.forEach((text, index) => { result[index + 1] = { transcript: text }; });
      const event = { resultIndex: 0, results: [result] };
      const deliver = () => {
        this.onresult?.(event);
        this.onresult?.(event);
        this.onend?.();
      };
      // A slow recognizer delivers the last final result some time after stop().
      if (mock.finalDelay) setTimeout(deliver, mock.finalDelay);
      else deliver();
    }
    abort() { if (mock.recognition === this) mock.recognition = null; }
  };
}

// Replace browser audio APIs only. Messages and snapshots use the real MOCK server.
/** Opens the Control Panel's Avançado tab with the listening diagnostics unfolded, and returns the panel. */
export async function openDiagnostics(page) {
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  await panel.getByRole("tab", { name: "Avançado" }).click();
  await panel.locator("summary", { hasText: "Diagnóstico da escuta" }).click();
  return panel;
}

/** The value (dd) of one term (dt) in a list of facts. */
export const fact = (list, term) => list.locator("div").filter({ has: list.page().getByText(term, { exact: true }) }).locator("dd");

export function voiceInputTests(test, open, assert, command) {
  test("microphone · manual and local wake, VAD, playback guard, idle expiry and privacy", { timeout: 30_000 }, async (t) => {
    const sent = [];
    const page = await open(t, { width: 390, height: 844 }, async (page) => {
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/messages") && request.postDataJSON().source === "voice") sent.push(request.postDataJSON());
      });
      // This scenario pins the playback guard with barge-in off (VOID_BARGE_IN=off): the microphone closes while VOID
      // speaks. With the default (on), voice-listening-scenarios.mjs covers the open microphone and the interruption.
      await page.route("**/api/system?*", async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        await route.fulfill({ response, json: { ...json, listening: { ...json.listening, bargeIn: false } } });
      });
      await page.addInitScript(mockInput);
      await page.addInitScript(() => {
        localStorage.setItem("void:voice-pause", "0.5");
        // 5 minutes is the shortest awake window; a saved 1 goes back to it.
        localStorage.setItem("void:voice-idle", "1");
        const engine = new EventTarget();
        engine.getVoices = () => [{ name: "Daniel", lang: "pt-BR", voiceURI: "daniel", localService: true }];
        engine.speak = (utterance) => { window.inputMock.spoken.push(utterance); utterance.onstart?.(); };
        engine.cancel = () => {};
        Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
        window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
      });
    });

    const mic = page.getByRole("region", { name: "Conversa" });
    const live = () => page.evaluate(() => window.inputMock.live);
    const talk = async (text) => {
      await page.evaluate((text) => Object.assign(window.inputMock, { pending: text, level: 0.1 }), text);
      await page.clock.runFor(160);
      await page.evaluate(() => { window.inputMock.level = 0; });
      await page.clock.runFor(600);
    };
    const finishAudio = async () => {
      await page.locator('.ws-state[data-voice="speaking"]').waitFor();
      assert.equal(await live(), 0);
      // The local voice now speaks one sentence at a time: end each one until the reply is over.
      for (let i = 0; i < 30 && !(await page.locator('.ws-state[data-voice="idle"]').count()); i++) {
        await page.evaluate(() => { const last = window.inputMock.spoken.at(-1); if (last && !last.ended) { last.ended = true; last.onend(); } });
      }
      await page.locator('.ws-state[data-voice="idle"]').waitFor();
    };

    await page.clock.install();
    assert.equal(await live(), 0);
    await mic.getByRole("button", { name: "Clique para falar" }).click();
    await mic.getByText("Escutando · fale agora").waitFor();
    await talk("Olá pelo microfone");
    await mic.getByText("Olá pelo microfone", { exact: true }).waitFor();
    await finishAudio();
    assert.deepEqual(sent.map(({ message, source }) => [message, source]), [["Olá pelo microfone", "voice"]]);

    // A click on the microphone is the wake word: acordado at once (docs/voice.md, máquina de estados).
    await mic.getByRole("button", { name: "Permitir microfone" }).click();
    await mic.getByText("Escutando · fale agora").waitFor();
    // Awake: the countdown of the window, at least 5 minutes even with a shorter value saved.
    await mic.locator(".voice-awake").getByText("Ouvindo · 5:00").waitFor();
    assert.equal(sent.length, 1);
    await talk("Pode continuar");
    await mic.getByText("Pode continuar", { exact: true }).waitFor();
    await page.locator('.ws-state[data-voice="speaking"]').waitFor();
    await talk("áudio do próprio VOID");
    assert.equal(await live(), 0);
    assert.equal(sent.length, 2);
    await page.evaluate(() => { window.inputMock.pending = ""; });
    await finishAudio();
    await page.clock.runFor(500);
    await mic.getByText("Escutando · fale agora").waitFor();
    await page.clock.fastForward(60_000);
    await mic.locator(".voice-awake").getByText("Ouvindo · 4:00").waitFor();
    await page.clock.fastForward(241_000);
    await mic.getByText(/diga “VOID”/).waitFor();
    assert.equal(await mic.locator(".voice-awake").count(), 0, "asleep: no countdown");
    // Asleep, a phrase without the name is not sent, and VOID says why.
    await talk("isso é conversa de fundo");
    await mic.getByText("Dormindo — diga “void” ou clique no microfone").waitFor();
    assert.equal(sent.length, 2);
    await talk("VOID, diga olá");
    await mic.getByText("diga olá", { exact: true }).waitFor();
    const requestsBeforeResume = await page.evaluate(() => window.inputMock.requests);
    await page.evaluate(() => { window.inputMock.permission = "prompt"; });
    await finishAudio();
    await page.clock.runFor(500);
    await mic.getByText(/Clique para retomar a escuta/).waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.requests), requestsBeforeResume);
    await mic.getByRole("button", { name: "Detalhes de áudio" }).click();
    await page.getByRole("dialog", { name: "Painel de controle" }).getByText(/Clique para retomar a escuta/).waitFor();
    await page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" }).click();
    await mic.getByRole("button", { name: "Retomar escuta" }).click();
    await mic.getByText("Escutando · fale agora").waitFor();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await mic.getByText("Microfone desligado", { exact: true }).waitFor();
    assert.equal(await live(), 0);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    // A short hide keeps the window: back awake on the same conversation.
    await mic.getByText("Escutando · fale agora").waitFor();
    assert.equal(await live(), 1);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await mic.getByText("Microfone desligado", { exact: true }).waitFor();
    assert.equal(await live(), 0);
    assert.deepEqual(sent.map(({ message }) => message), ["Olá pelo microfone", "Pode continuar", "diga olá"]);
  });

  test("voice state · opens asleep (dust), a phrase without “void” shows the notice, a click wakes into the ring", { timeout: 30_000 }, async (t) => {
    const sent = [];
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/messages") && request.postDataJSON().source === "voice") sent.push(request.postDataJSON().message);
      });
      // The permission was granted on an earlier visit: the microphone opens by itself, so VOID starts asleep.
      await page.addInitScript(() => {
        sessionStorage.setItem("mic-test-permission", "granted");
        localStorage.setItem("void:voice-hands-free-mic", "granted");
        localStorage.setItem("void:voice-pause", "0.5");
        // A system voice that says each sentence at once.
        const engine = new EventTarget();
        engine.getVoices = () => [{ name: "Daniel", lang: "pt-BR", voiceURI: "daniel", localService: true }];
        engine.speak = (utterance) => { utterance.onstart?.(); setTimeout(() => utterance.onend?.(), 50); };
        engine.cancel = () => {};
        Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
        window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
      });
      await page.addInitScript(mockInput);
    });
    const core = page.locator(".void-core");
    const voice = page.locator(".voice-indicator");
    const talk = async (text) => {
      await page.evaluate((text) => Object.assign(window.inputMock, { pending: text, level: 0.1 }), text);
      await page.waitForTimeout(200);
      await page.evaluate(() => { window.inputMock.level = 0; });
    };

    await page.waitForFunction(() => window.inputMock.live === 1 && !!window.inputMock.recognition);
    assert.equal(await core.getAttribute("data-mode"), "sleep", "the microphone open is not the ring: asleep is dust");
    await voice.getByText("Escuta local · diga “VOID”").waitFor();

    await talk("o lava");
    await voice.getByText("Dormindo — diga “void” ou clique no microfone").waitFor();
    assert.equal(await core.getAttribute("data-mode"), "sleep", "still asleep");
    assert.deepEqual(sent, [], "nothing is sent without “void”");

    const before = await page.evaluate(() => window.inputMock.requests);
    await page.getByRole("region", { name: "Conversa" }).getByRole("button", { name: "Clique para falar" }).click();
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "listen");
    await voice.getByText("Escutando · fale agora").waitFor();
    assert.equal(await voice.getByText("Dormindo — diga “void” ou clique no microfone").count(), 0, "the notice goes away awake");
    assert.equal(await page.evaluate(() => window.inputMock.requests), before, "the same open microphone: the click only wakes");

    await talk("que horas são");
    for (let i = 0; i < 100 && !sent.length; i++) await page.waitForTimeout(50);
    assert.deepEqual(sent, ["que horas são"], "awake, sent without “void”");
    // The reply is thought and spoken, and VOID comes back awake (the ring), not asleep.
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "listen" && !document.querySelector('.ws-state[data-voice="speaking"]'));
    // Only the user turns the microphone off: desligado is its own dim core.
    await page.getByRole("region", { name: "Conversa" }).getByRole("button", { name: "Desligar microfone" }).first().click();
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "off");
    assert.equal(await page.evaluate(() => window.inputMock.live), 0);
  });

  test("microphone · turned off by the user stays off: coming back to the page or the end of a reply never reopens it", { timeout: 30_000 }, async (t) => {
    // 0.3.5: an effect resumed the microphone whenever its conditions changed (the reply's audio ending, the page coming
    // back), even right after "Desligar microfone". The microphone must stay closed until the user opens it again.
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      await page.addInitScript(() => {
        sessionStorage.setItem("mic-test-permission", "granted");
        localStorage.setItem("void:voice-hands-free-mic", "granted");
      });
      await page.addInitScript(mockInput);
    });
    const conversation = page.getByRole("region", { name: "Conversa" });
    const mode = () => page.locator(".void-core").getAttribute("data-mode");
    await page.waitForFunction(() => window.inputMock.live === 1 && !!window.inputMock.recognition);
    assert.equal(await mode(), "sleep", "opens asleep by itself");

    await conversation.getByRole("button", { name: "Desligar microfone" }).first().click();
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "off" && window.inputMock.live === 0);
    const requests = await page.evaluate(() => window.inputMock.requests);

    // Coming back to the page (pageshow) re-runs the resume: it must not reopen a microphone the user closed.
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow")));
    await page.waitForTimeout(1_000);
    assert.equal(await page.evaluate(() => window.inputMock.live), 0, "still closed after the page comes back");
    assert.equal(await page.evaluate(() => window.inputMock.requests), requests, "no new microphone request");
    assert.equal(await mode(), "off");

    // A click opens it again (awake), and then a page return keeps it open as before.
    await conversation.getByRole("button", { name: "Clique para falar" }).first().click();
    await page.waitForFunction(() => window.inputMock.live === 1 && document.querySelector(".void-core")?.dataset.mode === "listen");
  });

  test("microphone · checks and installs the local pack before asking for microphone access", { timeout: 15_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 }, (page) => page.addInitScript(() => {
      localStorage.setItem("void:voice-browser-recognition", "off");
      window.pack = "downloadable";
      window.micRequests = 0;
      navigator.mediaDevices.getUserMedia = async () => {
        window.micRequests++;
        throw new DOMException("", "NotAllowedError");
      };
      window.SpeechRecognition = class {
        processLocally = false;
        static available() { return Promise.resolve(window.pack); }
        static install() { window.pack = "downloading"; return Promise.resolve(false); }
      };
    }));
    const manual = page.getByRole("button", { name: "Clique para falar" });
    const settings = page.getByRole("dialog", { name: "Painel de controle" });
    assert.equal(await manual.isDisabled(), true);
    // One action at rest (phase 5 of the Stark interface): the start button; the pack is installed from Settings.
    await page.getByRole("button", { name: "Permitir microfone" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Configurar microfone" }).count(), 0);
    await command(page, "abra configurações");
    const install = settings.getByRole("button", { name: "Instalar reconhecimento pt-BR" });
    await install.waitFor();
    assert.equal(await page.evaluate(() => window.micRequests), 0);
    await install.click();
    const verify = settings.getByRole("button", { name: "Verificar reconhecimento pt-BR" });
    await verify.waitFor();
    await page.evaluate(() => { window.pack = "available"; });
    await verify.click();
    await verify.waitFor({ state: "hidden" });
    await page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" }).click();
    await page.getByRole("button", { name: "Permitir microfone" }).click();
    await page.getByRole("button", { name: "Detalhes de áudio" }).click();
    await settings.getByText(/acesso ao microfone foi recusado/).waitFor();
    await page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" }).click();
    assert.equal(await page.evaluate(() => window.micRequests), 1);
    assert.equal(await page.getByRole("textbox", { name: "Mensagem para o VOID" }).isEnabled(), true);
  });

  test("microphone · explicit first run, granted reload, gesture retry and persistent opt-out", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 320, height: 740 }, (page) => page.addInitScript(mockInput));
    const setup = page.getByRole("button", { name: "Permitir microfone" });
    const resume = page.getByRole("button", { name: "Retomar escuta" });
    const focus = page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" });
    const settings = page.getByRole("dialog", { name: "Painel de controle" });
    const openSettings = () => command(page, "abra configurações");
    const voice = page.locator(".voice-indicator");
    // Opened by itself (granted earlier): dormindo. Opened by a click: acordado.
    const wake = voice.getByText(/Escuta local · diga/);
    const awake = voice.getByText("Escutando · fale agora");
    const live = () => page.evaluate(() => window.inputMock.live);
    const requests = () => page.evaluate(() => window.inputMock.requests);

    await setup.waitFor();
    assert.equal(await requests(), 0);
    assert.equal(await page.getByRole("button", { name: /Iniciar escuta mãos livres|Encerrar escuta/ }).count(), 0);
    assert.equal(await page.getByRole("slider").count(), 0);
    await openSettings();
    await settings.waitFor();
    const preference = settings.getByRole("switch", { name: "Mãos livres" });
    assert.equal(await preference.isChecked(), true);
    assert.equal(await settings.getByRole("switch", { name: "Ativar voz" }).isChecked(), true);
    assert.equal(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    await settings.getByRole("slider", { name: /Silêncio que encerra a frase/ }).press("ArrowRight");
    await settings.getByRole("slider", { name: /Dormir depois de/ }).press("ArrowRight");
    await focus.click();

    await page.evaluate(() => { window.inputMock.captureError = "NotAllowedError"; });
    await setup.click();
    await voice.getByText(/acesso ao microfone foi recusado/).waitFor();
    assert.equal(await live(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("void:voice-hands-free-mic")), null);
    await page.evaluate(() => { window.inputMock.captureError = ""; });
    await resume.click();
    await awake.waitFor();
    assert.equal(await live(), 1);
    assert.equal(await page.evaluate(() => localStorage.getItem("void:voice-hands-free-mic")), "granted");
    assert.equal(await setup.count() + await resume.count(), 0);

    await page.reload();
    await page.getByRole("button", { name: "Abrir comando de texto e voz" }).click();
    await wake.waitFor();
    assert.equal(await requests(), 1);
    await openSettings();
    await settings.waitFor();
    assert.equal(await live(), 0);
    await focus.click();
    await page.getByRole("button", { name: "Abrir comando de texto e voz" }).click();
    await wake.waitFor();
    await page.evaluate(() => sessionStorage.setItem("mic-test-audio-error", "on"));
    await page.reload();
    await page.getByRole("button", { name: "Abrir comando de texto e voz" }).click();
    await voice.getByText(/não conseguiu preparar o áudio/).waitFor();
    assert.equal(await requests(), 1);
    assert.equal(await live(), 0);
    await page.evaluate(() => { sessionStorage.removeItem("mic-test-audio-error"); window.inputMock.audioError = false; });
    await resume.click();
    await awake.waitFor();
    await page.evaluate(() => sessionStorage.setItem("mic-test-permission", "prompt"));
    await page.reload();
    await page.getByRole("button", { name: "Abrir comando de texto e voz" }).click();
    await resume.waitFor();
    assert.equal(await requests(), 0);
    await resume.click();
    await awake.waitFor();
    await page.evaluate(() => sessionStorage.setItem("mic-test-permission", "denied"));
    await page.reload();
    await page.getByRole("button", { name: "Abrir comando de texto e voz" }).click();
    await voice.getByText(/acesso ao microfone foi recusado/).waitFor();
    assert.equal(await requests(), 0);
    await openSettings();
    await settings.waitFor();
    await preference.uncheck();
    await page.reload();
    await page.getByRole("button", { name: "Abrir comando de texto e voz" }).click();
    await openSettings();
    await settings.waitFor();
    assert.equal(await preference.isChecked(), false);
    assert.equal(await requests(), 0);
    // The pause is now a ceiling for the adaptive pause, and its default went from 1 s to 2 s: one step right is 2.5 s.
    assert.equal(await settings.getByRole("slider", { name: /Silêncio que encerra a frase/ }).inputValue(), "2.5");
    assert.equal(await settings.getByRole("slider", { name: /Dormir depois de/ }).inputValue(), "6");
  });

  test("microphone · stale grants and errors, recognition abort and failure diagnostics", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 }, async (page) => {
      await page.addInitScript(() => localStorage.setItem("void:voice-browser-recognition", "off"));
      await page.addInitScript(mockInput);
    });
    const setup = page.getByRole("button", { name: "Permitir microfone" });
    // A click on the microphone wakes VOID: acordado.
    const wake = page.getByText("Escutando · fale agora");
    const settings = page.getByRole("button", { name: "Configurações", exact: true });
    const focus = page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" });
    await page.evaluate(() => { window.inputMock.deferred = true; });
    await setup.click();
    await settings.click();
    await focus.click();
    await page.evaluate(() => {
      window.inputMock.lateReject = window.inputMock.reject;
      window.inputMock.deferred = false;
    });
    await setup.click();
    await wake.waitFor();
    await page.evaluate(async () => {
      window.inputMock.lateReject(new DOMException("", "NotAllowedError"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(await wake.isVisible(), true);
    assert.equal(await page.evaluate(() => window.inputMock.live), 1);
    await page.evaluate(() => window.inputMock.recognition.onerror({ error: "aborted" }));
    await page.waitForFunction(() => window.inputMock.starts === 2);
    await page.evaluate(() => window.inputMock.recognition.onend());
    await page.waitForFunction(() => window.inputMock.starts === 3);
    await page.evaluate(() => window.inputMock.recognition.onerror({ error: "not-allowed" }));
    await page.getByText(/bloqueou o reconhecimento de fala local após abrir o microfone/).waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.live), 0);
    await page.getByRole("button", { name: "Detalhes de áudio" }).click();
    await (await openDiagnostics(page)).getByText(/permitido.*reconhecimento local · not-allowed/).waitFor();
    await focus.click();
    const resume = page.getByRole("button", { name: "Retomar escuta" });
    await page.evaluate(() => { window.inputMock.audioError = true; });
    await resume.click();
    await page.getByText(/não conseguiu preparar o áudio/).waitFor();
    await page.evaluate(() => Object.assign(window.inputMock, { audioError: false, deferred: true }));
    await resume.click();
    await settings.click();
    await page.evaluate(async () => {
      window.inputMock.grant();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(await page.evaluate(() => window.inputMock.live), 0);
  });

  test("microphone · policy diagnosis with the browser engine turned off", { timeout: 25_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 }, async (page) => {
      await page.addInitScript(mockInput);
      await page.addInitScript(() => {
        localStorage.setItem("void:voice-browser-recognition", "off");
        Object.defineProperty(document, "permissionsPolicy", { configurable: true, value: {
          features: () => ["on-device-speech-recognition"], allowsFeature: () => false,
        } });
      });
    });
    const setup = page.getByRole("button", { name: "Permitir microfone" });
    await setup.click();
    await page.waitForFunction(() => localStorage.getItem("void:voice-hands-free-mic") === "granted");
    await setup.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => {
      const { requests, live, starts } = window.inputMock;
      return [requests, live, starts, localStorage.getItem("void:voice-hands-free-mic")];
    }), [1, 0, 0, "granted"]);
    // Both open Settings: "Detalhes de áudio" when the page also has an audio issue, as on Linux CI, where the system has
    // no voice for the reply.
    await page.getByRole("button", { name: /^(Configurar microfone|Detalhes de áudio)$/ }).click();
    await page.getByText(/política desta página bloqueia o reconhecimento local/).waitFor();
    const fallback = page.getByRole("switch", { name: /Usar o serviço do navegador/ });
    assert.equal(await fallback.isChecked(), false);
    assert.equal(await page.evaluate(() => window.inputMock.requests), 1);
    await fallback.check();
    await page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" }).click();
    await page.getByText(/Serviço do navegador · diga/).waitFor();
    // A dropped connection is retried three times, the microphone open; the fourth in a row gives up with the reason.
    for (let attempt = 0; attempt < 3; attempt++) {
      const starts = await page.evaluate(() => window.inputMock.starts);
      await page.evaluate(() => window.inputMock.recognition.onerror({ error: "network" }));
      await page.waitForFunction((before) => window.inputMock.starts > before && window.inputMock.recognition, starts);
      assert.equal(await page.evaluate(() => window.inputMock.live), 1, "still open after a retried network error");
    }
    await page.evaluate(() => window.inputMock.recognition.onerror({ error: "network" }));
    await page.getByText(/serviço de reconhecimento do navegador não respondeu/).waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.live), 0);
  });

  test("microphone · local runtime failure falls back only when the browser engine was left on", { timeout: 25_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 }, (page) => page.addInitScript(() => {
      localStorage.setItem("void:voice-browser-recognition", "off");
    }).then(() => page.addInitScript(mockInput)));
    await page.evaluate(() => { window.inputMock.localFailure = "service-not-allowed"; });
    await page.getByRole("button", { name: "Permitir microfone" }).click();
    await page.getByText(/bloqueou o reconhecimento de fala local/).waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.starts), 1);
    await page.getByRole("button", { name: "Detalhes de áudio" }).click();
    await page.getByRole("switch", { name: /Usar o serviço do navegador/ }).check();
    await page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" }).click();
    await page.getByRole("button", { name: "Retomar escuta" }).click();
    await page.getByText(/Escutando · fale agora · Serviço do navegador/).waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.starts), 3);
  });

  test("microphone · no local pack (a phone): the browser engine is the default, with a notice and an opt-out", { timeout: 40_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 }, async (page) => {
      await page.addInitScript(() => sessionStorage.setItem("mic-test-pack", "unavailable"));
      await page.addInitScript(mockInput);
    });
    await page.getByRole("button", { name: "Permitir microfone" }).click();
    await page.getByText(/Escutando · fale agora · Serviço do navegador/).waitFor();
    assert.deepEqual(await page.evaluate(() => [window.inputMock.requests, window.inputMock.starts, window.inputMock.live]), [1, 1, 1]);
    await page.getByText(/O áudio é reconhecido pelo serviço do navegador/).waitFor();
    // The diagnostics screen says what the browser is, what the page allows and which engine runs.
    await page.getByRole("button", { name: "Configurações", exact: true }).click();
    const diagnostics = (await openDiagnostics(page)).getByLabel("Diagnóstico de voz do navegador");
    await fact(diagnostics, "Contexto seguro (HTTPS ou localhost)").getByText("sim", { exact: true }).waitFor();
    await fact(diagnostics, "Motor").getByText("serviço do navegador; pacote pt-BR indisponível").waitFor();
    await fact(diagnostics, "Navegador").waitFor();
    await fact(diagnostics, "Política da página").getByText(/^microfone /).waitFor();
    const ladder = page.getByRole("list", { name: "Formas de reconhecer a fala, em ordem" });
    await ladder.getByText(/reconhecimento local · pulado: não há pacote pt-BR/).waitFor();
    await ladder.getByText("serviço do navegador · escolhido").waitFor();
    await page.getByRole("tab", { name: "Voz" }).click();
    assert.equal(await page.getByRole("switch", { name: /Usar o serviço do navegador/ }).isChecked(), true);
    await page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" }).click();
    // Opting out stops the browser engine and is remembered.
    // Settings paused the microphone for a moment: the awake window survives it.
    await page.getByText(/Escutando · fale agora · Serviço do navegador/).waitFor({ timeout: 4_000 }).catch(async () => {
      throw new Error("mic did not resume: " + await page.locator(".voice-indicator").innerText());
    });
    await page.getByRole("button", { name: "Desligar", exact: true }).click();
    await page.getByText(/O áudio é reconhecido pelo serviço do navegador/).waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.inputMock.contexts), 2, "one AudioContext for the page and one at 16 kHz for the service's track, also after reopening the microphone");
    assert.equal(await page.evaluate(() => localStorage.getItem("void:voice-browser-recognition")), "off");
    assert.equal(await page.evaluate(() => window.inputMock.live), 0);
  });

  test("microphone · a local runtime failure falls back to the browser engine by default", { timeout: 25_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 }, (page) => page.addInitScript(mockInput));
    await page.evaluate(() => { window.inputMock.localFailure = "service-not-allowed"; });
    await page.getByRole("button", { name: "Permitir microfone" }).click();
    await page.getByText(/Escutando · fale agora · Serviço do navegador/).waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.live), 1);
  });

  test("microphone · ?debug=voz shows the events and runs the A/B test on the page, without VOID's own capture", { timeout: 60_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 }, async (page) => {
      // Granted on an earlier visit: the microphone opens by itself and VOID is dormindo, listening for its name.
      await page.addInitScript(() => {
        sessionStorage.setItem("mic-test-pack", "unavailable");
        sessionStorage.setItem("mic-test-permission", "granted");
        localStorage.setItem("void:voice-hands-free-mic", "granted");
      });
      await page.addInitScript(mockInput);
    });
    const panel = page.getByRole("region", { name: "Depuração de voz" });
    assert.equal(await panel.count(), 0, "only when asked for");
    await page.goto(page.url() + "?debug=voz");
    await panel.waitFor();
    await panel.getByRole("button", { name: "Recolher" }).click();
    // A phone opens in Focus: the microphone button is in the command overlay.
    await page.getByRole("button", { name: "Abrir comando de texto e voz" }).click();
    await page.locator(".voice-indicator").getByText(/Serviço do navegador · diga/).waitFor();
    await panel.getByRole("button", { name: "Abrir" }).click();
    // The machine's state and its transitions, with the reason.
    await panel.getByText("Estado da voz · DORMINDO").waitFor();
    await panel.getByText(/desligado → dormindo · escuta aberta sozinha/).first().waitFor();
    await panel.getByText("rec.onstart", { exact: true }).waitFor();
    await panel.getByText(/getUserMedia=1 starts=1/).waitFor();
    await panel.getByText(/Perfil: Computador · mãos livres[\s\S]*3\. serviço do navegador · escolhido/).waitFor();
    await page.evaluate(() => window.inputMock.recognition.onerror({ error: "no-speech" }));
    await panel.getByText(/mute=1/).waitFor();
    // The hints and the refused wake words are on the panel, with what was heard.
    const hinted = await page.evaluate(() => typeof window.SpeechRecognitionPhrase === "function");
    await panel.getByText(hinted ? /Dica de frases .* aplicadas, reforço 6/ : /Dica de frases .* sem suporte/).waitFor();
    await page.waitForFunction(() => window.inputMock.recognition?.onresult);
    await page.evaluate(() => window.inputMock.recognition.onresult({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: "o lava", confidence: 0.8 } }] }));
    await panel.getByText("“o lava”").waitFor();

    // Test A: VOID lets the microphone go, and the recognizer runs alone.
    await panel.getByRole("button", { name: "Teste A" }).click();
    await panel.getByRole("button", { name: "Fale agora…" }).waitFor();
    assert.equal(await panel.getByRole("button", { name: "Fechar", exact: true }).isDisabled(), true, "the panel stays while a test runs");
    assert.equal(await page.evaluate(() => window.inputMock.live), 0);
    await page.evaluate(() => {
      window.inputMock.recognition.onresult({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: "void que horas são", confidence: 0.9 } }] });
      window.inputMock.recognition.onend();
    });
    await panel.getByText(/Teste A .*1 resultados, 1 finais.*void que horas são/).waitFor();
    // Test B: a capture is open next to it, and is closed at the end.
    await page.evaluate(() => { window.inputMock.level = 0.1; });
    await panel.getByRole("button", { name: "Teste B" }).click();
    await page.waitForFunction(() => window.inputMock.live === 1 && window.inputMock.recognition);
    await page.waitForTimeout(200);
    await page.evaluate(() => window.inputMock.recognition.onend());
    await panel.getByText(/Causa confirmada/).waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.live), 0);
    assert.equal(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth), true, "fits a phone");
    await panel.getByRole("button", { name: "Fechar", exact: true }).click();
    await panel.waitFor({ state: "detached" });
  });

  test("microphone · touch profile: tap, talk, hear the reply, talk again, and touch to interrupt", { timeout: 60_000 }, async (t) => {
    const sent = [];
    const page = await open(t, { width: 390, height: 844 }, async (page) => {
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/messages") && request.postDataJSON().source === "voice") sent.push(request.postDataJSON().message);
      });
      await page.addInitScript(() => sessionStorage.setItem("mic-test-pack", "unavailable"));
      await page.addInitScript(mockInput);
      await page.addInitScript(() => {
        const match = window.matchMedia.bind(window);
        window.matchMedia = (query) => query === "(pointer: coarse)" ? Object.assign(new EventTarget(), { matches: true, media: query }) : match(query);
        const engine = new EventTarget();
        engine.getVoices = () => [{ name: "Daniel", lang: "pt-BR", voiceURI: "daniel", localService: true }];
        engine.speak = (utterance) => { window.inputMock.spoken.push(utterance); utterance.onstart?.(); };
        engine.cancel = () => {};
        Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
        window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
      });
    });
    const starts = () => page.evaluate(() => window.inputMock.starts);
    const turn = (count) => page.waitForFunction((count) => window.inputMock.starts === count && !!window.inputMock.recognition, count);
    const talk = (text) => page.evaluate((text) => {
      const { recognition } = window.inputMock;
      const result = (isFinal, confidence) => recognition.onresult({ resultIndex: 0, results: [{ isFinal, length: 1, 0: { transcript: text, confidence } }] });
      result(false, 1);
      result(true, 0.82);
      recognition.onend();
    }, text);
    const speaking = page.locator('.focus-shell[data-core-mode="speak"]');

    // A phone opens in Focus, and the button is right there.
    await page.reload();
    await page.locator(".focus-shell").waitFor();
    await page.getByRole("button", { name: "Tocar para falar" }).click();
    await turn(1);
    assert.equal(await page.evaluate(() => window.inputMock.recognition.continuous), false);
    await page.getByRole("button", { name: "Encerrar escuta" }).waitFor();
    await page.evaluate(() => window.inputMock.interim("void olá"));
    await page.locator(".focus-caption").getByText("void olá").waitFor();
    await talk("Void olá pelo celular");
    await speaking.waitFor();
    assert.deepEqual(sent, ["olá pelo celular"]);
    await page.getByText("toque na tela para interromper", { exact: true }).waitFor();
    assert.equal(await starts(), 1, "half-duplex: nothing listens while VOID speaks");

    // A touch on a control or a drag is not an interruption; a touch on the screen is.
    await page.mouse.move(60, 300); await page.mouse.down(); await page.mouse.move(60, 400); await page.mouse.up();
    assert.equal(await speaking.count(), 1);
    await page.mouse.click(60, 300);
    await speaking.waitFor({ state: "detached" });
    await turn(2);
    // The next sentence needs no touch on the button.
    await talk("pode continuar");
    await speaking.waitFor();
    assert.deepEqual(sent, ["olá pelo celular", "pode continuar"]);
    await page.mouse.click(60, 300);

    for (const count of [3, 4, 5]) {
      await turn(count);
      await page.evaluate(() => { const { recognition } = window.inputMock; recognition.onerror({ error: "no-speech" }); recognition.onend(); });
    }
    await page.getByText(/Não ouvi nada nas últimas 3 tentativas/).first().waitFor();
    await page.waitForTimeout(800);
    assert.equal(await starts(), 5);
    const again = page.getByRole("button", { name: "Tocar para tentar de novo" });
    await again.click();
    await turn(6);
    await page.getByRole("button", { name: "Encerrar escuta" }).click();
    await page.getByRole("button", { name: "Tocar para falar" }).waitFor();
    // No dormindo on a phone: the microphone off is desligado, a dim core, not the sleeping dust.
    await page.locator('.focus-shell[data-core-mode="off"]').waitFor();
    assert.equal(await page.evaluate(() => window.inputMock.requests), 0, "VOID never opens the microphone next to the recognizer");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    if (process.env.TOUCH_SHOT) await page.screenshot({ path: process.env.TOUCH_SHOT });
  });
}

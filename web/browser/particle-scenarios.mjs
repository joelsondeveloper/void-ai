// Part D (0.2): the particle core in Focus, its states, the Workspace transition, the text bar and the mixed turn.
// Shares the mock server of singularity.test.mjs. Snapshots are pushed through a fake EventSource, as in
// voice-scenarios.mjs, so every state is deterministic; the core itself is the real one.
import { join } from "node:path";
import sharp from "sharp";
import { mockInput } from "./voice-input-scenarios.mjs";

/**
 * What the person actually sees around the core: a screenshot of the page (every layer on top of the canvas included),
 * counted in lit pixels. A layer that paints over the canvas, a canvas of size 0 or a core too dark to see all give 0.
 */
async function litPixels(page) {
  const { width, height } = page.viewportSize();
  const side = Math.round(Math.min(width, height) * 0.8);
  const clip = { x: Math.round((width - side) / 2), y: Math.max(0, Math.round(height * 0.4 - side / 2)), width: side, height: side };
  const { data, info } = await sharp(await page.screenshot({ clip })).raw().toBuffer({ resolveWithObject: true });
  let lit = 0;
  for (let i = 0; i < data.length; i += info.channels) if (Math.max(data[i], data[i + 1], data[i + 2]) > 60) lit++;
  return lit;
}

/** Fake EventSource and system voice, before the page loads. The voice speaks until `endSpeech()` and emits word boundaries. */
function stubs() {
  localStorage.setItem("void:session", "one");
  const sources = [];
  let sequence = 0;
  window.EventSource = class extends EventTarget {
    constructor(url) { super(); this.url = url; sources.push(this); }
    close() { this.closed = true; }
  };
  window.breakStream = () => sources.findLast((item) => !item.closed)?.onerror?.();
  window.pushSnapshot = (snapshot) => {
    const source = sources.findLast((item) => !item.closed && item.url.includes("/" + snapshot.sessionId + "/"));
    if (!source) return false;
    source.dispatchEvent(new MessageEvent("snapshot", { data: JSON.stringify(snapshot), lastEventId: String(++sequence) }));
    return true;
  };
  const spoken = [];
  let current;
  window.speechMock = { spoken, boundaries: 0 };
  const engine = new EventTarget();
  engine.getVoices = () => [{ name: "Daniel", lang: "pt-BR", voiceURI: "daniel", localService: true }];
  engine.speak = (utterance) => {
    spoken.push(utterance.text);
    current = utterance;
    utterance.onstart?.();
    // Real boundary events, as the system voice sends them for each word.
    utterance.timer = setInterval(() => { window.speechMock.boundaries++; utterance.dispatchEvent(new Event("boundary")); }, 180);
  };
  engine.cancel = () => { if (current) clearInterval(current.timer); };
  window.endSpeech = () => { if (current) { clearInterval(current.timer); current.onend?.(); current.dispatchEvent(new Event("end")); } };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: engine });
  window.SpeechSynthesisUtterance = class extends EventTarget { constructor(text) { super(); this.text = text; } };
}

const core = (page) => page.locator(".void-core");
const coreMode = (page) => core(page).getAttribute("data-mode");

export function particleTests(test, open, assert, captures) {
  // Prints only (VOID_WEB_SCREENSHOTS): a short wait so the particles settle into the state before the shot.
  const capture = async (page, name) => {
    if (!captures) return;
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: join(captures, "void-core-" + name + ".png") });
  };
  const sessions = (page) => page.route("**/api/sessions", (route) => route.fulfill({ json: [{ id: "one", title: "Sessão um" }] }));
  const push = (page, turns, active = null, extra = {}) => page.waitForFunction((snapshot) => window.pushSnapshot(snapshot),
    { sessionId: "one", turns, active, notices: [], executions: [], ...extra });
  const turn = (id, request, response, extra = {}) => ({ id, request, response, failure: null, executionId: null, model: null, ...extra });

  test("particle core · every state follows the voice state: off, thinking, researching, speaking (real voice level), back off, no connection", { timeout: 45_000 }, async (t) => {
    let turnId = "";
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      await sessions(page);
      await page.route("**/api/sessions/one/messages", async (route) => {
        turnId = route.request().postDataJSON().id;
        await route.fulfill({ status: 202, json: { id: turnId } });
      });
      await page.addInitScript(stubs);
    });
    page.setDefaultTimeout(8_000);
    await push(page, []);
    // No microphone permission yet: the voice state is desligado, a dim core that is not the sleeping dust.
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "off");
    await page.getByText("microfone desligado · ou aperte espaço para escrever").waitFor();
    assert.equal(await page.locator(".focus-shell [role=status]").first().textContent(), "Microfone desligado");
    // No history, notices or chips in Focus.
    assert.equal(await page.locator(".focus-shell .turn, .focus-shell .notice, .focus-shell .sources-chip").count(), 0);
    await capture(page, "off");

    // Sent from the text bar, as a user would: the voice now expects this reply.
    await page.keyboard.type("quanto é 15% de 80?");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector(".focus-bar") === null);
    const ask = turn(turnId, "quanto é 15% de 80?", null);
    await push(page, [ask], { turnId, draft: "" });
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "think");
    await page.getByText("Pensando…", { exact: true }).waitFor();
    await capture(page, "think");

    // Words in the draft are not an event: "Pesquisando…" alone keeps the core thinking (0.4.4, no regex guess).
    await push(page, [ask], { turnId, draft: "Pesquisando…" });
    await page.waitForTimeout(300);
    assert.equal(await coreMode(page), "think");
    // Researching comes from a real event: a research specialist step running in the active execution.
    const at = new Date().toISOString();
    const run = { id: "run-1", revision: "1", createdAt: at, updatedAt: at, status: "running", effort: "medium", reason: null, extension: null,
      actions: ["pause", "cancel"], limits: { calls: 4, steps: 3, pauseAfterMs: 60_000, outputTokens: 4_000 },
      usage: { calls: 1, steps: 1, elapsedMs: 900, outputTokens: 80 }, routes: null, served: [],
      steps: [{ id: "A", agentId: "research-agent", objective: "Buscar fontes.", dependsOn: [], status: "running", output: null, failure: null,
        startedAt: at, finishedAt: null }] };
    await push(page, [{ ...ask, executionId: "run-1" }], { turnId, executionId: "run-1", draft: "" }, { executions: [run] });
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "research");
    await capture(page, "research");

    // The reply arrives: the system voice speaks it, and the core reads the voice's real word boundaries.
    await push(page, [{ ...ask, response: "12.", tone: "neutro" }]);
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "speak");
    await page.waitForFunction(() => window.speechMock.boundaries >= 3);
    await page.getByText("12.", { exact: true }).waitFor();
    await capture(page, "speak");
    assert.deepEqual(await page.evaluate(() => window.speechMock.spoken), ["12."]);

    // Done speaking: typed with the microphone off, so back to desligado (never the ring), the answer still on screen.
    await page.evaluate(() => window.endSpeech());
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "off");
    await page.locator(".focus-caption").getByText("12.", { exact: true }).waitFor();

    // The event stream drops: no connection.
    await page.evaluate(() => window.breakStream());
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "error");
    await page.getByText("Perdi a conexão. Tentando de novo…").waitFor();
    await capture(page, "error");
  });

  test("clean screen · only the core; a tap wakes; Esc and the top edge reveal the controls for a moment; a caption only without voice; kept after a reload", { timeout: 60_000 }, async (t) => {
    let turnId = "";
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      await sessions(page);
      await page.route("**/api/sessions/one/messages", async (route) => {
        turnId = route.request().postDataJSON().id;
        await route.fulfill({ status: 202, json: { id: turnId } });
      });
      // Set once, before the first load: the clean screen on, and the voice output off (so the reply is a caption).
      await page.addInitScript(() => {
        if (sessionStorage.getItem("clean-test")) return;
        sessionStorage.setItem("clean-test", "1");
        localStorage.setItem("void:clean-screen", "on");
        localStorage.setItem("void:voice-enabled", "off");
      });
      await page.addInitScript(stubs);
      await page.addInitScript(mockInput);
    });
    page.setDefaultTimeout(8_000);
    await push(page, []);
    const controls = page.locator(".clean-controls");
    await page.locator('.focus-shell[data-clean="true"]').waitFor();
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "off");
    // Only the core: one button (the core itself), no top bar, status, hints, caption or voice indicator.
    const buttons = await page.locator("button:visible").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? item.textContent));
    assert.deepEqual(buttons, ["Clique para falar"]);
    assert.equal(await page.locator(".focus-top, .focus-caption, .focus-hint, .focus-talk, .voice-indicator, .core-orb").count(), 0);
    await capture(page, "clean");

    // Esc reveals the controls; about 4 seconds later they hide again.
    await page.keyboard.press("Escape");
    await controls.getByRole("button", { name: "Configurações" }).waitFor();
    await controls.getByRole("button", { name: "Sair da tela limpa" }).waitFor();
    await controls.waitFor({ state: "detached", timeout: 7_000 });
    // So does the mouse at the top edge.
    await page.mouse.move(640, 500);
    await page.mouse.move(640, 8);
    await controls.waitFor();
    await page.mouse.move(640, 700);
    await controls.waitFor({ state: "detached", timeout: 7_000 });

    // A click on the core is "Clique para falar": the microphone opens and VOID wakes (the ring).
    await page.getByRole("button", { name: "Clique para falar" }).click();
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "listen");
    assert.equal(await page.locator(".focus-top, .voice-indicator").count(), 0, "still no text while awake");

    // The space bar opens the text bar even with the focus on the core; it goes away after sending.
    await page.keyboard.press("Space");
    const bar = page.getByRole("textbox", { name: "Escreva para o VOID" });
    await bar.waitFor();
    await page.keyboard.type("quanto é 15% de 80?");
    await page.keyboard.press("Enter");
    await bar.waitFor({ state: "detached" });
    const ask = turn(turnId, "quanto é 15% de 80?", null);
    await push(page, [ask], { turnId, draft: "" });
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "think");
    // The voice output is off: the reply is a short caption under the core, and it fades by itself.
    await push(page, [{ ...ask, response: "12.", tone: "neutro" }]);
    const caption = page.locator(".clean-caption");
    await caption.getByText("12.", { exact: true }).waitFor();
    await caption.waitFor({ state: "detached", timeout: 11_000 });
    // The bar also goes away when the focus leaves it.
    await page.keyboard.press("Space");
    await bar.waitFor();
    await page.evaluate(() => document.activeElement?.blur());
    await bar.waitFor({ state: "detached" });

    // Saved for this device: still clean after a reload. Ctrl+. brings back exactly today's screen.
    await page.reload();
    await page.locator('.focus-shell[data-clean="true"]').waitFor();
    await page.keyboard.press("Control+Period");
    await page.locator(".focus-top").waitFor();
    assert.equal(await page.locator("[data-clean]").count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("void:clean-screen")), "off");
    await page.keyboard.press("Control+Period");
    await page.locator('.focus-shell[data-clean="true"]').waitFor();
  });

  test("clean screen · the core stays visible and animated in every state, after a reload and on a phone", { timeout: 90_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      await sessions(page);
      // Before the first load only: the clean screen on, and the microphone permission still to be asked (desligado).
      await page.addInitScript(() => {
        if (sessionStorage.getItem("clean-core-test")) return;
        sessionStorage.setItem("clean-core-test", "1");
        localStorage.setItem("void:clean-screen", "on");
      });
      await page.addInitScript(stubs);
      await page.addInitScript(mockInput);
    });
    const mode = (expected) => page.waitForFunction((expected) => document.querySelector(".void-core")?.dataset.mode === expected, expected);
    // Visible: the canvas has a size and is shown, the screen around the core has lit pixels, and they move.
    const visible = async (state) => {
      await page.waitForTimeout(1_800);
      const canvas = await page.locator(".void-core canvas").evaluate((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { width: element.width, height: element.height, box: box.width * box.height, display: style.display, visibility: style.visibility,
          running: element.parentElement?.dataset.running };
      });
      assert.ok(canvas.width > 0 && canvas.height > 0 && canvas.box > 0, state + ": the canvas has a size " + JSON.stringify(canvas));
      assert.ok(canvas.display !== "none" && canvas.visibility === "visible", state + ": the canvas is shown " + JSON.stringify(canvas));
      const first = await litPixels(page);
      assert.ok(first > 300, state + ": the core is visible on the screen (" + first + " lit pixels)");
      await page.waitForTimeout(700);
      const shot = async () => page.screenshot({ clip: { x: 0, y: 0, width: page.viewportSize().width, height: page.viewportSize().height } });
      const [a, b] = [await shot(), (await page.waitForTimeout(400), await shot())];
      assert.ok(!a.equals(b), state + ": the core is animated");
    };

    await push(page, []);
    await page.locator('.focus-shell[data-clean="true"]').waitFor();
    await mode("off");
    await visible("desligado");
    // A click on the core opens the microphone: acordado (the ring).
    await page.getByRole("button", { name: "Clique para falar" }).click();
    await mode("listen");
    await visible("acordado");
    // A reload with the permission granted opens the microphone by itself: dormindo (the dust).
    await page.reload();
    await push(page, []);
    await page.locator('.focus-shell[data-clean="true"]').waitFor();
    await mode("sleep");
    await visible("dormindo, depois de recarregar");
    // The microphone off from the revealed controls: desligado again, still visible.
    await page.keyboard.press("Escape");
    await page.locator(".clean-controls").getByRole("button", { name: "Desligar microfone" }).click();
    await mode("off");
    await visible("desligado, depois de recarregar");

    // A phone-sized screen.
    await page.setViewportSize({ width: 390, height: 844 });
    await visible("desligado, celular");
    await page.getByRole("button", { name: "Clique para falar" }).click();
    await mode("listen");
    await visible("acordado, celular");
    await capture(page, "clean-phone");
  });

  test("clean screen · the docked orb with the microphone off is a thin ring, discreet but clearly visible and turning (desktop and phone)", { timeout: 40_000 }, async (t) => {
    const page = await open(t, { width: 1440, height: 900 }, async (page) => {
      await sessions(page);
      await page.addInitScript(stubs);
    });
    await push(page, []);
    await page.getByRole("button", { name: "Abrir workspace" }).click();
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.docked === "true");
    assert.equal(await coreMode(page), "off");
    // Bright pixels (over 140) of the orb, and how many of them sit on a ring away from the center.
    const ring = async () => {
      const box = await core(page).boundingBox();
      const clip = { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
      const { data, info } = await sharp(await page.screenshot({ clip })).raw().toBuffer({ resolveWithObject: true });
      let bright = 0, outer = 0;
      for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
        const i = (y * info.width + x) * info.channels;
        if (Math.max(data[i], data[i + 1], data[i + 2]) <= 140) continue;
        bright++;
        if (Math.hypot(x - info.width / 2, y - info.height / 2) > info.width * 0.22) outer++;
      }
      return { bright, outer, side: clip.width };
    };
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForFunction(() => document.querySelector(".void-core").getBoundingClientRect().width < 120);
      await page.waitForTimeout(2_000);
      const seen = await ring();
      // Up to 0.4.11 the 92 px orb drew the off core as a 16 px dot at 0.42 brightness, nearly lost on the black.
      const least = seen.side > 60 ? 300 : 60;
      assert.ok(seen.bright >= least, `docked and off at ${viewport.width} px: ${JSON.stringify(seen)}`);
      assert.ok(seen.outer >= seen.bright * 0.8, `a ring, not a dot in the middle: ${JSON.stringify(seen)}`);
      const box = await core(page).boundingBox();
      const shot = () => page.screenshot({ clip: { x: box.x, y: box.y, width: box.width, height: box.height } });
      const a = await shot();
      await page.waitForTimeout(600);
      assert.ok(!a.equals(await shot()), `docked and off at ${viewport.width} px: it turns`);
      if (viewport.width > 600) await capture(page, "workspace-orb-off");
    }
  });

  test("particle core · the tone of the reply reaches the core; 2D is the default and 3D is a setting", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      await sessions(page);
      await page.addInitScript(stubs);
    });
    await push(page, [turn("t1", "passei na prova!!", "Aprovado. Bem feito.", { tone: "animado" })]);
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.tone === "animado");
    assert.equal(await core(page).getAttribute("data-dim"), "2d");
    await page.getByRole("button", { name: "Abrir workspace" }).click();
    await page.getByRole("button", { name: "Configurações", exact: true }).click();
    await page.getByRole("tab", { name: "Aparência" }).click();
    await page.getByRole("radio", { name: "3D" }).check();
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.dim === "3d");
    assert.equal(await page.evaluate(() => localStorage.getItem("void:core-dim")), "3d");
    const sound = page.getByRole("switch", { name: "Sons de acordar e dormir" });
    assert.equal(await sound.isChecked(), true);
    await sound.uncheck();
    assert.equal(await page.evaluate(() => localStorage.getItem("void:core-sound")), "off");
  });

  test("particle core · the Workspace grows out of the core: it docks as a small orb in the corner and grows back to Focus", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      await sessions(page);
      await page.addInitScript(stubs);
    });
    await push(page, [turn("t1", "oi", "Presente. Diga.")]);
    const full = await core(page).boundingBox();
    assert.ok(full && full.width >= 1270 && full.height >= 790, "full screen in Focus");
    await page.getByRole("button", { name: "Abrir workspace" }).click();
    await page.locator(".shell.wide").waitFor();
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.docked === "true");
    // reducedMotion: the transition is instant here; with motion it takes 0.7 s.
    await page.waitForFunction(() => document.querySelector(".void-core").getBoundingClientRect().width < 120);
    const orb = await core(page).boundingBox();
    assert.ok(orb && orb.x > 1100 && orb.y > 650, "docked in the bottom-right corner: " + JSON.stringify(orb));
    // The Workspace keeps the conversation as before, and the orb keeps showing the state.
    await page.getByText("Presente. Diga.", { exact: true }).waitFor();
    assert.match(await page.getByRole("button", { name: /^VOID · .+\. Voltar ao modo foco$/ }).getAttribute("aria-label"), /Ouvindo|Dormindo|Microfone desligado/);
    await capture(page, "workspace");
    await page.getByRole("button", { name: /Voltar ao modo foco/ }).click();
    await page.locator(".focus-shell").waitFor();
    await page.waitForFunction(() => document.querySelector(".void-core").getBoundingClientRect().width > 1200);
  });

  test("particle core · space or typing opens the text bar under the core, Enter sends and Esc closes", { timeout: 30_000 }, async (t) => {
    const sent = [];
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      await sessions(page);
      await page.route("**/api/sessions/one/messages", async (route) => {
        const { id, message } = route.request().postDataJSON();
        sent.push(message);
        await route.fulfill({ status: 202, json: { id } });
      });
      await page.addInitScript(stubs);
    });
    await push(page, []);
    const bar = page.getByRole("textbox", { name: "Escreva para o VOID" });
    await page.keyboard.press("Space");
    await bar.waitFor();
    assert.equal(await bar.evaluate((element) => element === document.activeElement), true, "the bar takes the focus");
    assert.equal(await core(page).getAttribute("data-mode"), "off", "the bar is not the voice: the core keeps the voice state");
    await capture(page, "text-bar");
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "detached" });
    await page.keyboard.type("q");
    await bar.waitFor();
    assert.equal(await bar.inputValue(), "q", "typing opens the bar with that letter");
    await page.keyboard.type("ue horas são?");
    await page.keyboard.press("Enter");
    await bar.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.mode === "think");
    assert.deepEqual(sent, ["que horas são?"]);
    // The full command (microphone, stop, last reply) stays one shortcut away, without polluting the screen.
    await page.keyboard.press("Control+k");
    await page.getByRole("region", { name: "Comando de texto e voz" }).waitFor();
  });

  test("item 10 · a mixed turn (interface action + content) opens the Workspace and is shown and spoken", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 1280, height: 800 }, async (page) => {
      await sessions(page);
      await page.route("**/api/sessions/one/messages", async (route) => {
        const { id } = route.request().postDataJSON();
        const request = "abre o workspace e me diz que horas são";
        // As the server does: the active turn first, then the final reply with the interface action.
        await page.waitForFunction(({ turnId, request }) => window.pushSnapshot({ sessionId: "one", notices: [], executions: [],
          active: { turnId, draft: "" }, turns: [{ id: turnId, request, response: null, failure: null, executionId: null, model: null }] }),
        { turnId: id, request });
        await route.fulfill({ status: 202, json: { id } });
        await page.waitForFunction(({ turnId, request }) => window.pushSnapshot({ sessionId: "one", active: null, notices: [], executions: [],
          turns: [{ id: turnId, request, response: "Abri o workspace. São 14h32.", failure: null, executionId: null, model: null, tone: "neutro" }],
          ui: { turnId, action: { type: "switch_mode", mode: "workspace" } } }), { turnId: id, request });
      });
      await page.addInitScript(stubs);
    });
    page.setDefaultTimeout(8_000);
    await push(page, []);
    await page.keyboard.type("abre o workspace e me diz que horas são");
    await page.keyboard.press("Enter");
    await page.locator(".shell.wide").waitFor();
    await page.locator(".turn").getByText("Abri o workspace. São 14h32.", { exact: true }).waitFor();
    // Spoken in parts, written for the ear ("uórk spêis", the time in full): the first part is the reply's start.
    await page.waitForFunction(() => window.speechMock.spoken.some((text) => text.startsWith("Abri o ")));
  });

  test("particle core · pauses with the tab hidden, keeps a smooth frame rate, and fits a phone", { timeout: 30_000 }, async (t) => {
    const page = await open(t, { width: 390, height: 844 }, async (page) => {
      await sessions(page);
      await page.addInitScript(stubs);
    });
    await push(page, []);
    // Resting (off or asleep) is 20 a second by design: the smoothness is judged while the mouse moves the particles.
    for (let i = 0; i < 25; i++) { await page.mouse.move(150 + i * 3, 300); await page.waitForTimeout(100); }
    await page.waitForFunction(() => Number(document.querySelector(".void-core")?.dataset.fps) > 0);
    // Headless Edge on this machine; the 60 fps target is for a real notebook. Here it must at least not stall.
    const fps = Number(await core(page).getAttribute("data-fps"));
    assert.ok(fps >= 20, "frame rate " + fps);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "no horizontal scroll");
    await page.keyboard.press("Space");
    const bar = await page.locator(".focus-bar").boundingBox();
    assert.ok(bar && bar.width <= 390 && bar.y > 700, "the bar sits at the bottom on a phone: " + JSON.stringify(bar));
    const caption = await page.locator(".focus-caption-wrap").boundingBox();
    // The core's circle ends at 40% of the height plus 31% of the smaller side; the caption starts below it.
    assert.ok(caption && caption.y >= 844 * 0.4 + 390 * 0.31, "the caption sits under the core: " + JSON.stringify(caption));
    await capture(page, "mobile");
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(() => document.querySelector(".void-core")?.dataset.running === "false");
  });
}

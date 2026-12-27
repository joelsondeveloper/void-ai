import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { voiceTests } from "./voice-scenarios.mjs";
import { voiceInputTests } from "./voice-input-scenarios.mjs";
import { desktopTests } from "./desktop-scenarios.mjs";
import { voiceListeningTests } from "./voice-listening-scenarios.mjs";
import { particleTests } from "./particle-scenarios.mjs";
import { controlPanelTests } from "./control-panel-scenarios.mjs";
import { foundationTests } from "./foundation-scenarios.mjs";
import { hudTests } from "./hud-scenarios.mjs";
import { workspaceTests } from "./workspace-scenarios.mjs";
import { displayTests } from "./display-scenarios.mjs";
import { finishTests } from "./finish-scenarios.mjs";
import { secretaryTests } from "./secretary-scenarios.mjs";

let server, generatedServer, generatedBase, liveServer, browser, directory, base;
const captures = process.env.VOID_WEB_SCREENSHOTS;
async function startServer(database, mode = "MOCK", maxCalls = 2) {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const base = "http://127.0.0.1:" + port;
  const args = ["--import", "tsx", "web/server.mjs"];
  if (mode === "LIVE") args.push("--live");
  const server = spawn(process.execPath, args, {
    env: { ...process.env, VOID_WEB_PORT: String(port), VOID_WEB_DB: database,
      VOID_WEB_MAX_CALLS: String(maxCalls), NEXT_TELEMETRY_DISABLED: "1", VOID_HUD_GALLERY: "1",
      OPENROUTER_API_KEY: "", ELEVENLABS_API_KEY: "", VOID_ELEVENLABS_TTS: "0" },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => { server.kill(); reject(new Error("Servidor web indisponível: " + output)); }, 60_000);
    const append = (chunk) => {
      output += chunk.toString();
      if (output.includes("VOID " + mode + " —")) { clearTimeout(timer); resolve(); }
    };
    server.stdout.on("data", append);
    server.stderr.on("data", append);
    server.once("error", (error) => { clearTimeout(timer); reject(error); });
    server.once("exit", () => { clearTimeout(timer); reject(new Error(output)); });
  });
  return { server, base };
}

async function stopServer(server) {
  if (server?.exitCode === null && !server.signalCode) {
    const closed = once(server, "exit");
    server.kill();
    await closed;
  }
}

before(async () => {
  directory = mkdtempSync(join(tmpdir(), "void-browser-"));
  if (captures) mkdirSync(captures, { recursive: true });
  ({ server, base } = await startServer(join(directory, "history.sqlite")));
  ({ server: generatedServer, base: generatedBase } = await startServer(join(directory, "generated.sqlite"), "MOCK", 5));
  const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  const executablePath = process.env.VOID_BROWSER_EXECUTABLE || (process.platform === "win32" && existsSync(edge) ? edge : undefined);
  // Grayscale text antialiasing: on Windows ClearType paints colored subpixel fringes on text edges, which the
  // "only grays" audits (maxChroma) would read as off-palette pixels. The palette rule itself stays exact.
  browser = await chromium.launch({ executablePath, ...(executablePath ? {} : { channel: "chromium" }), args: ["--disable-lcd-text"] });
});

after(async () => {
  await browser?.close();
  await Promise.all([stopServer(server), stopServer(generatedServer), stopServer(liveServer)]);
  if (directory) rmSync(directory, { recursive: true, force: true });
});

async function open(t, viewport, setup, url = base, mode = "MOCK", { reducedMotion = "reduce" } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion });
  t.after(() => context.close());
  const page = await context.newPage();
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (mode === "LIVE" && message.location().url.endsWith("/messages") && message.text().includes("503")) return;
    // Without Spotify's variables /api/spotify does not exist (0.4.11, by design): the switch in Avançado asks, gets a
    // 404 and stays hidden.
    if (new URL(message.location().url || "about:blank", base).pathname === "/api/spotify" && message.text().includes("404")) return;
    failures.push(message.text());
  });
  t.after(() => assert.deepEqual(failures, [], "browser errors"));
  await setup?.(page);
  await page.goto(url);
  await page.locator('[aria-label="Estado do sistema"]').filter({ hasText: mode }).waitFor();
  return page;
}


/** The HUD kit gallery (/dev/hud) of the mock server, with the same rules: reduced motion and no browser errors. */
async function openGallery(t, viewport, colorScheme = "dark") {
  const context = await browser.newContext({ viewport, reducedMotion: "reduce", colorScheme });
  t.after(() => context.close());
  const page = await context.newPage();
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") failures.push(message.text()); });
  t.after(() => assert.deepEqual(failures, [], "browser errors"));
  await page.goto(base + "/dev/hud");
  await page.locator("#gallery-main").waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function command(page, text) {
  if (await page.locator(".focus-shell").count() && !(await page.locator(".command-overlay").count())) {
    await page.keyboard.press("Control+k");
  }
  const field = page.getByRole("textbox", { name: "Mensagem para o VOID" });
  await field.fill(text);
  await page.getByRole("button", { name: "Enviar mensagem" }).and(page.locator(":enabled")).waitFor();
  await field.press("Enter");
}

test("Focus opens a generated React component, runs local interactions and reuses its version", async (t) => {
  const page = await open(t, { width: 1280, height: 800 }, undefined, generatedBase);
  const waitForPreview = () => page.waitForResponse((response) => /\/components\/[a-f0-9]{64}\/1$/.test(response.url()));
  const initialPreview = waitForPreview();
  await command(page, "Crie uma interface com um contador de expedições e um checklist de equipamentos");
  const response = await initialPreview;
  assert.equal(response.status(), 200);
  assert.match(response.headers()["content-security-policy"], /sandbox allow-scripts; default-src 'none'/);
  const dialog = page.getByRole("dialog", { name: "Expedições da equipe" });
  await dialog.waitFor();
  assert.equal(await page.locator(".focus-shell").count(), 1);
  assert.equal(await page.locator(".command-overlay").count(), 0);
  const iframe = dialog.locator("iframe");
  assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts");
  const frame = iframe.contentFrame();
  await frame.getByRole("heading", { name: "Diário de campo" }).waitFor();
  await frame.getByRole("button", { name: "Expedições: aumentar" }).click();
  await frame.getByText("1", { exact: true }).waitFor();
  const check = frame.getByRole("checkbox", { name: "Equipamento conferido" });
  await check.click();
  await frame.locator("input[type=checkbox]:checked").waitFor();
  assert.equal(await frame.locator("body").evaluate(() => self.origin), "null");
  if (captures) await page.screenshot({ path: join(captures, "void-generated-focus.png") });
  await check.press("Escape");
  await dialog.waitFor({ state: "detached" });
  const reusedPreview = waitForPreview();
  await command(page, "Reabra a janela do contador de expedições");
  assert.equal((await reusedPreview).url(), response.url());
  await frame.getByRole("heading", { name: "Diário de campo" }).waitFor();
});

test("Focus · cria uma janela com contador e reabre o componente salvo", async (t) => {
  const page = await open(t, { width: 1200, height: 800 }, undefined, generatedBase);
  await command(page, "Crie uma janela com contador");
  const dialog = page.getByRole("dialog", { name: "Contador", exact: true });
  const iframe = dialog.locator("iframe");
  const frame = iframe.contentFrame();
  await frame.getByRole("button", { name: "Contador: aumentar" }).click();
  await frame.getByText("1", { exact: true }).waitFor();
  const version = await iframe.getAttribute("src");
  assert.match(version ?? "", /\/components\/[a-f0-9]{64}\/1$/);
  if (captures) await page.screenshot({ path: join(captures, "void-contador-focus.png") });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await command(page, "Reabra a janela do contador");
  await frame.getByRole("button", { name: "Contador: aumentar" }).waitFor();
  assert.equal(await iframe.getAttribute("src"), version);
});

async function enterWorkspace(page) {
  // After a reload the console only appears once the session check answers: typing needs it on screen.
  await page.locator('[aria-label="Estado do sistema"]').waitFor();
  await command(page, "modo workspace");
  await page.locator(".shell.wide").waitFor();
}

async function openWorkspace(t, viewport, setup) {
  const page = await open(t, viewport, setup);
  await enterWorkspace(page);
  return page;
}

function noOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth &&
    [...document.querySelectorAll(".deck, .focus-pane, .workspace")].every((node) => node.scrollWidth <= node.clientWidth + 1));
}

test("usage panel separates remote quotas and local voice caps, including on mobile", { timeout: 30_000 }, async (t) => {
  let reads = 0;
  const page = await open(t, { width: 320, height: 740 }, (page) =>
    page.route("**/api/provider-usage", async (route) => {
      assert.equal(route.request().method(), "GET");
      reads++;
      await route.continue();
    }));
  await command(page, "abra uso");
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  await panel.getByRole("article", { name: "OpenRouter" }).getByText("Desconhecido", { exact: true }).first().waitFor();
  const voice = panel.getByRole("article", { name: "ElevenLabs" });
  await voice.getByText("Chave ausente").waitFor();
  await voice.getByText(/Modelos/).click();
  await voice.getByText("eleven_flash_v2_5", { exact: true }).waitFor();
  const caps = panel.getByRole("article", { name: "Limites internos de voz" });
  await caps.getByText("6.000", { exact: true }).first().waitFor();
  await caps.getByText(/2\.000 caracteres por resposta/).waitFor();
  assert.equal(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
  assert.equal(await noOverflow(page), true);
  await panel.getByRole("button", { name: "Atualizar" }).click();
  await panel.getByRole("button", { name: "Atualizar" }).and(page.locator(":enabled")).waitFor();
  assert.equal(reads, 2);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
});

test("usage panel renders local telemetry before quota refresh and keeps it on an invalid response", { timeout: 30_000 }, async (t) => {
  const remote = Promise.withResolvers();
  const page = await open(t, { width: 1200, height: 800 }, (page) =>
    page.route("**/api/provider-usage", async (route) => {
      if (route.request().method() === "POST") {
        await remote.promise;
        await route.fulfill({ json: { error: "private provider payload" } });
        return;
      }
      const response = await route.fetch();
      const dashboard = await response.json();
      const openRouter = dashboard.providers[0];
      openRouter.account.issue = "not_checked";
      openRouter.models[0].limitEvent = { kind: "rate", at: Date.now(), retryAt: null, httpStatus: 429, apiCode: 429 };
      await route.fulfill({ response, json: dashboard });
    }));
  t.after(() => remote.resolve());
  await command(page, "abra uso");
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  const local = panel.getByRole("article", { name: "Limites internos de voz" });
  await local.waitFor();
  await panel.getByText(/Último registro.*Origem desconhecida/).waitFor();
  remote.resolve();
  await panel.getByRole("alert").getByText("Consulta de cotas · Resposta inválida da API local.").waitFor();
  assert.equal(await local.isVisible(), true);
  assert.equal(await panel.getByText(/private provider payload/).count(), 0);
});

test("usage panel · paid quotas: both bars, economy mode, and the caps and the switch are saved, also on mobile", { timeout: 30_000 }, async (t) => {
  const at = Date.now(), saved = [];
  let paid = { settings: { enabled: true, sessionUsd: 0.6, weekUsd: 2.25, strong: false }, maxCapUsd: 50, strongModel: "vendor/forte", freeModel: "vendor/gratis:free",
    models: { conversation: "vendor/conversa", orchestrator: "vendor/acoes" }, economy: null, balance: { usd: 8.84, low: false },
    session: { startedAt: at - 3_600_000, endsAt: at + 4 * 3_600_000, spentUsd: 0.51, budgetUsd: 0.6 },
    week: { startedAt: at - 86_400_000, endsAt: at + 6 * 86_400_000, spentUsd: 0.9, budgetUsd: 2.25 },
    perRole: { conversation: { calls: 40, costUsd: 0.8 }, orchestrator: { calls: 90, costUsd: 0.1 } },
    perModel: { "vendor/conversa": { calls: 40, costUsd: 0.8 }, "vendor/acoes": { calls: 90, costUsd: 0.1 } },
    month: null, perTurnUsd: 0.01 };
  const page = await open(t, { width: 320, height: 740 }, async (page) => {
    await page.route("**/api/provider-usage", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), paid } });
    });
    await page.route("**/api/paid-settings", async (route) => {
      const settings = route.request().postDataJSON();
      saved.push(settings);
      paid = { ...paid, settings, economy: settings.enabled ? null : { reason: "off", until: null } };
      await route.fulfill({ json: paid });
    });
  });
  await command(page, "abra uso");
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  const card = panel.getByRole("article", { name: "Modelos pagos" });
  await card.getByText("85% usada", { exact: true }).waitFor();
  await card.getByText("40% usada", { exact: true }).waitFor();
  assert.equal(await card.getByRole("progressbar", { name: "Janela de 5 h" }).getAttribute("value"), "85");
  await card.getByText(/Em uso agora: vendor\/conversa na conversa livre e vendor\/acoes nas ações/).waitFor();
  await card.getByText("Conversa livre", { exact: true }).waitFor();
  assert.equal(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
  assert.equal(await noOverflow(page), true);

  const save = card.getByRole("button", { name: "Salvar tetos" });
  assert.equal(await save.isDisabled(), true, "nothing changed yet");
  await card.getByLabel("Teto da janela de 5 h (US$)").fill("0.8");
  await save.click();
  await card.getByText("Tetos salvos.").waitFor();
  await card.getByRole("switch", { name: "Usar modelos pagos" }).click();
  await card.getByText(/Modelos pagos desligados\. Em uso agora: vendor\/gratis:free/).waitFor();
  // The stronger conversation model is a switch in Avançado, off by default; it keeps the caps saved in Uso.
  await panel.getByRole("tab", { name: "Avançado", exact: true }).click();
  const strong = panel.getByRole("switch", { name: "Conversa com o Sonnet 5.5" });
  await strong.waitFor();
  assert.equal(await strong.getAttribute("aria-checked"), "false");
  await strong.click();
  await panel.locator('[role="switch"][aria-checked="true"]', { hasText: "Conversa com o Sonnet 5.5" }).or(
    panel.getByRole("switch", { name: "Conversa com o Sonnet 5.5", checked: true })).first().waitFor();
  assert.equal(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
  assert.deepEqual(saved, [{ enabled: true, sessionUsd: 0.8, weekUsd: 2.25, strong: false }, { enabled: false, sessionUsd: 0.8, weekUsd: 2.25, strong: false },
    { enabled: false, sessionUsd: 0.8, weekUsd: 2.25, strong: true }]);
});

test("desktop · stop an active turn before a plan exists", { timeout: 30_000 }, async (t) => {
  const page = await openWorkspace(t, { width: 1440, height: 900 });
  const field = page.getByRole("textbox", { name: "Mensagem para o VOID" });
  await field.fill("Explique concorrência e paralelismo.");
  await field.press("Enter");
  await page.getByRole("button", { name: "Parar", exact: true }).click();
  await page.getByText("A solicitação foi cancelada.", { exact: true }).waitFor();
  assert.equal(await page.locator(".assistant-message").count(), 0);
  await page.reload();
  await enterWorkspace(page);
  await page.getByText("A solicitação foi cancelada.", { exact: true }).waitFor();
});

test("desktop · direct answer, staged progress, approval after reload, and original results", { timeout: 60_000 }, async (t) => {
  const page = await openWorkspace(t, { width: 1440, height: 900 });
  const conversation = page.getByRole("region", { name: "Conversa" });
  const field = page.getByRole("textbox", { name: "Mensagem para o VOID" });
  await field.fill("Explique concorrência e paralelismo em programação.");
  await field.press("Shift+Enter");
  assert.ok((await field.inputValue()).endsWith("\n"));
  await field.press("Enter");
  await conversation.getByText(/Paralelismo é executá-las/).waitFor();
  await page.locator('.ws-state[data-run="completed"]').waitFor();
  assert.equal(await page.getByRole("region", { name: "Workspace" }).count(), 1);

  await page.getByRole("button", { name: "Configurações", exact: true }).click();
  await page.getByRole("tab", { name: "Respostas" }).click();
  await page.getByLabel("Profundidade das respostas").selectOption("medium");
  await page.getByRole("dialog", { name: "Painel de controle" }).getByRole("button", { name: "Fechar (Esc)" }).click();
  await field.fill("Analise a função TypeScript e compare alternativas.");
  await field.press("Enter");
  await page.locator('.ws-state[data-run="processing"]').waitFor();
  await conversation.getByText(/Vou encaminhar a análise para Dev Agent, Research Agent/).waitFor();
  await conversation.getByText("Já recebi um resultado da análise.").waitFor();
  assert.equal(await conversation.getByText(/dev-agent iniciou a etapa/).count(), 0);
  assert.equal(await conversation.locator(".assistant-message").count(), 2);
  await page.getByText("Limite de chamadas", { exact: true }).waitFor();
  const workspace = page.getByRole("region", { name: "Workspace" });
  await workspace.getByText(/medium · 2\/2 chamadas/).waitFor();
  await workspace.getByText(/dev-agent iniciou a etapa/).waitFor();
  await workspace.getByText("Inspecionar resultado", { exact: true }).click();
  await workspace.getByText(/Análise simulada/).waitFor();
  if (captures) await page.screenshot({ path: join(captures, "void-approval.png") });

  await page.reload();
  await enterWorkspace(page);
  await conversation.getByText(/Vou encaminhar a análise para Dev Agent, Research Agent/).waitFor();
  await workspace.getByRole("button", { name: "Autorizar e retomar" }).click();
  await conversation.getByText(/Comparação simulada/).waitFor();
  await page.locator('.ws-state[data-run="completed"]').waitFor();
  assert.equal(await workspace.getByText("Inspecionar resultado", { exact: true }).count(), 2);
  assert.equal(await conversation.getByText("Analise a função TypeScript e compare alternativas.", { exact: true }).count(), 1);
  assert.ok(await noOverflow(page));
  if (captures) await page.screenshot({ path: join(captures, "void-workspace.png") });
});

test("tablet and mobile · switch views, navigate sessions, and preserve a partial failure", { timeout: 60_000 }, async (t) => {
  const page = await open(t, { width: 820, height: 1000 });
  await enterWorkspace(page);
  await page.getByText("Nenhuma execução nesta sessão.").waitFor();
  assert.ok(await noOverflow(page));
  await page.setViewportSize({ width: 390, height: 844 });
  const field = page.getByRole("textbox", { name: "Mensagem para o VOID" });
  await command(page, "Analise esta função com falha simulada.");
  await page.getByRole("button", { name: "Operações", exact: true }).click();
  await page.getByRole("button", { name: "Autorizar e retomar" }).click();
  const sheet = page.getByRole("dialog", { name: "Operações" });
  await sheet.getByText("Com falhas", { exact: true }).first().waitFor();
  assert.equal(await sheet.getByText("Inspecionar resultado", { exact: true }).count(), 1);
  assert.ok(await noOverflow(page));
  // On a phone Operações is a full-screen sheet over the conversation; closing it brings the conversation back.
  await page.getByRole("dialog", { name: "Operações" }).getByRole("button", { name: "Fechar (Esc)" }).click();
  await field.waitFor();
  await page.getByRole("button", { name: "Abrir sessões" }).click();
  await page.getByRole("dialog", { name: "Sessões" }).locator(".new-session").click();
  await page.getByRole("heading", { name: "O que vamos explorar?" }).waitFor();
  await page.getByRole("button", { name: "Abrir sessões" }).click();
  await page.getByRole("button", { name: "Analise esta função com falha simulada." }).click();
  await page.locator('.ws-state[data-run="failed"]').waitFor();
  assert.ok(await noOverflow(page));
});

voiceTests(test, openWorkspace, assert, enterWorkspace);
voiceInputTests(test, openWorkspace, assert, command);
particleTests(test, open, assert, captures);
foundationTests(test, open, assert, captures);
hudTests(test, openGallery, assert, captures);
controlPanelTests(test, open, assert, captures, command);
workspaceTests(test, openWorkspace, assert, captures, command);
displayTests(test, { open, assert, captures, command, enterWorkspace });
finishTests(test, { open, assert, captures, command, enterWorkspace });
voiceListeningTests(test, openWorkspace, assert);
desktopTests(test, openWorkspace, assert);
secretaryTests(test, { open, assert, captures, database: () => join(directory, "history.sqlite") });

test("Focus · core only, the Control Panel as a side sheet, windows that move without dragging, and Workspace by command", { timeout: 50_000 }, async (t) => {
  const page = await open(t, { width: 1440, height: 900 });
  // 0.2: the particle core fills Focus (the ring of 0.1 is gone from Focus; Workspace keeps it).
  const focus = page.locator('.void-core[data-docked="false"]');
  const field = page.getByRole("textbox", { name: "Mensagem para o VOID" });
  const dialog = page.getByRole("dialog");
  const settings = page.getByRole("dialog", { name: "Painel de controle" });
  await focus.waitFor();
  assert.equal(await page.locator(".topbar, .sidebar, .messages, .composer, .menu").count(), 0);
  const ring = await focus.boundingBox();
  assert.deepEqual(ring, { x: 0, y: 0, width: 1440, height: 900 }, "the core's canvas fills the screen; its circle is drawn centered");
  assert.equal(await page.locator(".focus-shell .turn, .focus-shell .notice").count(), 0, "no history or notices in Focus");
  if (captures) await page.screenshot({ path: join(captures, "void-focus.png") });

  await page.getByRole("button", { name: "Abrir comando de texto e voz" }).click();
  await field.waitFor();
  assert.ok(await page.getByRole("button", { name: "Clique para falar" }).isVisible());
  await command(page, "abra configurações");
  await settings.getByRole("switch", { name: "Mãos livres" }).waitFor();
  assert.equal(await field.count(), 0);
  assert.equal(await settings.evaluate((node) => document.activeElement === node), true);
  // Over the Focus the Control Panel is a side sheet, full height against the right edge; the core stays beside it.
  assert.deepEqual(await settings.boundingBox(), { x: 840, y: 0, width: 600, height: 900 });
  await settings.getByRole("heading", { name: "Painel de controle" }).waitFor();
  if (captures) await page.screenshot({ path: join(captures, "void-settings-window.png") });
  await settings.getByRole("button", { name: "Encostar à esquerda" }).click();
  assert.deepEqual(await settings.boundingBox(), { x: 0, y: 0, width: 600, height: 900 });
  await settings.getByRole("button", { name: "Ampliar", exact: true }).click();
  assert.deepEqual(await settings.boundingBox(), { x: 24, y: 24, width: 1392, height: 852 });
  await settings.getByRole("button", { name: "Restaurar tamanho" }).click();
  assert.deepEqual(await settings.boundingBox(), { x: 0, y: 0, width: 600, height: 900 });
  await settings.getByRole("button", { name: "Encostar à direita" }).click();
  assert.deepEqual(await settings.boundingBox(), { x: 840, y: 0, width: 600, height: 900 });
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "hidden" });

  // Any other window moves without dragging (arrow keys on the move handle) and also by dragging the handle.
  await command(page, "abra sessões");
  const sessions = page.getByRole("dialog", { name: "Sessões" });
  await sessions.locator(".new-session").waitFor();
  const original = await sessions.boundingBox();
  const handle = sessions.getByRole("button", { name: "Mover janela (setas)" });
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowDown");
  const nudged = await sessions.boundingBox();
  assert.equal(nudged.x, original.x - 16);
  assert.equal(nudged.y, original.y + 64);
  const grip = await handle.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 90, grip.y + grip.height / 2 + 45, { steps: 5 });
  await page.mouse.up();
  const dragged = await sessions.boundingBox();
  assert.equal(dragged.x, nudged.x - 90);
  assert.equal(dragged.y, nudged.y + 45);
  await sessions.getByRole("button", { name: "Encostar à direita" }).click();
  assert.deepEqual(await sessions.boundingBox(), original);

  await command(page, "mostre operações");
  await dialog.getByText("Nenhuma execução nesta sessão.").waitFor();
  assert.equal(await dialog.count(), 1);
  await dialog.getByRole("button", { name: "Fechar (Esc)" }).click();

  await enterWorkspace(page);
  assert.ok(await page.locator(".topbar").isVisible());
  assert.equal(await page.locator(".assistant-message, .user-message").count(), 0);
  await command(page, "voltar ao focus");
  await focus.waitFor();
  assert.equal(await page.locator(".topbar, .sidebar, .messages, .composer").count(), 0);
});

test("Focus · narrow viewport clamps the window and renders the validated display", { timeout: 30_000 }, async (t) => {
  const page = await open(t, { width: 390, height: 844 });
  if (captures) await page.screenshot({ path: join(captures, "void-mobile.png") });
  await command(page, "Exibir " + JSON.stringify({ title: "Saldo", blocks: [
    { kind: "card", title: "Total", value: 8 },
    { kind: "table", title: "Movimentos", columns: ["Mês", "Valor"], rows: [["Março", 8]] },
    { kind: "bar_chart", title: "Variação", points: [{ label: "Março", value: -2 }] },
  ] }));
  const display = page.getByRole("dialog", { name: "Visualização" });
  await display.getByRole("table", { name: "Movimentos" }).waitFor();
  await display.locator("figcaption", { hasText: "Variação" }).waitFor();
  await display.getByText("Total").waitFor();
  await page.setViewportSize({ width: 320, height: 580 });
  await page.waitForFunction(() => {
    const rect = document.querySelector(".hud-window").getBoundingClientRect();
    return rect.right <= innerWidth && rect.bottom <= innerHeight;
  });
  assert.ok(await noOverflow(page));
  if (captures) await page.screenshot({ path: join(captures, "void-mobile-window.png") });
  await page.reload();
  await page.locator('.void-core[data-docked="false"]').waitFor();
  assert.equal(await display.count(), 0);
});

test("Focus · the workspace opens by the control on the screen and by a plain sentence the simulator has no script for", { timeout: 40_000 }, async (t) => {
  const page = await open(t, { width: 1280, height: 800 });
  await page.locator('.void-core[data-docked="false"]').waitFor();
  // The control is on the Focus screen itself: no overlay, no model.
  await page.getByRole("button", { name: "Abrir workspace" }).click();
  await page.locator(".shell.wide").waitFor();
  assert.ok(await page.locator(".topbar").isVisible());
  await page.getByRole("radio", { name: "Foco" }).click();
  await page.locator('.void-core[data-docked="false"]').waitFor();
  // The MOCK provider only knows "modo workspace". This sentence works because the host runs it, not the model.
  await command(page, "abre o workspace");
  await page.locator(".shell.wide").waitFor();
  assert.equal(await page.locator(".assistant-message, .user-message").count(), 0, "interface turns stay out of the chat");
  await command(page, "abre o painel de uso");
  await page.getByRole("dialog", { name: "Painel de controle" }).waitFor();
  await command(page, "fecha o painel");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await command(page, "volta pro focus");
  await page.locator('.void-core[data-docked="false"]').waitFor();
});

test("Workspace · source links in an answer are clickable and open in a new tab", { timeout: 40_000 }, async (t) => {
  const page = await open(t, { width: 1280, height: 800 });
  await enterWorkspace(page);
  await command(page, "onde está a documentação?");
  const link = page.locator(".assistant-message a[href='https://github.com/joelsondeveloper/void-ai#readme']");
  await link.waitFor();
  assert.equal(await link.getAttribute("target"), "_blank");
  assert.match(await link.getAttribute("rel") ?? "", /noopener/);
  assert.match(await page.locator(".assistant-message").first().innerText(), /\[1\] Documentação do VOID — https:\/\/github\.com/);
});

test("Workspace · what a turn saved to the memory stays visible under the answer", { timeout: 40_000 }, async (t) => {
  const page = await open(t, { width: 1280, height: 800 });
  await enterWorkspace(page);
  await command(page, "eu moro em Recife");
  await page.locator(".assistant-message").first().waitFor();
  await page.locator(".notice.memory").getByText("Memória: salvei “O usuário mora em Recife.”.").waitFor();
  await command(page, "bom dia");
  await page.locator(".assistant-message").nth(1).waitFor();
  assert.equal(await page.locator(".notice.memory").count(), 1, "the notice belongs to its turn and stays after the next one");
  // The memory panel lists what was saved and deletes it.
  await command(page, "abre a memória");
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  await panel.getByText("O usuário mora em Recife.").waitFor();
  await panel.getByText("captado da conversa").waitFor();
  await panel.getByRole("button", { name: /^Apagar: O usuário mora em Recife/ }).click();
  await panel.getByText("A memória está vazia.").waitFor();
});

test("LIVE without a provider rejects semantic chat dispatch", { timeout: 45_000 }, async (t) => {
  const live = await startServer(join(directory, "live.sqlite"), "LIVE");
  liveServer = live.server;
  const page = await open(t, { width: 1200, height: 800 }, undefined, live.base, "LIVE");
  const unavailable = page.waitForResponse(response => response.request().method() === "POST" &&
    response.url().endsWith("/messages"));
  await command(page, "Abra as configurações.");
  assert.equal((await unavailable).status(), 503);
  assert.equal(await page.getByRole("dialog", { name: "Painel de controle" }).count(), 0);
});

// ---------- the research vault ----------

/** A database with one stored research and one session whose reply rests on it, written before the server starts. */
async function seedResearch(filename) {
  const { SqlResearchVault } = await import("../../src/research/ResearchVault.ts");
  const { SqlConversationStore } = await import("../../src/conversation/ConversationStore.ts");
  const { sourcesLine } = await import("../../src/research/desk.ts");
  const vault = new SqlResearchVault(filename);
  const conversations = new SqlConversationStore(filename);
  try {
    const note = await vault.save({ sessionId: "pesquisa-seed", query: "quanto custa o plano Pro do Nuvemix?", freshness: "volatile",
      summary: "O plano Pro do Nuvemix custa R$ 39,90 por mês, com 2 TB.",
      details: "O plano Pro custa R$ 39,90 por mês [1] e tem 2 TB [2].\n\nFontes:\n[1] Preços oficiais — https://oficial.example.com/precos (acesso em 2026-11-16)",
      sources: [{ n: 1, title: "Preços oficiais", url: "https://oficial.example.com/precos", accessed: "2026-11-16", read: true },
        { n: 2, title: "Blog do Nuvemix", url: "https://blog.example.org/pro", accessed: "2026-11-16", read: false }],
      events: { provider: "tavily", searchAvailable: true, queries: ["preço plano pro nuvemix"], opened: [{ url: "https://oficial.example.com/precos", status: 200 }], refused: [] },
      pages: [{ url: "https://oficial.example.com/precos", title: "Preços oficiais", text: "O plano Pro custa R$ 39,90 por mês e tem 2 TB.", fetchedAt: new Date().toISOString() }] });
    await vault.save({ sessionId: "outra", query: "qual a versão mais recente do Node.js", summary: "A Current é a v27.", details: "A Current é a v27 [1].",
      sources: [], events: { provider: "tavily", searchAvailable: true, queries: ["node latest"], opened: [], refused: [] }, pages: [] });
    await conversations.createSession("pesquisa-seed");
    const turnId = "00000000-0000-4000-8000-00000000a001";
    const request = "pesquisa o preço do plano Pro do Nuvemix";
    await conversations.beginTurn("pesquisa-seed", turnId, request);
    await conversations.recordDirect("pesquisa-seed", request, "O Pro custa R$ 39,90 por mês, com 2 TB.\n\n" + sourcesLine(2, note.createdAt), turnId);
    await vault.linkTurn(turnId, "pesquisa-seed", note.id);
    return note;
  } finally { await vault.close(); await conversations.close(); }
}

test("Workspace · the Pesquisas panel lists, opens, pins and deletes stored researches", { timeout: 60_000 }, async (t) => {
  const filename = join(directory, "research-panel.sqlite");
  await seedResearch(filename);
  const research = await startServer(filename);
  const page = await open(t, { width: 1280, height: 800 }, undefined, research.base);
  // After the page closes: stopping the server first would reset its open event stream and count as a browser error.
  t.after(() => stopServer(research.server));
  await enterWorkspace(page);
  // By the interface shortcut, no model involved.
  await command(page, "abre as pesquisas");
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  await panel.getByText("2 de 200 pesquisas").waitFor();
  await panel.locator(".research-open", { hasText: "quanto custa o plano Pro do Nuvemix?" }).click();
  await panel.getByText("O plano Pro do Nuvemix custa R$ 39,90 por mês, com 2 TB.").waitFor();
  const source = panel.getByRole("link", { name: "Preços oficiais" });
  assert.equal(await source.getAttribute("href"), "https://oficial.example.com/precos");
  assert.equal(await source.getAttribute("target"), "_blank");
  assert.match(await source.getAttribute("rel") ?? "", /noopener/);
  await panel.getByText("só o trecho da busca", { exact: false }).waitFor();
  await panel.getByText("Detalhes", { exact: true }).click();
  await panel.getByText("O plano Pro custa R$ 39,90 por mês [1] e tem 2 TB [2].", { exact: false }).waitFor();
  await panel.getByText("O que foi pesquisado").click();
  await panel.getByText("Busca (tavily): “preço plano pro nuvemix”").waitFor();
  await panel.getByText("Páginas guardadas (1)").click();
  await panel.getByText("O plano Pro custa R$ 39,90 por mês e tem 2 TB.", { exact: true }).waitFor();
  await panel.getByRole("button", { name: "Fixar" }).click();
  await panel.getByRole("button", { name: "Desafixar" }).waitFor();
  await panel.getByText(/· fixada$/).first().waitFor();
  await panel.getByRole("button", { name: "Voltar à lista" }).click();
  await panel.getByRole("button", { name: /^Apagar pesquisa: qual a versão mais recente do Node\.js/ }).click();
  await panel.getByText("1 de 200 pesquisas").waitFor();
  // Apagar todas asks in the panel itself (no browser dialog); Cancelar keeps everything, Apagar de vez deletes.
  await panel.getByRole("button", { name: "Apagar todas" }).click();
  await panel.getByRole("status").getByText("Apagar todas as pesquisas guardadas?").waitFor();
  if (captures) await page.screenshot({ path: join(captures, "void-research-confirm.png") });
  await panel.getByRole("button", { name: "Cancelar" }).click();
  await panel.getByText("1 de 200 pesquisas").waitFor();
  await panel.getByRole("button", { name: "Apagar todas" }).click();
  await panel.getByRole("button", { name: "Apagar de vez" }).click();
  await panel.getByText("Nenhuma pesquisa guardada.").waitFor();
  if (captures) await page.screenshot({ path: join(captures, "void-research-panel.png") });
});

test("Workspace · the sources line under a researched reply opens that note, and 'mostra as fontes' answers from the vault", { timeout: 60_000 }, async (t) => {
  const filename = join(directory, "research-chip.sqlite");
  await seedResearch(filename);
  const research = await startServer(filename);
  const page = await open(t, { width: 1280, height: 800 }, undefined, research.base);
  t.after(() => stopServer(research.server));
  await enterWorkspace(page);
  await page.getByRole("button", { name: "pesquisa o preço do plano Pro do Nuvemix" }).click();
  const chip = page.locator(".sources-chip");
  await chip.waitFor();
  assert.match(await chip.innerText(), /^Fontes: 2 · pesquisa de \d{2}\/\d{2}\/\d{4}\. Peça para ver as fontes ou os detalhes\.$/);
  assert.doesNotMatch(await page.locator(".assistant-message").first().locator("p").first().innerText(), /Fontes:/, "the line is not repeated in the text");
  await chip.click();
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  await panel.getByText("O plano Pro do Nuvemix custa R$ 39,90 por mês, com 2 TB.").waitFor();
  await panel.getByRole("button", { name: "Fechar" }).click();
  await panel.waitFor({ state: "detached" });
  // A follow-up answered by the code from the vault, in MOCK as well: no model knows these sources.
  await command(page, "mostra as fontes");
  const reply = page.locator(".assistant-message").nth(1);
  await reply.getByText(/Fontes da pesquisa de .* sobre “quanto custa o plano Pro do Nuvemix\?”:/).waitFor();
  assert.equal(await reply.locator("a[href='https://oficial.example.com/precos']").count(), 1, "the source is a link");
  await reply.locator(".sources-chip").waitFor();
});

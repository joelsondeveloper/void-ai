// Parity: the web is the reference. The same script runs against the same server in the browser and inside an app, and
// the results must be equal. A list of controls is compared whole, so a control added to the web is covered by itself.
// A difference is only accepted when it is written in `declared`, with its reason.
//
//   desktop-app/parity.mjs compares the PC app this way.
//
// Other shells (Android) import `parity` and `runParity` with a Playwright page of theirs.
import assert from "node:assert/strict";
import { listeningPage } from "./voice-listening-scenarios.mjs";

/** Every visible control inside `scope`, as "kind · name", with the options of the lists. */
export const controls = (page, scope = "body") => page.locator(scope).first().evaluate((root) => {
  const text = (node) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
  return [...root.querySelectorAll("button, a[href], input, select, textarea, summary, [role=tab], [role=radio], [role=switch], [role=slider]")]
    .filter((node) => node.checkVisibility())
    .map((node) => (node.getAttribute("role") ?? node.tagName.toLowerCase()) + " · " +
      (node.getAttribute("aria-label") || text(document.getElementById(node.getAttribute("aria-labelledby"))) || text(node.labels?.[0]) || text(node) || node.getAttribute("placeholder") || "") +
      (node.tagName === "SELECT" ? " [" + [...node.options].map(text).join(" | ") + "]" : "") + (node.disabled ? " (desativado)" : ""));
});

const ready = (page) => page.locator('[aria-label="Estado do sistema"]').filter({ hasText: /MOCK|LIVE/ }).waitFor({ state: "attached" });
const reload = async (page) => { await page.reload(); await ready(page); };
const shown = (page, selector) => page.locator(selector).waitFor().then(() => true);
const toFocus = async (page) => {
  if (!await page.locator(".focus-shell").count()) await page.getByRole("radio", { name: "Foco" }).click();
  await page.locator(".focus-shell").waitFor();
};
const toWorkspace = async (page) => {
  if (await page.locator(".focus-shell").count()) await page.getByRole("button", { name: "Abrir workspace" }).click();
  await page.locator(".deck").waitFor();
};
const panelButton = (page, name) => page.getByRole("group", { name: "Painéis" }).getByRole("button", { name });
const tabs = ["Voz", "Secretário", "Aparência", "Respostas", "Uso", "Memória", "Pesquisas", "Segurança", "Avançado"];

async function controlPanel(page, tab) {
  await toWorkspace(page);
  await panelButton(page, "Configurações").click();
  const panel = page.getByRole("dialog", { name: "Painel de controle" });
  await panel.getByRole("tab", { name: tab, exact: true }).click();
  if (tab === "Voz") await panel.locator(".owner-voice button").first().waitFor();
  if (tab === "Uso") await panel.getByRole("article", { name: "OpenRouter" }).waitFor();
  if (tab === "Memória") await panel.getByText("A memória está vazia.").waitFor();
  if (tab === "Avançado") for (const summary of await panel.locator("summary").all()) await summary.click();
  if (tab === "Segurança") await panel.getByText("Este VOID não pede login").waitFor();
  // The diagnostics and lists that load by themselves.
  await page.waitForTimeout(700);
  return panel;
}

/** An enrolled voice, kept as owner-store.ts keeps it, without the minute the enrolment takes. */
export async function enrolled() {
  const secret = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const centroid = Array.from({ length: 192 }, (_, at) => Math.sin(at) / 10);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, secret,
    new TextEncoder().encode(JSON.stringify({ model: "campplus-zh-en-advanced", created: Date.now(), centroid, prints: [centroid] })));
  await new Promise((done, fail) => {
    const request = indexedDB.open("void-voice-owner", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("vault");
    request.onerror = () => fail(request.error);
    request.onsuccess = () => {
      const change = request.result.transaction("vault", "readwrite");
      change.objectStore("vault").put(secret, "key");
      change.objectStore("vault").put({ iv, data }, "print");
      change.oncomplete = () => { request.result.close(); done(); };
    };
  });
}

/** In order: each one leaves the page usable for the next. `check` returns what is compared; it throws when it breaks. */
export const parity = [
  { id: "capacidades", what: "o que a página encontra no navegador", check: (page) => page.evaluate(async () => ({
    fala: typeof (window.SpeechRecognition ?? window.webkitSpeechRecognition), faladoAparelho: typeof window.SpeechRecognition?.available,
    leitura: typeof window.speechSynthesis?.speak, microfone: typeof navigator.mediaDevices?.getUserMedia,
    permissao: (await navigator.permissions.query({ name: "microphone" })).state !== "denied",
    telaCheia: document.fullscreenEnabled, copiar: typeof navigator.clipboard?.writeText, toque: matchMedia("(pointer: coarse)").matches,
    worklet: typeof AudioWorkletNode, worker: typeof Worker, wasm: typeof WebAssembly, wasmIsolado: self.crossOriginIsolated,
    passkey: typeof window.PublicKeyCredential?.parseRequestOptionsFromJSON,
    passkeyNoAparelho: await window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable(), banco: typeof indexedDB, canvas: !!document.createElement("canvas").getContext("2d"), seguro: isSecureContext })) },
  { id: "focus", what: "controles do Focus", check: async (page) => { await toFocus(page); return controls(page); } },
  { id: "barra", what: "escrever no Focus: letra e espaço abrem a barra, Esc fecha", check: async (page) => {
    await page.keyboard.press("o");
    const typed = await page.locator("#focus-bar").inputValue();
    await page.keyboard.press("Escape");
    await page.locator("#focus-bar").waitFor({ state: "detached" });
    await page.keyboard.press("Space");
    await shown(page, "#focus-bar");
    await page.keyboard.press("Escape");
    return typed;
  } },
  { id: "comando", what: "Ctrl+K abre o comando de texto e voz", check: async (page) => {
    await page.keyboard.press("Control+k");
    await shown(page, ".command-overlay");
    const list = await controls(page, ".command-overlay");
    await page.getByRole("button", { name: "Fechar comando" }).click();
    await page.locator(".command-overlay").waitFor({ state: "detached" });
    return list;
  } },
  { id: "tela-limpa", what: "só a animação, sem títulos: Ctrl+., revelar, continuar ligada ao recarregar, sair", check: async (page) => {
    await page.keyboard.press("Control+.");
    await shown(page, '[data-clean="true"]');
    const bare = await controls(page);
    await page.keyboard.press("Escape");
    await shown(page, ".clean-controls");
    const revealed = await controls(page, ".clean-controls");
    await reload(page);
    await shown(page, '[data-clean="true"]');
    assert.equal(await page.locator(".clean-controls").count(), 0);
    await page.keyboard.press("Control+.");
    await page.locator("[data-clean]").waitFor({ state: "detached" });
    return { bare, revealed };
  } },
  { id: "tela-cheia", what: "o botão Tela cheia liga e desliga", check: async (page) => {
    await page.keyboard.press("Control+.");
    await shown(page, '[data-clean="true"]');
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Tela cheia" }).click();
    await page.waitForFunction(() => document.fullscreenElement === document.documentElement);
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => !document.fullscreenElement);
    await page.keyboard.press("Control+.");
    return "liga e desliga";
  } },
  { id: "workspace", what: "Workspace: controles, conversa, sessões", check: async (page) => {
    await toWorkspace(page);
    const list = await controls(page);
    await page.getByRole("textbox", { name: "Mensagem para o VOID" }).fill("Explique em uma frase o que é concorrência.");
    await page.getByRole("button", { name: "Enviar mensagem" }).and(page.locator(":enabled")).click();
    await page.getByRole("button", { name: "Reproduzir resposta" }).first().waitFor({ state: "attached" });
    const answered = await controls(page);
    await reload(page);
    await toWorkspace(page);
    await page.locator(".messages").getByText("Explique em uma frase o que é concorrência.").waitFor();
    await page.getByRole("button", { name: "Nova sessão" }).click();
    await page.locator(".messages").getByText("Explique em uma frase").waitFor({ state: "detached" });
    return { list, answered, sessions: await controls(page, ".sidebar") };
  } },
  ...["Operações", "Uso", "Memória", "Pesquisas"].map((name) => ({ id: "painel-" + name, what: "painel " + name + " aberto pela barra", check: async (page) => {
    await toWorkspace(page);
    await page.getByRole("group", { name: "Painéis" }).getByText(name, { exact: true }).evaluate((node) => node.click());
    const dialog = page.getByRole("dialog").first();
    await dialog.waitFor();
    await page.waitForTimeout(700);
    const list = await controls(page, "[role=dialog]");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    return list;
  } })),
  ...tabs.map((name) => ({ id: "configuracoes-" + name, what: "Painel de controle, " + name + ": todos os controles", check: async (page) => {
    const panel = await controlPanel(page, name);
    const list = await controls(page, "[role=dialog]");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    return list;
  } })),
  { id: "voz-do-dono", what: "Voz do dono em Configurações, Voz: a seção e o pedido de consentimento", check: async (page) => {
    const panel = await controlPanel(page, "Voz");
    const section = panel.locator(".owner-voice").first();
    await section.getByRole("button", { name: "Cadastrar minha voz" }).waitFor();
    const list = await controls(page, "[role=dialog]");
    await section.getByRole("button", { name: "Cadastrar minha voz" }).click();
    await section.getByRole("button", { name: "Concordo e quero cadastrar" }).waitFor();
    const consent = [await controls(page, ".owner-voice"), (await section.innerText()).replace(/\s+/g, " ")];
    // Nothing is agreed to: no microphone and no model.
    await section.getByRole("button", { name: "Agora não" }).click();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    return { list, consent };
  } },
  { id: "voz-interruptores", what: "\"Ouvir você enquanto o VOID fala\" e \"Ignorar outras vozes\": aparecem, trocam e ficam guardados", check: async (page) => {
    const names = ["Ouvir você enquanto o VOID fala", "Ignorar outras vozes"];
    const switches = async () => {
      const panel = await controlPanel(page, "Voz");
      await panel.locator("summary", { hasText: "Ajustes da escuta" }).click();
      return { panel, all: names.map((name) => panel.getByRole("switch", { name })) };
    };
    const states = ({ all }) => Promise.all(all.map((one) => one.getAttribute("aria-checked")));
    await page.evaluate(enrolled); // The second one needs a voice kept here; this one is only numbers.
    await reload(page);
    let shown = await switches();
    const before = await states(shown);
    for (const one of shown.all) await one.click();
    await reload(page);
    shown = await switches();
    const after = await states(shown);
    assert.deepEqual([before, after], [["true", "false"], ["false", "true"]]);
    await shown.panel.getByRole("button", { name: "Apagar minha voz" }).click();
    await shown.panel.getByRole("button", { name: "Apagar de vez" }).click();
    await shown.panel.getByText("Sua voz foi apagada deste aparelho.").waitFor();
    await page.evaluate(() => localStorage.removeItem("void:voz-flags"));
    await reload(page);
    return [before, after];
  } },
  { id: "diagnostico", what: "diagnóstico da voz: pelo endereço (no app, pelo menu da bandeja) e pelo botão em Avançado, sem recarregar", check: async (page) => {
    const home = page.url();
    await page.goto(new URL("/?debug=voz", home).href);
    await shown(page, ".voice-debug");
    const list = await controls(page, ".voice-debug");
    await page.goto(home);
    await ready(page);
    await page.evaluate(() => { window.parityStays = true; });
    const panel = await controlPanel(page, "Avançado");
    await panel.getByRole("button", { name: "Abrir o diagnóstico da voz" }).click();
    await shown(page, ".voice-debug");
    const opened = [await controls(page, ".voice-debug"), new URL(page.url()).search];
    await panel.getByRole("button", { name: "Fechar o diagnóstico da voz" }).click();
    await page.locator(".voice-debug").waitFor({ state: "detached" });
    assert.deepEqual([await page.evaluate(() => window.parityStays), new URL(page.url()).search], [true, ""], "a mesma página");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    return { list, opened };
  } },
  { id: "preferencias", what: "uma preferência trocada continua depois de recarregar", check: async (page) => {
    const pick = async (name) => { const panel = await controlPanel(page, "Aparência"); await panel.getByRole("radio", { name }).click(); await page.keyboard.press("Escape"); };
    await pick("3D");
    await reload(page);
    const panel = await controlPanel(page, "Aparência");
    const kept = await panel.getByRole("radio", { name: "3D" }).isChecked();
    await panel.getByRole("radio", { name: "2D" }).click();
    await page.keyboard.press("Escape");
    assert.equal(kept, true);
    return kept;
  } },
  { id: "copiar", what: "copiar texto a partir de um clique", check: async (page) => {
    await page.evaluate(() => { const button = Object.assign(document.createElement("button"), { id: "parity-copy", textContent: "copiar" });
      button.style = "position:fixed;top:0;left:0;z-index:99999";
      button.onclick = () => navigator.clipboard.writeText("VOID").then(() => { button.dataset.done = "copiado"; }, (error) => { button.dataset.done = error.name; });
      document.body.append(button); });
    await page.locator("#parity-copy").click();
    await page.locator("#parity-copy[data-done]").waitFor();
    return page.locator("#parity-copy").evaluate((button) => { button.remove(); return button.dataset.done; });
  } },
  { id: "confirmar", what: "a pergunta de confirmação aparece e a resposta vale", check: async (page) => {
    const asked = [];
    page.once("dialog", (dialog) => { asked.push(dialog.type()); void dialog.accept(); });
    return [await page.evaluate(() => confirm("Encerrar?")), asked];
  } },
  // Last: it replaces the page's audio APIs. The real recognizer is never opened, only what the page does with it.
  { id: "voz", what: "dormindo, \"void\" acorda, \"dorme\" sem o modelo, desligar, voltar à vigília", check: async (page) => {
    const states = [];
    const { sent, talk, finishAudio, live } = await listeningPage(undefined, async (_, __, setup) => { await setup(page); await reload(page); return page; }, { asleep: true });
    const state = async (text) => { await page.getByText(text).first().waitFor({ state: "attached" }); states.push(String(text) + " · microfones: " + await live()); };
    await toWorkspace(page);
    await state(/diga “VOID”/);
    await talk("que horas são");
    assert.deepEqual(sent, [], "dormindo, nada é enviado sem o nome");
    const starts = await page.evaluate(() => window.inputMock.starts);
    await talk("void que horas são");
    await finishAudio();
    await page.waitForFunction((before) => window.inputMock.starts > before && window.inputMock.live === 1, starts);
    await page.clock.runFor(1_600);
    await state("Escutando · fale agora");
    await talk("pode dormir");
    await state(/diga “VOID”/);
    await page.getByRole("button", { name: "Desligar microfone" }).first().click();
    await state("Microfone desligado");
    await reload(page);
    await state(/diga “VOID”/);
    return { states, sent };
  } },
];

/** id → { ok, value } for each item. An item that breaks says why and the next ones still run. */
export async function runParity(page, only = parity) {
  const results = {};
  await ready(page);
  for (const { id, check } of only) {
    try { results[id] = { ok: true, value: await check(page) }; }
    catch (error) {
      results[id] = { ok: false, value: String(error.message).split("\n").slice(0, 3).join(" ") };
      // Back to a known screen for the next item.
      await page.evaluate(() => localStorage.setItem("void:clean-screen", "off")).catch(() => {});
      await reload(page).catch(() => {});
    }
  }
  return results;
}

/** The items that differ and are not declared, as readable lines. */
export function differences(web, app, declared = {}) {
  const lines = [];
  for (const { id, what } of parity) {
    if (!web[id]?.ok) { lines.push(`${id}: o roteiro quebrou na própria web: ${web[id]?.value}`); continue; }
    if (!app[id]?.ok) { lines.push(`${id} (${what}): falhou no app: ${app[id]?.value}`); continue; }
    // Without the comma between items: the last one of the web may not be the last one of the app.
    const [a, b] = [web[id].value, app[id].value].map((value) => JSON.stringify(value, null, 1).split("\n").map((line) => line.replace(/,$/, "")));
    const missing = a.filter((line) => !b.includes(line)), extra = b.filter((line) => !a.includes(line));
    const accepted = (line) => (declared[id] ?? []).some(({ line: pattern }) => pattern.test(line));
    for (const line of missing.filter((line) => !accepted(line))) lines.push(`${id} (${what}): só na web: ${line.trim()}`);
    for (const line of extra.filter((line) => !accepted(line))) lines.push(`${id} (${what}): só no app: ${line.trim()}`);
  }
  return lines;
}

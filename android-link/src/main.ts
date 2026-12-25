/**
 * The screens of the Void Link app: pairing by QR, then status, pause and permissions. Everything that touches the
 * device token, Firebase or another app lives in the native plugin (android/app/src/main/java/com/voidai/link): the
 * token never reaches this JavaScript, and the executor runs with the app closed, where this code does not run.
 */
import { CapacitorBarcodeScanner, CapacitorBarcodeScannerTypeHint } from "@capacitor/barcode-scanner";
import { registerPlugin } from "@capacitor/core";
import { ago, deviceName, parsePairingLink } from "./link";

interface HistoryItem { at: number; name: string; ok: boolean; detail: string }
interface Status {
  paired: boolean; server?: string; deviceName?: string; model: string; paused: boolean; pushReady: boolean;
  overlay: boolean; bubble: boolean; captions: boolean; direct: boolean; assistant: boolean; notifications: boolean; history: HistoryItem[];
}
interface VoidLinkPlugin {
  status(): Promise<Status>;
  pair(options: { server: string; code: string; name: string }): Promise<{ ok: boolean; message: string }>;
  setPaused(options: { paused: boolean }): Promise<Status>;
  forget(): Promise<Status>;
  checkNow(): Promise<{ ran: number }>;
  openVoid(options?: { voiceDiagnosis: boolean }): Promise<void>;
  talk(): Promise<void>;
  setBubble(options: { on: boolean }): Promise<Status>;
  setOption(options: { name: "captions" | "direct"; on: boolean }): Promise<Status>;
  chooseAssistant(): Promise<void>;
  openOverlaySettings(): Promise<void>;
  requestNotifications(): Promise<{ granted: boolean }>;
}

const VoidLink = registerPlugin<VoidLinkPlugin>("VoidLink");
const root = document.getElementById("app")!;
const labels: Record<string, string> = { "app.open": "abrir app", "web.open": "abrir página", "web.search": "busca",
  "media.playPause": "tocar/pausar", "media.next": "próxima", "media.previous": "anterior", "volume.set": "volume", "volume.up": "volume +",
  "volume.down": "volume −", "volume.mute": "mudo", "flashlight.on": "lanterna", "flashlight.off": "lanterna", "alarm.set": "alarme",
  "timer.set": "timer", "phone.ring": "tocar o celular", "system.status": "estado", "clipboard.write": "copiar", "notify": "notificação" };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function say(text: string, kind: "note" | "error" = "note") {
  const old = root.querySelector(".message");
  old?.remove();
  root.append(element("p", { className: `message ${kind}`, role: "status", textContent: text }));
}

async function scan() {
  try {
    const { ScanResult } = await CapacitorBarcodeScanner.scanBarcode({ hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
      scanInstructions: "Aponte para o QR do Painel de controle do VOID" });
    const link = parsePairingLink(ScanResult);
    if ("error" in link) return say(link.error, "error");
    const status = await VoidLink.status();
    say("Pareando…");
    const result = await VoidLink.pair({ ...link, name: deviceName(status.model) });
    if (!result.ok) return say(result.message, "error");
    await render();
    say(result.message);
  } catch {
    say("A leitura foi cancelada ou a câmera não abriu. Tente de novo.", "error");
  }
}

function pairing() {
  root.replaceChildren(
    element("h1", { textContent: "VOID" }),
    element("p", { className: "lead", textContent: "Pareie este celular com o seu VOID. Ele recebe só o que você pedir por voz ou texto, e só as ações do catálogo." }),
    element("ol", {},
      element("li", { textContent: "No VOID, abra Painel de controle → Avançado → Parear celular → Mostrar QR." }),
      element("li", { textContent: "Toque em Ler QR e aponte a câmera." })),
    element("button", { className: "primary", textContent: "Ler QR", onclick: () => void scan() }),
  );
}

function row(label: string, value: string) {
  return element("div", { className: "row" }, element("dt", { textContent: label }), element("dd", { textContent: value }));
}

/** A choice that applies at once: the whole line is the switch. */
function toggle(label: string, hint: string, on: boolean, change: () => Promise<unknown>) {
  const button = element("button", { className: "switch", onclick: () => void change().then(render) },
    element("span", { className: "switch-text" }, element("span", { textContent: label }), element("span", { className: "hint", textContent: hint })),
    element("span", { className: "knob", ariaHidden: "true" }));
  button.setAttribute("role", "switch");
  button.setAttribute("aria-checked", String(on));
  return button;
}

/** What is seldom needed stays folded, and stays as it was when the screen is drawn again. */
const unfolded = new Set<string>();
function folded(title: string, ...children: (Node | string)[]) {
  const node = element("details", { open: unfolded.has(title) }, element("summary", { textContent: title }), ...children);
  node.addEventListener("toggle", () => { if (node.open) unfolded.add(title); else unfolded.delete(title); });
  return node;
}

async function render() {
  const status = await VoidLink.status();
  if (!status.paired) return pairing();
  // Only what is missing, each with the button that solves it.
  const missing = [
    ...(status.overlay ? [] : [element("div", { className: "missing" },
      element("p", { textContent: "Permita exibir sobre outros apps: a bolinha precisa disso, e o VOID também, para abrir apps com este fechado." }),
      element("button", { textContent: "Permitir", onclick: () => void VoidLink.openOverlaySettings() }))]),
    ...(status.notifications ? [] : [element("div", { className: "missing" },
      element("p", { textContent: "Permita as notificações: elas mostram o que o VOID não pôde abrir sozinho." }),
      element("button", { textContent: "Permitir", onclick: async () => { await VoidLink.requestNotifications(); await render(); } }))]),
  ];
  const history = status.history.length
    ? element("ul", { className: "history" }, ...status.history.map((item) =>
      element("li", { className: item.ok ? "ok" : "failed" }, `${ago(item.at)} · ${labels[item.name] ?? item.name} · ${item.detail}`)))
    : element("p", { className: "hint", textContent: "Nada ainda. Diga ao VOID, falando pelo celular: \"abre o YouTube\"." });
  root.replaceChildren(
    element("h1", { textContent: "VOID" }),
    element("div", { className: "actions" },
      element("button", { className: "primary", textContent: "Falar", onclick: () => void VoidLink.talk() }),
      element("button", { className: "primary", textContent: "Abrir o VOID", onclick: () => void VoidLink.openVoid() })),
    ...(missing.length ? [element("section", {}, element("h2", { textContent: "Falta permitir" }), ...missing)] : []),
    element("section", {},
      element("h2", { textContent: "Configurações" }),
      toggle("Mostrar bolinha flutuante", "Toque para falar, segure para abrir o VOID, arraste até a lixeira para tirar da tela.", status.bubble, async () => {
        await VoidLink.setBubble({ on: !status.bubble });
        if (!status.bubble && !status.overlay) await VoidLink.openOverlaySettings();
      }),
      toggle("Assistente padrão do celular", status.assistant
        ? "Segure o botão lateral para falar com o VOID. Toque aqui para voltar ao Gemini ou a outro."
        : "Segurar o botão lateral passa a chamar o VOID. Toque aqui e escolha Void Link como assistente digital.",
        status.assistant, () => VoidLink.chooseAssistant()),
      ...(status.assistant ? [element("p", { className: "hint", textContent:
        "O botão não chama o VOID? Em Configurações do Android → Recursos avançados → Botão lateral → Manter pressionado, escolha Assistente digital." })] : []),
      toggle("Legenda ao lado da bolinha", "Uma linha curta enquanto você fala com ele. Avisos aparecem sempre.", status.captions,
        () => VoidLink.setOption({ name: "captions", on: !status.captions })),
      toggle("Abrir direto no VOID", "O ícone do app abre o VOID. Voltar traz esta tela.", status.direct,
        () => VoidLink.setOption({ name: "direct", on: !status.direct })),
      toggle("Receber ações do VOID", status.paused ? "Pausado: nada roda neste celular." : "O VOID pode abrir apps, tocar música e o resto do catálogo quando você pedir.",
        !status.paused, () => VoidLink.setPaused({ paused: !status.paused }))),
    folded("Últimas ações", history),
    folded("Aparelho e diagnóstico",
      element("dl", {},
        row("Aparelho", status.deviceName ?? "—"),
        row("VOID", status.server?.replace(/^https:\/\//, "") ?? "—"),
        row("Aviso do Firebase", status.pushReady ? "registrado" : "ainda não registrado")),
      element("p", { className: "hint", textContent: "Sem bolinha: o ícone \"Falar com o VOID\" abre direto a escuta. Dá para pôr no Painel Edge." }),
      element("button", { textContent: "Diagnóstico da voz", onclick: () => void VoidLink.openVoid({ voiceDiagnosis: true }) }),
      element("button", { className: "quiet", textContent: "Esquecer este pareamento", onclick: async () => {
        if (!confirm("Esquecer o pareamento? Para voltar, gere outro QR no VOID.")) return;
        await VoidLink.forget();
        await render();
      } })),
  );
}

document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void VoidLink.checkNow().then(render, render); });
void VoidLink.checkNow().finally(() => void render().catch(() => say("O módulo nativo do Void Link não respondeu.", "error")));

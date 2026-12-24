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
  overlay: boolean; bubble: boolean; notifications: boolean; history: HistoryItem[];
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

async function render() {
  const status = await VoidLink.status();
  if (!status.paired) return pairing();
  const permissions = element("section", {},
    element("h2", { textContent: "Permissões" }),
    element("p", { className: "hint", textContent: status.overlay
      ? "Exibir sobre outros apps: ligada. O VOID abre apps mesmo com este app fechado."
      : "Exibir sobre outros apps: desligada. Sem ela, o Android não deixa abrir apps com este app fechado, e o pedido vira uma notificação para tocar." }),
    ...(status.overlay ? [] : [element("button", { textContent: "Permitir exibir sobre outros apps", onclick: () => void VoidLink.openOverlaySettings() })]),
    element("p", { className: "hint", textContent: status.notifications ? "Notificações: ligadas." : "Notificações: desligadas. Elas mostram o que o VOID não pôde abrir sozinho." }),
    ...(status.notifications ? [] : [element("button", { textContent: "Permitir notificações", onclick: async () => { await VoidLink.requestNotifications(); await render(); } })]),
  );
  const bubble = element("section", {},
    element("h2", { textContent: "Bolinha" }),
    element("p", { className: "hint", textContent: status.bubble
      ? "Ligada. Toque nela para falar, segure para abrir o VOID, arraste até a lixeira para tirar da tela. Ela volta quando você abre este app."
      : "Um botão sobre qualquer app para falar com o VOID. O microfone só abre quando você toca." }),
    element("button", { textContent: status.bubble ? "Desligar a bolinha" : "Ligar a bolinha", onclick: async () => {
      await VoidLink.setBubble({ on: !status.bubble });
      if (!status.bubble && !status.overlay) await VoidLink.openOverlaySettings();
      await render();
    } }),
    element("p", { className: "hint", textContent: "Sem bolinha: o ícone \"Falar com o VOID\" abre direto a escuta. Dá para pôr no Painel Edge." }));
  const history = status.history.length
    ? element("ul", { className: "history" }, ...status.history.map((item) =>
      element("li", { className: item.ok ? "ok" : "failed" }, `${ago(item.at)} · ${labels[item.name] ?? item.name} · ${item.detail}`)))
    : element("p", { className: "hint", textContent: "Nada ainda. Diga ao VOID, falando pelo celular: \"abre o YouTube\"." });
  root.replaceChildren(
    element("h1", { textContent: "VOID" }),
    element("button", { className: "primary", textContent: "Abrir o VOID", onclick: () => void VoidLink.openVoid() }),
    element("button", { textContent: "Falar com o VOID", onclick: () => void VoidLink.talk() }),
    bubble,
    element("dl", {},
      row("Estado", status.paused ? "pausado" : "ativo"),
      row("Aparelho", status.deviceName ?? "—"),
      row("VOID", status.server?.replace(/^https:\/\//, "") ?? "—"),
      row("Aviso do Firebase", status.pushReady ? "registrado" : "ainda não registrado")),
    element("button", { className: status.paused ? "primary" : "", textContent: status.paused ? "Retomar Link" : "Pausar Link",
      onclick: async () => { await VoidLink.setPaused({ paused: !status.paused }); await render(); } }),
    permissions,
    element("section", {}, element("h2", { textContent: "Últimas ações" }), history),
    element("button", { className: "quiet", textContent: "Diagnóstico da voz", onclick: () => void VoidLink.openVoid({ voiceDiagnosis: true }) }),
    element("button", { className: "quiet", textContent: "Esquecer este pareamento", onclick: async () => {
      if (!confirm("Esquecer o pareamento? Para voltar, gere outro QR no VOID.")) return;
      await VoidLink.forget();
      await render();
    } }),
  );
}

document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void VoidLink.checkNow().then(render, render); });
void VoidLink.checkNow().finally(() => void render().catch(() => say("O módulo nativo do Void Link não respondeu.", "error")));

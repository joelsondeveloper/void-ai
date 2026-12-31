/**
 * The screens of the Void Link app: pairing by QR, then status, pause and permissions. Everything that touches the
 * device token, Firebase or another app lives in the native plugin (android/app/src/main/java/com/voidai/link): the
 * token never reaches this JavaScript, and the executor runs with the app closed, where this code does not run.
 */
import { CapacitorBarcodeScanner, CapacitorBarcodeScannerTypeHint } from "@capacitor/barcode-scanner";
import { type PluginListenerHandle, registerPlugin } from "@capacitor/core";
import { ago, deviceName, parsePairingLink } from "./link";

interface HistoryItem { at: number; name: string; ok: boolean; detail: string }
interface Rules {
  minBattery: number; idleMinutes: number; night: boolean; nightFrom: number; nightTo: number;
  onPower: boolean; onHome: boolean; both: boolean; screenOnly: boolean;
}
interface Listen extends Rules {
  on: boolean; running: boolean; stopped?: string; microphone: boolean; unrestricted: boolean; homeWifi?: string; taught: string[];
  battery: { name: string; hours: number; milliAmps: number }[];
}
interface Reminders { count: number; next?: number; syncedAt: number; exact: boolean; able: boolean }
interface Status {
  paired: boolean; server?: string; deviceName?: string; model: string; paused: boolean; pushReady: boolean;
  overlay: boolean; bubble: boolean; captions: boolean; direct: boolean; assistant: boolean; listen: Listen; reminders: Reminders; remindersOpen: boolean; notifications: boolean; history: HistoryItem[];
}
interface Heard { text: string; woke: boolean; teachable: boolean }
interface VoidLinkPlugin {
  status(): Promise<Status>;
  pair(options: { server: string; code: string; name: string }): Promise<{ ok: boolean; message: string }>;
  setPaused(options: { paused: boolean }): Promise<Status>;
  forget(): Promise<Status>;
  checkNow(): Promise<{ ran: number }>;
  openVoid(options?: { voiceDiagnosis: boolean }): Promise<void>;
  talk(): Promise<void>;
  setBubble(options: { on: boolean }): Promise<Status>;
  setOption(options: { name: "captions" | "direct" | "remindersOpen"; on: boolean }): Promise<Status>;
  setListen(options: { on: boolean }): Promise<Status>;
  setListenRules(options: Partial<Rules>): Promise<Status>;
  setHome(): Promise<Status>;
  startTrial(): Promise<void>;
  stopTrial(): Promise<void>;
  teach(options: { text: string; forget?: boolean }): Promise<Status>;
  addListener(event: "heard", heard: (event: Heard) => void): Promise<PluginListenerHandle>;
  addListener(event: "trialOver", over: () => void): Promise<PluginListenerHandle>;
  resetBattery(): Promise<Status>;
  openAppSettings(): Promise<void>;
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
  const button = element("button", { className: "switch", onclick: () => void change().then(render, wrong) },
    element("span", { className: "switch-text" }, element("span", { textContent: label }), element("span", { className: "hint", textContent: hint })),
    element("span", { className: "knob", ariaHidden: "true" }));
  button.setAttribute("role", "switch");
  button.setAttribute("aria-checked", String(on));
  return button;
}

/** One choice among a few, in a line. */
function choice(label: string, value: number, options: [number, string][], change: (value: number) => Promise<unknown>) {
  const select = document.createElement("select");
  select.append(...options.map(([number, text]) => new Option(text, String(number))));
  select.onchange = () => void change(Number(select.value)).then(render, wrong);
  select.value = String(value);
  return element("label", { className: "row" }, label, select);
}

const hours = Array.from({ length: 24 }, (_, hour): [number, string] => [hour, `${hour} h`]);

/** Hearing "void": what it needs, when it turns itself on and off, and what it costs. */
function listening({ listen, assistant }: Status) {
  const rule = (rules: Partial<Rules>) => VoidLink.setListenRules(rules);
  const automatic = listen.onPower || listen.onHome;
  return [
    element("p", { className: "hint", textContent: listen.running ? "Ligada agora. O tempo aparece na notificação." : listen.stopped ? `Desligada: ${listen.stopped}`
      : automatic ? "Esperando a condição para ligar sozinha." : "Desligada." }),
    ...(listen.stopped ? [element("button", { textContent: "Ligar de novo", onclick: () => void VoidLink.setListen({ on: true }).then(render) })] : []),
    ...(listen.unrestricted ? [] : [element("div", { className: "missing" },
      element("p", { textContent: "Para a Samsung não fechar a escuta: Bateria → Sem restrições." }),
      element("button", { textContent: "Abrir", onclick: () => void VoidLink.openAppSettings() }))]),
    toggle("Ligar sozinha carregando", "Escuta só com o celular no carregador.", listen.onPower, () => rule({ onPower: !listen.onPower })),
    toggle("Ligar sozinha no Wi-Fi de casa", listen.homeWifi ? `Casa: ${listen.homeWifi}.` : "Conecte no Wi-Fi de casa e toque. O Android pede a localização para dizer o nome da rede, que fica no celular.",
      listen.onHome, () => listen.onHome || listen.homeWifi ? rule({ onHome: !listen.onHome }) : VoidLink.setHome()),
    ...(listen.homeWifi ? [element("button", { className: "quiet", textContent: "Usar o Wi-Fi de agora como casa", onclick: () => void VoidLink.setHome().then(render, wrong) })] : []),
    ...(listen.onPower && listen.onHome ? [toggle("Só com os dois juntos", "Carregando e no Wi-Fi de casa ao mesmo tempo.", listen.both, () => rule({ both: !listen.both }))] : []),
    ...(automatic && !assistant ? [element("p", { className: "hint", textContent:
      "Para ligar sozinha, o VOID precisa ser o assistente padrão. O Android só dá o microfone por trás a ele." })] : []),
    toggle("Só com a tela ligada", "Tela apagada, microfone fechado.", listen.screenOnly, () => rule({ screenOnly: !listen.screenOnly })),
    choice("Desligar com bateria abaixo de", listen.minBattery, [15, 20, 25, 30, 40, 50].map((level) => [level, `${level}%`]), (minBattery) => rule({ minBattery })),
    choice("Desligar sem ouvir \"void\" por", listen.idleMinutes, [[10, "10 min"], [30, "30 min"], [60, "1 h"], [180, "3 h"], [0, "nunca"]], (idleMinutes) => rule({ idleMinutes })),
    toggle("Horário sem escuta", `Das ${listen.nightFrom} h às ${listen.nightTo} h.`, listen.night, () => rule({ night: !listen.night })),
    ...(listen.night ? [choice("De", listen.nightFrom, hours, (nightFrom) => rule({ nightFrom })), choice("Até", listen.nightTo, hours, (nightTo) => rule({ nightTo }))] : []),
  ];
}

/** "Testar o void": what the phone understood of each try, only on this screen, and the button that teaches it. */
function trial(listen: Listen) {
  const list = element("ul", { className: "history" });
  const button = element("button", { textContent: "Testar o \"void\"" });
  let handles: PluginListenerHandle[] = [];
  let tries = 0, right = 0;
  const count = element("p", { className: "hint", textContent: "Diga só \"void\", umas dez vezes, com uma pausa entre elas. O que ele entendeu aparece aqui e não sai do celular." });
  const over = () => { button.textContent = "Testar o \"void\""; for (const handle of handles) void handle.remove(); handles = []; };
  button.onclick = async () => {
    if (handles.length) return void VoidLink.stopTrial();
    list.replaceChildren();
    tries = right = 0;
    handles = [await VoidLink.addListener("heard", ({ text, woke, teachable }) => {
      tries++;
      if (woke) right++;
      count.textContent = `Reconheceu ${right} de ${tries}.`;
      const item = element("li", { className: "row" }, `${woke ? "✓" : "✗"} ${text || "(não entendeu nada)"}`);
      if (!woke && teachable) item.append(element("button", { className: "quiet", textContent: "Era \"void\"", onclick: () => void VoidLink.teach({ text })
        .then(() => { item.lastChild?.remove(); item.append("aprendido"); }, wrong) }));
      list.prepend(item);
    }), await VoidLink.addListener("trialOver", over)];
    button.textContent = "Parar o teste";
    await VoidLink.startTrial().catch((error) => { over(); wrong(error); });
  };
  return folded("Testar e ensinar o \"void\"", count, button, list, ...listen.taught.map((text) => element("div", { className: "row" }, `Também vale: "${text}"`,
    element("button", { className: "quiet", textContent: "Esquecer", onclick: () => void VoidLink.teach({ text, forget: true }).then(render, wrong) }))));
}

const wrong = (error: unknown) => say(error instanceof Error ? error.message : String(error), "error");

/** What the reminders of the secretary have armed on this phone. */
function armed({ count, next, syncedAt, exact, able }: Reminders) {
  if (!able) return "desligados: permita as notificações do VOID";
  if (!syncedAt) return "ainda não sincronizados";
  const time = next === undefined ? "" : `, próximo ${new Date(next).toLocaleString("pt-BR", { weekday: "short", hour: "2-digit", minute: "2-digit" })}`;
  return `${count === 1 ? "1 armado" : `${count} armados`}${time} · atualizado ${ago(syncedAt)}${exact ? "" : " · sem alarme exato, podem atrasar"}`;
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
      element("p", { textContent: "Permita as notificações: os lembretes chegam por elas, e também o que o VOID não pôde abrir sozinho." }),
      element("button", { textContent: "Permitir", onclick: async () => { await VoidLink.requestNotifications(); await VoidLink.checkNow(); await render(); } }))]),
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
      toggle("Ouvir \"void\"", status.bubble ? "Diga \"void\" sem tocar. O áudio não sai do celular." : "Nada na tela: diga \"void\" e ele aparece, responde e some. O áudio não sai do celular.",
        status.listen.on, async () => {
          await VoidLink.setListen({ on: !status.listen.on });
          if (!status.listen.on && !status.overlay) await VoidLink.openOverlaySettings();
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
      toggle("Mostrar o texto do lembrete na tela bloqueada", status.remindersOpen ? "Qualquer pessoa com o celular na mão pode ler." : "Bloqueado, aparece só \"Lembrete do VOID\".",
        status.remindersOpen, () => VoidLink.setOption({ name: "remindersOpen", on: !status.remindersOpen })),
      toggle("Receber ações do VOID", status.paused ? "Pausado: nada roda neste celular." : "O VOID pode abrir apps, tocar música e o resto do catálogo quando você pedir.",
        !status.paused, () => VoidLink.setPaused({ paused: !status.paused }))),
    ...(status.listen.on ? [folded("Escuta do \"void\"", ...listening(status))] : []),
    trial(status.listen),
    folded("Gasto de bateria",
      element("p", { className: "hint", textContent: "Medido neste celular, fora do carregador, em cada modo. Compare os tempos com a tela apagada." }),
      element("dl", {}, ...status.listen.battery.map(({ name, hours: time, milliAmps }) => row(name, `${milliAmps.toFixed(0)} mA em ${time.toFixed(1)} h`))),
      element("button", { className: "quiet", textContent: "Zerar a medição", onclick: () => void VoidLink.resetBattery().then(render) })),
    folded("Últimas ações", history),
    folded("Aparelho e diagnóstico",
      element("dl", {},
        row("Aparelho", status.deviceName ?? "—"),
        row("VOID", status.server?.replace(/^https:\/\//, "") ?? "—"),
        row("Lembretes", armed(status.reminders)),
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

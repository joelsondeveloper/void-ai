import type { LoopTool } from "../conversation/toolLoop.js";
import { ToolInputError } from "../conversation/toolLoop.js";
import { cause } from "../web/logCause.js";
import { type AliasBook, bareName } from "./aliases.js";
import { type ActionSpec, actionSpec, androidActions, androidOnly, catalog, groundedIn, runsOn, validateAction } from "./catalog.js";
import type { Device, DesktopStore, QueuedAction } from "./DesktopStore.js";
import { desktopLimits, type Pending, type Routine, type RoutineStep } from "./DesktopStore.js";
import { desktopCommand, placedCommand } from "./intents.js";
import type { Fcm } from "./fcm.js";
import type { Push } from "./push.js";
import { type Choice, chooseDevice, noPc, offer, type Place, placeOf, placeWord, saidPlace } from "./targets.js";
import { actionWords, factJson, failureOf, linkDetail, type NarratedFact, type NarratedQuestion, type NarratedTarget, plainReason, questionFor, speaksData,
  type Spoken, targetOf } from "./narration.js";
import type { SpotifyApi } from "./spotifyApi.js";
import { forSpotify, runSpotify, spotifyCommand, spotifyTool, type SpotifyRun } from "./spotifyControl.js";
import { asksToAdd, asksToRun, matchingSteps, plainName, type RoutineCommand, routineCommand, routineSaid, splitSteps, stepsOf, stepsText,
  stepSummary, unsaid } from "./routines.js";

/** What a desktop action needs to know about the turn that asks for it. */
export interface DesktopTurn {
  sessionId: string;
  turnId?: string | undefined;
  /** The user's own message of this turn: the only text an action may come from. */
  message: string;
  /** True once text from outside the user (research, a stored note) entered this turn. */
  untrusted?: () => boolean;
  /** Heard by the phone's continuous listening, with no touch: anyone in the room, or the TV, may have said it. */
  handsFree?: boolean | undefined;
  /** The kind of device the user is speaking from, as the browser told the server. */
  from?: Place | undefined;
  /** A device the message named ("no PC", "no celular"); set by the host, which takes those words out of `message`. */
  place?: Place | undefined;
  deviceId?: string | undefined;
  /**
   * Receives the structured fact behind a sentence that may be narrated (src/desktop/narration.ts). The host says the
   * model's sentence only when the fact belongs to the sentence it got back.
   */
  report?: ((spoken: Spoken) => void) | undefined;
  /**
   * Shows the user something no model may see (what the clipboard holds), outside the conversation. Without it, that
   * content is not shown at all.
   */
  show?: ((text: string) => void) | undefined;
}

/** The answer to a clipboard read, for the conversation and the model: the content itself goes only to the screen. */
export const clipboardShown = "Pus na tela o que está na área de transferência, só para você. Esse conteúdo não passa pelo modelo.";
const clipboardHidden = "Por aqui eu não consigo mostrar a área de transferência sem passar pelo modelo. Peça \"o que eu copiei?\" na conversa do VOID.";

/** The conversation's Void Link tools answer with the structured fact, which the model then says in its own voice. */
const toolResultHint = " O resultado pode vir como JSON (action, target, status, reason, note): diga-o ao usuário em uma ou duas frases.";

/**
 * What a tool of the conversation returns: the structured fact when the sentence has one (the model says it), the
 * sentence otherwise (data, refusals, a confirmation, which the model passes on whole).
 */
export function toolAnswer(text: string, spoken: Spoken | undefined): string {
  return spoken && spoken.text === text && !spoken.ask && spoken.fact ? factJson(spoken.fact) : text;
}

/** The device by its kind, for a fact: never its name. */
const kindOf = (device: Device): NarratedTarget => targetOf(placeOf(device));
/** "you can ask on the PC", as a note of a fact. */
const otherNote = (other?: Device) => other ? `dá para pedir de novo no ${placeWord(placeOf(other))}` : undefined;
export const touchToConfirm = "Pela escuta contínua eu não confirmo. Toque na bolinha ou abra o VOID e diga \"sim\".";
const confirmAnswer = `Diga "sim" em até ${desktopLimits.confirmMs / 1000} s.`;

export interface DesktopOptions {
  /** How long the turn waits for the Link to report back before answering (by default, longer for a phone). */
  waitMs?: number;
  pollMs?: number;
  /** In a routine, the wait between opening something and acting on it. */
  settleMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Spotify by the Web API: present only when its three variables are set (src/desktop/spotifyApi.ts). */
  spotify?: SpotifyApi;
  /** After opening Spotify on the PC, the wait between reads of its devices. */
  spotifySettleMs?: number;
  /** The wake signal of Android devices (src/desktop/fcm.ts). */
  fcm?: Fcm;
}

/** Actions that take an app name: the user's own alias is resolved here, before the Link sees it. */
const appActions = new Set(["app.open", "app.focus", "app.close"]);
/** Steps that put a window on the screen, and steps that act on the window in front. */
const opens = /^(?:app\.open|app\.focus|web\.|folder\.open|spotify\.)/;
const actsOnWindow = /^(?:window\.|keyboard\.|media\.|app\.focus)/;
const noExternal = "Não executo ações no PC a partir de conteúdo de pesquisa, de páginas ou da área de transferência. Peça a ação diretamente.";
const onlyYourWords = "Só executo o que você pediu com as suas palavras neste turno. Diga o que quer fazer.";
const linkHelp = "Para salvar, diga \"salva a playlist foco com o link …\" e cole o link completo (open.spotify.com/playlist/…). O link curto (spotify.link) não serve.";

/**
 * The DesktopAgent of the VOID: validates against the catalog, checks where the request came from, asks for
 * confirmation when the action needs it, queues it for the paired PC, wakes the Link and waits briefly for its report.
 */
export class DesktopService {
  private readonly waitMs: number;
  private readonly phoneWaitMs: number;
  private readonly pollMs: number;
  private readonly settleMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  readonly spotify: SpotifyApi | undefined;
  private readonly spotifySettleMs: number | undefined;
  readonly fcm: Fcm;

  constructor(readonly store: DesktopStore, readonly push: Push, options: DesktopOptions = {}) {
    this.fcm = options.fcm ?? { configured: false, wake: async () => "unconfigured" };
    this.spotify = options.spotify;
    this.spotifySettleMs = options.spotifySettleMs;
    this.waitMs = options.waitMs ?? desktopLimits.privateMs;
    this.phoneWaitMs = options.waitMs ?? desktopLimits.phoneWaitMs;
    this.pollMs = options.pollMs ?? 250;
    this.settleMs = options.settleMs ?? 2_500;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  }

  /** The sentence, after handing its fact to the turn's reporter. */
  private say(turn: DesktopTurn, text: string, fact?: NarratedFact, ask?: NarratedQuestion): string {
    if (fact) turn.report?.({ text, fact, ...(ask ? { ask } : {}) });
    return text;
  }

  /** A plain command, with the fact the model may say instead of the fixed sentence. Undefined as in command(). */
  async spokenCommand(asked: DesktopTurn): Promise<Spoken | undefined> {
    let last: Spoken | undefined;
    let shown: string | undefined;
    const text = await this.command({ ...asked, report: (spoken) => { last = spoken; }, show: (content) => { shown = content; } });
    if (text === undefined) return undefined;
    const reported = last as Spoken | undefined;
    const spoken: Spoken = reported && reported.text === text ? reported : { text };
    return shown === undefined ? spoken : { ...spoken, shown };
  }

  /**
   * The device that runs this action for this turn (src/desktop/targets.ts), or the sentence that says why none
   * does: the wanted one is paused, or an Android device that cannot be woken. Nothing runs on the other by itself.
   */
  private async target(spec: ActionSpec | ((device: Device) => boolean), turn: DesktopTurn, params: Record<string, unknown> = {},
    label = "rodar a rotina"): Promise<Choice & { fact?: NarratedFact }> {
    const devices = await this.store.linkDevices();
    const said = turn.place || turn.deviceId ? turn : saidPlace(turn.message, devices);
    const choice = chooseDevice(spec, devices, { place: said.place, deviceId: said.deviceId, from: turn.from });
    if ("reply" in choice) return choice;
    const { device, other } = choice;
    const action = typeof spec === "function" ? label : actionWords(spec.name, params, spec.summary(params));
    const note = otherNote(other);
    if (device.linkPaused) {
      return { reply: `O Void Link do ${device.name} está pausado.${offer(other)}`,
        fact: { action, target: kindOf(device), status: "pausado", ...(note ? { note } : {}) } };
    }
    if (device.platform === "android" && (!this.fcm.configured || !device.pushReady)) {
      return { reply: `O ${device.name} ainda não pode receber pedidos: o app Void Link não registrou o aviso do Firebase. Abra o app no celular.${offer(other)}`,
        fact: { action, target: kindOf(device), status: "offline",
          reason: "o app Void Link do celular ainda não registrou o aviso; é preciso abrir o app no celular", ...(note ? { note } : {}) } };
    }
    return choice;
  }

  /** The content-free wake signal. False only when an Android device could not be reached. */
  private async wake(device: Device): Promise<boolean> {
    if (device.platform !== "android") {
      // The PC Link falls back to polling by itself when the push is lost.
      await this.push.wake(device.channel);
      return true;
    }
    const token = await this.store.fcmToken(device.id);
    const result = token ? await this.fcm.wake(token) : "gone";
    if (result === "gone" && token) await this.store.setFcmToken(device.id, undefined);
    return result === "sent";
  }

  /** Some paired device gives the secretary's notices by itself. */
  async givesNotices(): Promise<boolean> { return (await this.store.linkDevices()).some(({ secretary }) => secretary); }

  /** The coming notices changed: the devices that give them ask for the list. A paused Link does too; it only pauses actions. False: a phone could not be told. */
  async wakeSecretary(urgent: boolean): Promise<boolean> {
    const told = await Promise.all((await this.store.linkDevices()).filter(({ secretary }) => secretary).map(async (device) => {
      if (device.platform !== "android") { await this.push.wake(device.channel, "secretary"); return true; }
      const token = await this.store.fcmToken(device.id);
      const result = token ? await this.fcm.wake(token, { urgent }) : "gone";
      if (token && result === "gone") await this.store.setFcmToken(device.id, undefined);
      return result !== "failed";
    }));
    return told.every(Boolean);
  }

  /**
   * The same phone paired again replaces its old records: same Firebase token (same installation), or the same name
   * with a token that is gone (the app was reinstalled). Two phones that both answer Firebase stay, whatever their names.
   */
  async replaceOld(id: string): Promise<void> {
    const devices = (await this.store.devices()).filter(({ platform }) => platform === "android");
    const current = devices.find((device) => device.id === id);
    if (!current) return;
    const token = await this.store.fcmToken(id);
    for (const old of devices) {
      if (old.id === id) continue;
      const theirs = await this.store.fcmToken(old.id);
      const same = !!token && theirs === token;
      const dead = () => theirs ? this.fcm.wake(theirs).then((result) => result === "gone") : Promise.resolve(old.createdAt <= current.createdAt);
      if (same || (old.name === current.name && await dead())) await this.store.revoke(old.id);
    }
  }

  async hasDevice(): Promise<boolean> { return (await this.store.linkDevices()).length > 0; }

  /** "aquele editor de código" → "editor de codigo"; an alias of the user's own → the app it names. */
  private resolveNames(spec: ActionSpec, params: Record<string, unknown>, aliases: AliasBook): Record<string, unknown> {
    if (!appActions.has(spec.name) || typeof params.name !== "string") return params;
    const bare = bareName(params.name);
    return { ...params, name: aliases.apps[bare] ?? (bare || params.name) };
  }

  private noLink(name: string): string { return `Não há link salvo com o nome "${name}". ${linkHelp}`; }

  /** The parameters as the Link gets them. Only here does a saved Spotify link join them, whatever the model sent. */
  private async ready(spec: ActionSpec, params: Record<string, unknown>, aliases: AliasBook): Promise<Record<string, unknown> | undefined> {
    if (spec.name !== "spotify.play") return this.resolveNames(spec, params, aliases);
    const uri = await this.store.link(String(params.name));
    return uri ? { name: params.name, uri } : undefined;
  }

  /** Validates, checks the origin, asks or queues, wakes and waits. Returns the sentence the VOID says. */
  async request(name: string, params: unknown, turn: DesktopTurn, origin: "command" | "model"): Promise<string> {
    const checked = validateAction(name, params);
    if (!checked.ok) {
      await this.store.log("refused", { name: String(name).slice(0, 40), detail: checked.reason });
      return "Não posso fazer isso no PC: " + checked.reason;
    }
    const { spec } = checked;
    const aliases = await this.store.aliasBook();
    if (origin === "model") {
      if (turn.untrusted?.()) {
        await this.store.log("refused", { name: spec.name, detail: "conteúdo externo no turno" });
        return noExternal;
      }
      const grounded = groundedIn(spec, checked.params, turn.message, aliases);
      const ok = grounded === "result" ? (await this.store.listedFileIds(turn.sessionId)).has(String(checked.params.id)) : grounded;
      if (!ok) {
        await this.store.log("refused", { name: spec.name, detail: "fora do pedido do usuário" });
        return onlyYourWords;
      }
    }
    const queuedParams = await this.ready(spec, checked.params, aliases);
    if (!queuedParams) return this.noLink(String(checked.params.name));
    const choice = await this.target(spec, turn, queuedParams);
    if ("reply" in choice) return this.say(turn, choice.reply, choice.fact);
    const { device, other } = choice;
    const awaiting = checked.risk === "confirma";
    const queued = await this.store.enqueue({ deviceId: device.id, name: spec.name, params: queuedParams, risk: checked.risk,
      sessionId: turn.sessionId, ...(turn.turnId ? { turnId: turn.turnId } : {}), awaiting });
    const action = actionWords(spec.name, queuedParams, spec.summary(queuedParams));
    if ("refused" in queued) return this.refusal(queued.refused, turn, { action, target: kindOf(device) });
    if (awaiting) {
      // One open question at a time: "sim" answers the last thing asked.
      await this.store.dropQuestion(turn.sessionId);
      return this.say(turn, `Confirma ${spec.summary(queuedParams)} no ${device.name}? ${confirmAnswer}`,
        { action, target: kindOf(device), status: "aguardando confirmação" }, questionFor(spec.name, queuedParams, kindOf(device), confirmAnswer));
    }
    return this.dispatch(queued, device, spec, turn, other);
  }

  private refusal(reason: "paused" | "rate" | "unknown_device", turn?: DesktopTurn, about?: Pick<NarratedFact, "action" | "target">): string {
    if (reason === "paused") {
      return this.say(turn ?? { sessionId: "", message: "" }, "O Void Link está pausado. Diga \"retomar Link\" para voltar.",
        about && { ...about, status: "pausado", note: "o usuário retoma dizendo \"retomar Link\"" });
    }
    if (reason === "rate") {
      return this.say(turn ?? { sessionId: "", message: "" }, "Muitas ações no PC em pouco tempo. Espere um minuto.",
        about && { ...about, status: "falhou", reason: "muitas ações em pouco tempo; é preciso esperar um minuto" });
    }
    return noPc;
  }

  private async dispatch(queued: QueuedAction, device: Device, spec: ActionSpec, turn: DesktopTurn, other?: Device): Promise<string> {
    const started = Date.now();
    let warnedMs: number | undefined;
    const woken = this.wake(device).then((sent) => { warnedMs = Date.now() - started; return sent; });
    // The PC's Link also asks by itself, so nothing waits for its signal to leave (up to 3 s); a phone only runs with it.
    if (device.platform !== "android") woken.catch(() => {});
    else if (!await woken) {
      // Not run later by surprise: the action is withdrawn at once.
      await this.store.withdraw(queued.id);
      const note = otherNote(other);
      return this.say(turn, `Não consegui avisar o ${device.name}. Confira a internet dele e abra o app Void Link.${offer(other)}`,
        { action: actionWords(spec.name, queued.params, spec.summary(queued.params)), target: kindOf(device), status: "offline",
          reason: "não consegui avisar o aparelho; é preciso conferir a internet dele e abrir o app Void Link", ...(note ? { note } : {}) });
    }
    const final = await this.wait(queued, device);
    // Where the time of a slow action went; never what was asked.
    console.info(`VOID Link: ${spec.name} · ${placeOf(device)} · ${device.mode ?? "sem modo"} · aviso ${warnedMs ?? "?"} ms · total ${Date.now() - started} ms · ${final.status}`);
    // The clipboard is read once by this turn and then wiped from the database.
    const read = spec.privateResult ? await this.store.takeResult(queued.id, true) ?? final : final;
    if (spec.privateResult && read.status === "done") {
      // The model never sees what the user copied: the content goes straight to the screen, and the turn keeps a fixed sentence.
      if (!turn.show) return clipboardHidden;
      turn.show(read.result?.detail ?? "A área de transferência está vazia.");
      return clipboardShown;
    }
    const text = this.outcome(read, device, spec, other);
    return this.say(turn, text, this.outcomeFact(read, device, spec, other));
  }

  /** The fact of a finished wait. None for answers that are the data itself, nor for a request still being worked on. */
  private outcomeFact(action: QueuedAction, device: Device, spec: ActionSpec, other?: Device): NarratedFact | undefined {
    const base = { action: actionWords(spec.name, action.params, spec.summary(action.params)), target: kindOf(device) };
    const detail = linkDetail(spec.name, action.result?.detail);
    switch (action.status) {
      // The phone's status is two facts (battery, network) the model may say; the PC's is a table read as it is.
      case "done": return speaksData.has(spec.name) && !(spec.name === "system.status" && device.platform === "android") ? undefined
        : { ...base, status: "feito", ...(detail ? { note: detail } : {}) };
      case "failed": return speaksData.has(spec.name) && spec.privateResult ? undefined
        : { ...base, status: "falhou", reason: failureOf(spec.name, action.result?.detail) };
      case "refused": return { ...base, status: "falhou", reason: "o aparelho recusou o pedido" };
      case "claimed": return undefined;
      default: {
        const note = otherNote(other);
        return { ...base, status: "offline", reason: `o aparelho não respondeu; é preciso conferir se o Void Link está ${
          device.platform === "android" ? "instalado e com internet" : "aberto"}`, ...(note ? { note } : {}) };
      }
    }
  }

  private async wait(queued: QueuedAction, device: Device): Promise<QueuedAction> {
    const until = Date.now() + (device.platform === "android" ? this.phoneWaitMs : this.waitMs);
    let current = queued;
    while (Date.now() < until) {
      await this.sleep(this.pollMs);
      current = await this.store.action(queued.id) ?? current;
      if (current.status === "done" || current.status === "failed" || current.status === "expired" || current.status === "refused") break;
    }
    return current;
  }

  private outcome(action: QueuedAction, device: Device, spec: ActionSpec, other?: Device): string {
    switch (action.status) {
      case "done": return action.result?.detail || `Feito: ${spec.summary(action.params)}.`;
      case "failed": return `O ${device.name} não conseguiu ${spec.summary(action.params)}: ${action.result?.detail ?? "erro desconhecido"}.`;
      case "claimed": return `O ${device.name} recebeu o pedido e ainda está trabalhando nele (${spec.summary(action.params)}).`;
      case "refused": return `O ${device.name} recusou o pedido.`;
      default: return `O ${device.name} não respondeu. O pedido vale por ${desktopLimits.queueMs / 1000} s; confira se o Void Link está ${
        device.platform === "android" ? "instalado e com internet" : "aberto"}.${offer(other)}`;
    }
  }

  /** A plain command of the user, run before the model. Undefined: not a desktop command, or nothing to run it on. */
  async command(asked: DesktopTurn): Promise<string | undefined> {
    // "abre o youtube no celular": the device words choose the device and leave the command.
    const said = saidPlace(asked.message, await this.store.linkDevices());
    const turn: DesktopTurn = said.place ? { ...asked, message: said.message, place: said.place, deviceId: said.deviceId } : asked;
    const own = routineCommand(turn.message);
    // A pasted Spotify link is kept even before a PC is paired: it must not go on to a model.
    if (own?.kind === "link" || own?.kind === "linkHelp") return this.linkCommand(own);
    // Spotify reads its own device words ("toca no PC", "passa pro celular").
    const music = await this.spotifyReply(asked);
    if (music !== undefined) return music;
    if (own && await this.hasDevice()) {
      const answer = await this.routineReply(own, turn);
      if (answer !== undefined) return answer;
    }
    const command = (said.place && placedCommand(turn.message)) || desktopCommand(turn.message);
    if (!command) return await this.hasDevice() ? this.runByName(turn) : undefined;
    if (command.kind === "pairPhone") return "Para parear o celular, abra o Painel de controle → Avançado → Parear celular e leia o QR com o app Void Link.";
    if (command.kind === "pair") {
      const { code } = await this.store.createPairingCode();
      return `Código de pareamento: ${code.slice(0, 3)} ${code.slice(3)}. Vale por ${desktopLimits.pairingMs / 60_000} minutos e uma vez só. ` +
        "No PC, rode npm run link -- pair e digite o código.";
    }
    if (!await this.hasDevice()) return undefined;
    switch (command.kind) {
      case "answer": {
        // "sim" means something only while this session has a question pending; otherwise it is conversation.
        // Without a touch nobody knows whose "sim" it was: the question stays open for the user's own.
        if (command.yes && turn.handsFree) return await this.store.hasQuestion(turn.sessionId) ? touchToConfirm : undefined;
        const question = await this.store.takeQuestion(turn.sessionId);
        if (question) return this.settle(question, command.yes, turn);
        const pending = await this.store.pendingConfirmation(turn.sessionId);
        if (!pending) return undefined;
        const spec = actionSpec(pending.name);
        const answered = await this.store.answer(pending.id, command.yes);
        if (!answered || !spec) return "A confirmação venceu. Peça de novo.";
        if (!command.yes) return `Certo, não vou ${spec.summary(answered.params)}.`;
        const device = await this.store.device(answered.deviceId);
        if (!device) return "Esse aparelho não está mais pareado.";
        return this.dispatch(answered, device, spec, turn);
      }
      case "pause":
        await this.store.setPaused(true);
        return this.say(turn, "Void Link pausado. Nenhuma ação vai para o PC até você dizer \"retomar Link\".",
          { action: "pausar o Void Link", status: "feito", note: "nenhuma ação vai aos aparelhos até o usuário dizer \"retomar Link\"" });
      case "resume":
        await this.store.setPaused(false);
        return this.say(turn, "Void Link retomado.", { action: "retomar o Void Link", status: "feito" });
      case "alias": {
        const saved = await this.store.setAlias(command.alias, command.target);
        return saved === "full" ? `Já há ${desktopLimits.aliases} apelidos. Apague algum antes.`
          : `Anotado: "${bareName(command.alias)}" agora abre ${command.target}.`;
      }
      case "unalias":
        return await this.store.removeAlias(command.alias) ? `Apelido "${bareName(command.alias)}" apagado.` : `Não há o apelido "${bareName(command.alias)}".`;
      case "aliases": {
        const book = await this.store.aliasBook();
        const list = Object.entries(book.apps).map(([alias, target]) => `${alias} → ${target}`);
        const folders = book.folders.length ? ` Pastas cadastradas: ${book.folders.join(", ")}.` : "";
        return (list.length ? `Apelidos: ${list.join("; ")}.` : "Nenhum apelido salvo ainda.") + folders;
      }
      case "play": {
        if (await this.store.link(command.name)) return this.request("spotify.play", { name: bareName(command.name) }, turn, "command");
        if (command.spotify) return this.request("spotify.search", { query: command.name }, turn, "command");
        return command.saved ? this.noLink(bareName(command.name)) : undefined;
      }
      default:
        return this.request(command.name, command.params, turn, "command");
    }
  }

  // --- Spotify by the Web API (docs/research/desktop-agent.md, section 3): the switch decides, and a saved link wins

  /** Whether the Spotify of the Web API answers this turn: its variables are set and its switch is on. */
  private async spotifyOn(): Promise<SpotifyApi | undefined> {
    try { return this.spotify && await this.spotify.enabled() ? this.spotify : undefined; }
    catch { return undefined; }
  }

  private spotifyRun(api: SpotifyApi, turn: DesktopTurn): SpotifyRun {
    return { api, sleep: this.sleep, ...(this.spotifySettleMs === undefined ? {} : { settleMs: this.spotifySettleMs }),
      home: async () => {
        // Where the user speaks from; the other kind only when that one has no paired device.
        const places = (await this.store.linkDevices()).map(placeOf);
        const from = turn.from ?? "computer";
        const place = places.includes(from) ? from : places[0];
        return place && (place === "phone" ? "celular" : "pc");
      },
      openOnPc: () => this.openSpotify("computer", "spotify.open", {}, turn),
      openOnPhone: () => this.openSpotify("phone", "app.open", { name: "Spotify" }, turn) };
  }

  /** Opening Spotify is a step of the Spotify answer, not an answer of its own. False when the device did not open it. */
  private async openSpotify(place: "phone" | "computer", name: string, params: Record<string, unknown>, turn: DesktopTurn): Promise<boolean> {
    const spec = actionSpec(name);
    let fact: NarratedFact | undefined;
    const there: DesktopTurn = { ...turn, place, deviceId: undefined, report: (spoken) => { fact = spoken.fact; } };
    if (!spec || "reply" in await this.target(spec, there)) return false;
    await this.request(name, params, there, "command");
    const reported = fact as NarratedFact | undefined;
    return !reported || reported.status === "feito";
  }

  private async spotifyReply(turn: DesktopTurn): Promise<string | undefined> {
    const command = spotifyCommand(turn.message);
    const api = command && await this.spotifyOn();
    if (!command || !api) return undefined;
    // "toca foco" is the user's own saved link: the Void Link opens it, as before.
    if (command.kind === "play" && await this.store.link(command.query)) return undefined;
    if (!await forSpotify(api, command)) return undefined;
    await this.store.log("spotify", { name: command.kind });
    const spoken = await runSpotify(this.spotifyRun(api, turn), command);
    return this.say(turn, spoken.text, spoken.fact);
  }

  private async spotifyTools(turn: DesktopTurn): Promise<LoopTool[]> {
    const api = await this.spotifyOn();
    try { if (!api || !await api.connected()) return []; }
    catch { return []; }
    return [spotifyTool(this.spotifyRun(api, turn), turn.message, () => !!turn.untrusted?.())];
  }

  // --- Saved links and routines (docs/research/desktop-agent.md, sections 3 and 4)

  private async linkCommand(command: RoutineCommand & { kind: "link" | "linkHelp" }): Promise<string> {
    if (command.kind === "linkHelp") return linkHelp;
    return await this.store.setLink(command.name, command.uri) === "full" ? `Já há ${desktopLimits.aliases} links salvos. Apague algum antes.`
      : `Salvei "${command.name}". Diga "toca ${command.name}" para abrir no Spotify.`;
  }

  /** The whole message is the name of a routine ("modo trabalho"). One word alone is too easy to say by accident. */
  private async runByName(turn: DesktopTurn): Promise<string | undefined> {
    const name = turn.message.replace(/^\s*(?:ei\s+|ok\s+)?void[,!.]?\s+/i, "").replace(/[.!\s]+$/, "");
    if (name.length > 45 || !/\s/.test(name.trim()) || name.includes("?")) return undefined;
    const routine = await this.store.routine(name);
    return routine && this.runRoutine(routine, turn);
  }

  private async routineReply(command: RoutineCommand, turn: DesktopTurn): Promise<string | undefined> {
    const missing = (name: string) => `Não há a rotina "${name}". Diga "minhas rotinas" para ver as salvas.`;
    switch (command.kind) {
      case "link": case "linkHelp": return this.linkCommand(command);
      case "links": {
        const names = (await this.store.aliasBook()).links ?? [];
        return names.length ? `Links do Spotify salvos: ${names.join(", ")}.` : `Nenhum link do Spotify salvo. ${linkHelp}`;
      }
      case "unlink":
        return await this.store.removeLink(command.name) ? `Apaguei o link "${bareName(command.name)}".` : `Não há link salvo com o nome "${bareName(command.name)}".`;
      case "list": {
        const all = await this.store.routines();
        return all.length ? `Suas rotinas: ${all.map(({ name, steps }) => `${name} (${steps.length} ${steps.length === 1 ? "passo" : "passos"})`).join(", ")}.`
          : "Nenhuma rotina salva. Diga, por exemplo: \"cria a rotina modo trabalho: abre o VS Code e abre o github\".";
      }
      case "show": {
        const routine = await this.store.routine(command.name);
        if (!routine) return missing(command.name);
        const aliases = routine.aliases.length ? ` Apelidos: ${routine.aliases.join(", ")}.` : "";
        return `Rotina "${routine.name}": ${stepsText(routine.steps)}.${aliases}`;
      }
      case "create": {
        const parsed = stepsOf(command.steps, await this.store.aliasBook());
        // A phrase the host cannot read goes to the model, which has pc_routine_save and the same checks.
        if ("reason" in parsed) return parsed.unknown ? undefined : parsed.reason;
        return this.draft(command.name, parsed.steps, turn, false);
      }
      case "add": {
        const routine = await this.store.routine(command.name);
        if (!routine) return missing(command.name);
        const parsed = stepsOf(splitSteps(command.step), await this.store.aliasBook());
        if ("reason" in parsed) return parsed.unknown ? undefined : parsed.reason;
        return this.draft(routine.name, parsed.steps, turn, true);
      }
      case "drop": {
        for (const { what, name } of command.splits) {
          const routine = await this.store.routine(name);
          if (!routine) continue;
          const found = matchingSteps(routine.steps, what, await this.store.aliasBook());
          if (!found.length) return `A rotina "${routine.name}" não tem esse passo. Ela faz: ${stepsText(routine.steps)}.`;
          if (found.length > 1) return `Mais de um passo combina com isso: ${found.map((index) => stepSummary(routine.steps[index]!)).join("; ")}. Diga qual.`;
          if (routine.steps.length === 1) return `Esse é o único passo. Para apagar tudo, diga "apaga a rotina ${routine.name}".`;
          const steps = routine.steps.filter((_, index) => index !== found[0]);
          if (await this.store.saveRoutine({ id: routine.id, name: routine.name, steps }) !== "saved") return missing(routine.name);
          return `Tirei "${stepSummary(routine.steps[found[0]!]!)}". Agora a rotina "${routine.name}" faz: ${stepsText(steps)}.`;
        }
        return undefined;
      }
      case "rename": {
        const routine = await this.store.routine(command.name);
        if (!routine) return missing(command.name);
        const to = plainName(command.to);
        if (!to || desktopCommand(to)) return "Esse nome não serve para uma rotina. Use palavras simples, como \"modo foco\".";
        const other = await this.store.routine(to);
        if (other && other.id !== routine.id) return `Já existe a rotina "${other.name}".`;
        await this.store.renameRoutine(routine.id, to);
        return `A rotina "${routine.name}" agora se chama "${to}".`;
      }
      case "nickname": {
        const routine = await this.store.routine(command.name);
        if (!routine) return missing(command.name);
        const alias = plainName(command.alias);
        if (!alias || desktopCommand(alias)) return "Esse apelido não serve para uma rotina.";
        const other = await this.store.routine(alias);
        if (other) return other.id === routine.id ? `A rotina "${routine.name}" já atende por "${alias}".` : `Já existe a rotina "${other.name}".`;
        if (routine.aliases.length >= 5) return "Uma rotina tem no máximo 5 apelidos.";
        await this.store.setRoutineAliases(routine.id, [...routine.aliases, alias]);
        return `Anotado: "${alias}" também roda a rotina "${routine.name}".`;
      }
      case "delete": {
        const routine = await this.store.routine(command.name);
        if (!routine) return missing(command.name);
        await this.store.ask(turn.sessionId, { kind: "delete", id: routine.id, name: routine.name });
        return `Confirma apagar a rotina "${routine.name}"? Não dá para desfazer. Diga "sim" em até ${desktopLimits.confirmMs / 1000} s.`;
      }
      case "run": {
        const routine = await this.store.routine(command.name);
        // "ativa o link", "roda o chrome": without a routine of that name, the other commands get their turn.
        return routine ? this.runRoutine(routine, turn) : command.explicit ? missing(command.name) : undefined;
      }
    }
  }

  /** Reads the routine back and waits for "sim". Nothing is stored before that. */
  private async draft(rawName: string, steps: RoutineStep[], turn: DesktopTurn, adding: boolean): Promise<string> {
    const name = plainName(rawName);
    if (!name || desktopCommand(name)) return "Esse nome não serve para uma rotina. Use palavras simples, como \"modo trabalho\".";
    const existing = await this.store.routine(name);
    if (adding && !existing) return `Não há a rotina "${name}".`;
    if (!adding && existing) return `Já existe a rotina "${existing.name}". Diga "adiciona … na rotina ${existing.name}" ou apague-a antes.`;
    const all = existing ? [...existing.steps, ...steps] : steps;
    if (all.length > desktopLimits.routineSteps) return `Uma rotina tem no máximo ${desktopLimits.routineSteps} passos.`;
    const title = existing?.name ?? name;
    await this.store.ask(turn.sessionId, { kind: "save", routine: { ...(existing ? { id: existing.id } : {}), name: title, steps: all } });
    const asks = all.filter((step) => { const checked = validateAction(step.action, step.params); return checked.ok && checked.risk === "confirma"; });
    return `Rotina "${title}": ${stepsText(all)}.` + (asks.length ? ` Ao rodar, vou pedir confirmação para ${asks.map(stepSummary).join(" e ")}.` : "") +
      ` Salvo assim? Diga "sim" em até ${desktopLimits.draftMs / 60_000} minutos.`;
  }

  /** The user's answer to a question of the host. */
  private async settle(question: Pending, yes: boolean, turn: DesktopTurn): Promise<string> {
    if (question.kind === "save") {
      const { routine } = question;
      if (!yes) return `Certo, não salvei a rotina "${routine.name}".`;
      const saved = await this.store.saveRoutine(routine);
      if (saved === "full") return `Já há ${desktopLimits.routines} rotinas. Apague alguma antes.`;
      if (saved === "taken") return `Já existe uma rotina "${routine.name}".`;
      return saved === "gone" ? `A rotina "${routine.name}" foi apagada enquanto isso.`
        : this.say(turn, `Rotina "${routine.name}" salva. Diga "roda a rotina ${routine.name}".`,
          { action: `salvar a rotina "${routine.name}"`, status: "feito", note: `ela roda quando o usuário disser "roda a rotina ${routine.name}"` });
    }
    if (question.kind === "delete") {
      if (!yes) return `Certo, a rotina "${question.name}" continua salva.`;
      return await this.store.deleteRoutine(question.id, question.name)
        ? this.say(turn, `Rotina "${question.name}" apagada.`, { action: `apagar a rotina "${question.name}"`, status: "feito" })
        : `A rotina "${question.name}" já não existia.`;
    }
    // The secretary answers its own questions before the message gets here (src/web/runtime.ts).
    if (question.kind === "secretary") return "Essa pergunta venceu. Peça de novo.";
    if (!yes) return `Parei a rotina "${question.name}" antes de ${stepSummary(question.steps[question.next]!)}.`;
    return this.runSteps(question, turn, true);
  }

  private async runRoutine(routine: Routine, turn: DesktopTurn): Promise<string> {
    await this.store.log("routine_run", { name: routine.name });
    return this.runSteps({ kind: "run", name: routine.name, steps: routine.steps, next: 0, done: 0, failed: [] }, turn, false);
  }

  /**
   * The steps in order. A failed one does not stop the others; a step that asks first stops here until "sim", and a
   * PC that does not answer ends the routine, with the unread step withdrawn so it cannot run later.
   */
  private async runSteps(state: Pending & { kind: "run" }, turn: DesktopTurn, confirmed: boolean): Promise<string> {
    const { name, steps } = state;
    const failed = [...state.failed];
    let done = state.done;
    let music = "";
    let playNote = false;
    // One device for the whole routine: the one the user speaks from or named, if it runs any step; the steps it
    // does not run are skipped and said, with the other device offered (docs/research/android-link.md, section 10).
    const skipped: string[] = [];
    let skippedOn: { device: Device; other?: Device | undefined } | undefined;
    const skippedText = () => skippedOn && skipped.length ? ` O ${skippedOn.device.name} não faz: ${skipped.join("; ")}.` +
      (skippedOn.other ? offer(skippedOn.other).replace("Se quiser no", "Para isso no") : "") : "";
    const report = (end = "") => `Rotina "${name}": ${done} de ${steps.length} ${steps.length === 1 ? "passo feito" : "passos feitos"}.` +
      (failed.length ? ` Falhou: ${failed.join("; ")}.` : "") + music + skippedText() + end;
    // The fact of the routine: counts, the failed steps in plain words, and why it stopped.
    const fact = (status: NarratedFact["status"], extra: Partial<NarratedFact> = {}): NarratedFact => ({
      action: `rodar a rotina "${name}"`, status, steps: { done, total: steps.length },
      ...(failed.length ? { reason: `falhou: ${failed.map((item) => plainReason(item)).join("; ")}` } : {}),
      ...(playNote || skipped.length ? { note: [playNote ? "a playlist abriu no Spotify; é só dar o play" : "",
        skipped.length && skippedOn ? `o ${placeWord(placeOf(skippedOn.device))} não faz: ${skipped.join("; ")}` +
          (skippedOn.other ? `; dá para pedir esses no ${placeWord(placeOf(skippedOn.other))}` : "") : ""].filter(Boolean).join("; ") } : {}), ...extra });
    const end = (text: string, status: NarratedFact["status"], extra: Partial<NarratedFact> = {}, ask?: NarratedQuestion) =>
      this.say(turn, text, fact(status, extra), ask);
    const aliases = await this.store.aliasBook();
    const specs = steps.map((step) => actionSpec(step.action)).filter((spec): spec is ActionSpec => !!spec);
    const chosen = await this.target((device) => specs.some((spec) => runsOn(spec, device)), turn, {}, `rodar a rotina "${name}"`);
    if ("reply" in chosen) {
      return chosen.fact ? end(report(" " + chosen.reply), chosen.fact.status, chosen.fact.target ? { target: chosen.fact.target } : {}) : report(" " + chosen.reply);
    }
    skippedOn = { device: chosen.device, other: chosen.other };
    const here: DesktopTurn = { ...turn, deviceId: chosen.device.id, place: placeOf(chosen.device) };
    for (let index = state.next; index < steps.length; index++) {
      const step = steps[index]!;
      const checked = validateAction(step.action, step.params);
      if (!checked.ok) { failed.push(`${step.action} (${checked.reason})`); continue; }
      const { spec } = checked;
      if (!runsOn(spec, chosen.device)) { skipped.push(stepSummary(step)); continue; }
      if (checked.risk === "confirma" && !(confirmed && index === state.next)) {
        await this.store.ask(turn.sessionId, { kind: "run", name, steps, next: index, done, failed });
        const action = actionWords(spec.name, checked.params, spec.summary(checked.params));
        return end(report(` Confirma ${stepSummary(step)}? ${confirmAnswer}`), "aguardando confirmação",
          { note: `o próximo passo, ${action}, espera a confirmação do usuário` }, questionFor(spec.name, checked.params, undefined, confirmAnswer));
      }
      const previous = steps[index - 1];
      if (previous && index > state.next && opens.test(previous.action) && actsOnWindow.test(step.action)) await this.sleep(this.settleMs);
      const params = await this.ready(spec, checked.params, aliases);
      if (!params) { failed.push(`${stepSummary(step)} (o link não está mais salvo)`); continue; }
      const choice = await this.target(spec, here, params);
      if ("reply" in choice) {
        return choice.fact ? end(report(" " + choice.reply), choice.fact.status, choice.fact.target ? { target: choice.fact.target } : {}) : report(" " + choice.reply);
      }
      const { device } = choice;
      const queued = await this.store.enqueue({ deviceId: device.id, name: spec.name, params, risk: checked.risk,
        sessionId: turn.sessionId, ...(turn.turnId ? { turnId: turn.turnId } : {}) });
      if ("refused" in queued) {
        const text = report(" " + this.refusal(queued.refused));
        return queued.refused === "paused" ? end(text, "pausado", { target: kindOf(device) }) : text;
      }
      if (!await this.wake(device)) {
        await this.store.withdraw(queued.id);
        return end(report(` Parei: não consegui avisar o ${device.name}.`), "offline", { target: kindOf(device) });
      }
      const final = await this.wait(queued, device);
      if (final.status === "failed") failed.push(`${stepSummary(step)} (${final.result?.detail ?? "erro desconhecido"})`);
      else if (final.status === "done" || final.status === "claimed" || (final.status === "queued" && !await this.store.withdraw(queued.id))) {
        done++;
        // The user still has to press play: "Abri a playlist foco, é só dar play."
        if (step.action === "spotify.play" && final.result) { music = " " + final.result.detail; playNote = true; }
      } else return end(report(` Parei: o ${device.name} não respondeu. Confira se o Void Link está ${device.platform === "android" ? "instalado e com internet" : "aberto"}.`), "offline", { target: kindOf(device) });
    }
    return end(report(), failed.length ? "falhou" : "feito");
  }

  /** Routines as tools, for phrases the host cannot read alone. Same rules: only what the user said, and "sim" to save. */
  private routineTools(turn: DesktopTurn, routines: readonly Routine[]): LoopTool[] {
    const refuse = async (name: string, reason: string, answer: string) => {
      await this.store.log("refused", { name, detail: reason });
      return answer;
    };
    const text = { type: "string" } as const;
    const object = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
    const read = (args: unknown, key: string, max: number) => {
      const value = (args as Record<string, unknown> | null)?.[key];
      if (typeof value !== "string" || !value.trim() || value.length > max) throw new ToolInputError(`Informe ${key}.`);
      return value.trim();
    };
    const known = routines.slice(0, 20).map(({ name }) => `"${name}"`).join(", ");
    return [{
      label: "Void Link", status: "Montando a rotina…",
      spec: {
        name: "pc_routine_save",
        description: "Monta uma rotina do PC que o usuário ditou neste turno, ou acrescenta passos a uma que já existe quando ele pede isso. " +
          "Não salva: lê de volta e pergunta; repasse a pergunta ao usuário inteira. Só os passos que ele disse, na ordem dele. " +
          "Cada passo é uma linha curta: \"abre o visual studio code\", \"abre github.com\", \"pesquisa lofi no youtube\", \"volume 30\", " +
          "\"toca foco\" (link salvo), \"busca jazz no spotify\", \"minimiza tudo\", \"liga a lanterna\", \"alarme às 7\".",
        parameters: object({ name: { ...text, description: "O nome que o usuário deu." }, steps: { ...text, description: "Um passo por linha." } }),
      },
      run: async (args) => {
        const name = read(args, "name", 60), lines = read(args, "steps", 1_500);
        if (turn.untrusted?.()) return refuse("routine.save", "conteúdo externo no turno", noExternal);
        const book = await this.store.aliasBook();
        const parsed = stepsOf(lines.split(/\n+/).flatMap((line) => splitSteps(line)), book);
        if ("reason" in parsed) throw new ToolInputError(parsed.reason);
        if (!routineSaid({ id: "", name, aliases: [], steps: [] }, turn.message) || unsaid(parsed.steps, turn.message, book).length) {
          return refuse("routine.save", "fora do pedido do usuário", onlyYourWords);
        }
        return this.draft(name, parsed.steps, turn, !!await this.store.routine(name) && asksToAdd(turn.message));
      },
    }, {
      label: "Void Link", status: "Rodando a rotina…",
      spec: {
        name: "pc_routine_run",
        description: "Roda uma rotina salva do PC, só quando o usuário pede isso pelo nome neste turno." + (known ? ` Rotinas: ${known}.` : " Nenhuma salva ainda."),
        parameters: object({ name: text }),
      },
      run: async (args) => {
        const name = read(args, "name", 60);
        if (turn.untrusted?.()) return refuse("routine.run", "conteúdo externo no turno", noExternal);
        const routine = await this.store.routine(name);
        if (!routine) return `Não há a rotina "${name.slice(0, 40)}".`;
        if (!routineSaid(routine, turn.message) || !asksToRun(turn.message)) return refuse("routine.run", "fora do pedido do usuário", onlyYourWords);
        let spoken: Spoken | undefined;
        return toolAnswer(await this.runRoutine(routine, { ...turn, report: (value) => { spoken = value; } }), spoken);
      },
    }];
  }

  /**
   * The tools this turn offers: none without a paired PC. The PC is an extra, so when its data cannot be read the
   * conversation goes on without it, and the log says why (a query of ours once failed every turn on Postgres).
   */
  async offeredTools(turn: DesktopTurn): Promise<LoopTool[]> {
    try { return await this.hasDevice() ? await this.tools(turn) : await this.spotifyTools(turn); }
    catch (error) {
      console.error(`VOID desktop: ações do PC indisponíveis neste turno: ${cause(error)}`);
      return [];
    }
  }

  /** The catalog as tools of the conversation model: one tool per action, with its validated parameters. */
  async tools(asked: DesktopTurn): Promise<LoopTool[]> {
    // What the clipboard holds was written by anyone: after it enters the turn, no other action may come from it.
    let tainted = false;
    const turn: DesktopTurn = { ...asked, untrusted: () => tainted || !!asked.untrusted?.() };
    const book = await this.store.aliasBook();
    const own = Object.entries(book.apps).slice(0, 20).map(([alias, target]) => `"${alias}" = ${target}`).join(", ");
    const links = (book.links ?? []).slice(0, 30).join(", ");
    const devices = await this.store.linkDevices();
    const phone = devices.some((device) => device.platform === "android");
    const pc = devices.some((device) => device.platform !== "android");
    // What some paired device runs: the PC never gets the phone's own actions, and a phone only what its app runs.
    const offered = catalog.filter((spec) => (pc && !androidOnly.has(spec.name)) || (phone && androidActions.has(spec.name)));
    const where = phone && pc
      ? "No aparelho do usuário (Void Link: o que ele nomear, \"no PC\" ou \"no celular\"; senão, aquele de onde ele fala): "
      : phone ? "No celular do usuário (Void Link): " : "No PC do usuário (Void Link): ";
    return [...this.routineTools(turn, await this.store.routines()), ...await this.spotifyTools(turn), ...offered.map((spec): LoopTool => ({
      label: "Void Link",
      status: "Falando com o PC…",
      spec: {
        name: "pc_" + spec.name.replace(/[^a-zA-Z0-9]/g, "_"),
        description: (phone && pc && !androidActions.has(spec.name) ? "No PC do usuário (Void Link): "
          : androidOnly.has(spec.name) ? "No celular do usuário (Void Link): " : where) + spec.description +
          (appActions.has(spec.name) && own ? ` Apelidos do usuário: ${own}.` : "") +
          (spec.name === "spotify.play" ? links ? ` Nomes salvos: ${links}.` : " Nenhum salvo ainda." : "") +
          (spec.name === "folder.open" && book.folders.length ? ` Pastas cadastradas: ${book.folders.join(", ")}.` : "") +
          (spec.privateResult ? " O conteúdo aparece direto na tela do usuário e você não o recebe: não diga nem invente o que ele copiou." : "") +
          " Use só quando o usuário pedir isso com as palavras dele neste turno." + toolResultHint,
        parameters: spec.parameters,
      },
      run: async (args) => {
        const checked = spec.validate(args);
        if (!checked.ok) throw new ToolInputError(checked.reason);
        let spoken: Spoken | undefined;
        const answer = await this.request(spec.name, checked.params, { ...turn, report: (value) => { spoken = value; } }, "model");
        if (spec.privateResult) tainted = true;
        return toolAnswer(answer, spoken);
      },
    }))];
  }
}

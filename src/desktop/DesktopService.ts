import type { LoopTool } from "../conversation/toolLoop.js";
import { ToolInputError } from "../conversation/toolLoop.js";
import { cause } from "../web/logCause.js";
import { type AliasBook, bareName } from "./aliases.js";
import { type ActionSpec, actionSpec, androidActions, androidOnly, catalog, groundedIn, runsOn, validateAction } from "./catalog.js";
import type { Device, DesktopStore, QueuedAction } from "./DesktopStore.js";
import { desktopLimits, type Pending, type Routine, type RoutineStep } from "./DesktopStore.js";
import { desktopCommand } from "./intents.js";
import type { Fcm } from "./fcm.js";
import type { Push } from "./push.js";
import { type Choice, chooseDevice, noPc, offer, type Place, placeOf, saidPlace } from "./targets.js";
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
  /** The kind of device the user is speaking from, as the browser told the server. */
  from?: Place | undefined;
  /** A device the message named ("no PC", "no celular"); set by the host, which takes those words out of `message`. */
  place?: Place | undefined;
  deviceId?: string | undefined;
}

export interface DesktopOptions {
  /** How long the turn waits for the Link to report back before answering. */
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
const onlyYourWords = "Só executo no PC o que você pediu com as suas palavras neste turno. Diga o que quer fazer.";
const linkHelp = "Para salvar, diga \"salva a playlist foco com o link …\" e cole o link completo (open.spotify.com/playlist/…). O link curto (spotify.link) não serve.";

/**
 * The DesktopAgent of the VOID: validates against the catalog, checks where the request came from, asks for
 * confirmation when the action needs it, queues it for the paired PC, wakes the Link and waits briefly for its report.
 */
export class DesktopService {
  private readonly waitMs: number;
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
    this.pollMs = options.pollMs ?? 250;
    this.settleMs = options.settleMs ?? 2_500;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  }

  /**
   * The device that runs this action for this turn (src/desktop/targets.ts), or the sentence that says why none
   * does: the wanted one is paused, or an Android device that cannot be woken. Nothing runs on the other by itself.
   */
  private async target(spec: ActionSpec | ((device: Device) => boolean), turn: DesktopTurn): Promise<Choice> {
    const devices = await this.store.devices();
    const said = turn.place || turn.deviceId ? turn : saidPlace(turn.message, devices);
    const choice = chooseDevice(spec, devices, { place: said.place, deviceId: said.deviceId, from: turn.from });
    if ("reply" in choice) return choice;
    const { device, other } = choice;
    if (device.linkPaused) return { reply: `O Void Link do ${device.name} está pausado.${offer(other)}` };
    if (device.platform === "android" && (!this.fcm.configured || !device.pushReady)) {
      return { reply: `O ${device.name} ainda não pode receber pedidos: o app Void Link não registrou o aviso do Firebase. Abra o app no celular.${offer(other)}` };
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

  async hasDevice(): Promise<boolean> { return (await this.store.devices()).length > 0; }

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
    const choice = await this.target(spec, turn);
    if ("reply" in choice) return choice.reply;
    const { device, other } = choice;
    const awaiting = checked.risk === "confirma";
    const queued = await this.store.enqueue({ deviceId: device.id, name: spec.name, params: queuedParams, risk: checked.risk,
      sessionId: turn.sessionId, ...(turn.turnId ? { turnId: turn.turnId } : {}), awaiting });
    if ("refused" in queued) return this.refusal(queued.refused);
    if (awaiting) {
      // One open question at a time: "sim" answers the last thing asked.
      await this.store.dropQuestion(turn.sessionId);
      return `Confirma ${spec.summary(queuedParams)} no ${device.name}? Diga "sim" em até ${desktopLimits.confirmMs / 1000} s.`;
    }
    return this.dispatch(queued, device, spec, other);
  }

  private refusal(reason: "paused" | "rate" | "unknown_device"): string {
    if (reason === "paused") return "O Void Link está pausado. Diga \"retomar Link\" para voltar.";
    if (reason === "rate") return "Muitas ações no PC em pouco tempo. Espere um minuto.";
    return noPc;
  }

  private async dispatch(queued: QueuedAction, device: Device, spec: ActionSpec, other?: Device): Promise<string> {
    if (!await this.wake(device)) {
      // Not run later by surprise: the action is withdrawn at once.
      await this.store.withdraw(queued.id);
      return `Não consegui avisar o ${device.name}. Confira a internet dele e abra o app Void Link.${offer(other)}`;
    }
    const final = await this.wait(queued);
    // The clipboard is read once by this turn and then wiped from the database.
    const read = spec.privateResult ? await this.store.takeResult(queued.id, true) ?? final : final;
    return this.outcome(read, device, spec, other);
  }

  private async wait(queued: QueuedAction): Promise<QueuedAction> {
    const until = Date.now() + this.waitMs;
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
    const said = saidPlace(asked.message, await this.store.devices());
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
    const command = desktopCommand(turn.message);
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
        return this.dispatch(answered, device, spec);
      }
      case "pause":
        await this.store.setPaused(true);
        return "Void Link pausado. Nenhuma ação vai para o PC até você dizer \"retomar Link\".";
      case "resume":
        await this.store.setPaused(false);
        return "Void Link retomado.";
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
      openOnPc: async () => {
        const spec = actionSpec("spotify.open");
        const onPc: DesktopTurn = { ...turn, place: "computer", deviceId: undefined };
        if (!spec || "reply" in await this.target(spec, onPc)) return false;
        await this.request("spotify.open", {}, onPc, "command");
        return true;
      } };
  }

  private async spotifyReply(turn: DesktopTurn): Promise<string | undefined> {
    const command = spotifyCommand(turn.message);
    const api = command && await this.spotifyOn();
    if (!command || !api) return undefined;
    // "toca foco" is the user's own saved link: the Void Link opens it, as before.
    if (command.kind === "play" && await this.store.link(command.query)) return undefined;
    if (!await forSpotify(api, command)) return undefined;
    await this.store.log("spotify", { name: command.kind });
    return runSpotify(this.spotifyRun(api, turn), command);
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
      return saved === "gone" ? `A rotina "${routine.name}" foi apagada enquanto isso.` : `Rotina "${routine.name}" salva. Diga "roda a rotina ${routine.name}".`;
    }
    if (question.kind === "delete") {
      if (!yes) return `Certo, a rotina "${question.name}" continua salva.`;
      return await this.store.deleteRoutine(question.id, question.name) ? `Rotina "${question.name}" apagada.` : `A rotina "${question.name}" já não existia.`;
    }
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
    const report = (end = "") => `Rotina "${name}": ${done} de ${steps.length} ${steps.length === 1 ? "passo feito" : "passos feitos"}.` +
      (failed.length ? ` Falhou: ${failed.join("; ")}.` : "") + music + end;
    const aliases = await this.store.aliasBook();
    // One device for the whole routine: the one the user speaks from or named, if it runs any step; the steps it
    // does not run are skipped and said, with the other device offered (docs/research/android-link.md, section 3).
    const specs = steps.map((step) => actionSpec(step.action)).filter((spec): spec is ActionSpec => !!spec);
    const chosen = await this.target((device) => specs.some((spec) => runsOn(spec, device)), turn);
    if ("reply" in chosen) return report(" " + chosen.reply);
    const { device, other } = chosen;
    const here: DesktopTurn = { ...turn, deviceId: device.id, place: placeOf(device) };
    const skipped: string[] = [];
    const reportAll = (end = "") => report((skipped.length ? ` O ${device.name} não faz: ${skipped.join("; ")}.` +
      (other && skipped.length ? offer(other).replace("Se quiser no", "Para isso no") : "") : "") + end);
    for (let index = state.next; index < steps.length; index++) {
      const step = steps[index]!;
      const checked = validateAction(step.action, step.params);
      if (!checked.ok) { failed.push(`${step.action} (${checked.reason})`); continue; }
      const { spec } = checked;
      if (!runsOn(spec, device)) { skipped.push(stepSummary(step)); continue; }
      if (checked.risk === "confirma" && !(confirmed && index === state.next)) {
        await this.store.ask(turn.sessionId, { kind: "run", name, steps, next: index, done, failed });
        return reportAll(` Confirma ${stepSummary(step)}? Diga "sim" em até ${desktopLimits.confirmMs / 1000} s.`);
      }
      const previous = steps[index - 1];
      if (previous && index > state.next && opens.test(previous.action) && actsOnWindow.test(step.action)) await this.sleep(this.settleMs);
      const params = await this.ready(spec, checked.params, aliases);
      if (!params) { failed.push(`${stepSummary(step)} (o link não está mais salvo)`); continue; }
      const choice = await this.target(spec, here);
      if ("reply" in choice) return reportAll(" " + choice.reply);
      const queued = await this.store.enqueue({ deviceId: device.id, name: spec.name, params, risk: checked.risk,
        sessionId: turn.sessionId, ...(turn.turnId ? { turnId: turn.turnId } : {}) });
      if ("refused" in queued) return reportAll(" " + this.refusal(queued.refused));
      if (!await this.wake(device)) {
        await this.store.withdraw(queued.id);
        return reportAll(` Parei: não consegui avisar o ${device.name}.`);
      }
      const final = await this.wait(queued);
      if (final.status === "failed") failed.push(`${stepSummary(step)} (${final.result?.detail ?? "erro desconhecido"})`);
      else if (final.status === "done" || final.status === "claimed" || (final.status === "queued" && !await this.store.withdraw(queued.id))) {
        done++;
        // The user still has to press play: "Abri a playlist foco, é só dar play."
        if (step.action === "spotify.play" && final.result) music = " " + final.result.detail;
      } else return reportAll(` Parei: o ${device.name} não respondeu. Confira se o Void Link está ${device.platform === "android" ? "instalado e com internet" : "aberto"}.`);
    }
    return reportAll();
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
        return this.runRoutine(routine, turn);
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
    const devices = await this.store.devices();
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
          " Use só quando o usuário pedir isso com as palavras dele neste turno.",
        parameters: spec.parameters,
      },
      run: async (args) => {
        const checked = spec.validate(args);
        if (!checked.ok) throw new ToolInputError(checked.reason);
        const answer = await this.request(spec.name, checked.params, turn, "model");
        if (spec.privateResult) tainted = true;
        return answer;
      },
    }))];
  }
}

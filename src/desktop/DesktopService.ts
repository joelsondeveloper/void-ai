import type { LoopTool } from "../conversation/toolLoop.js";
import { ToolInputError } from "../conversation/toolLoop.js";
import { cause } from "../web/logCause.js";
import { type AliasBook, bareName } from "./aliases.js";
import { type ActionSpec, actionSpec, catalog, groundedIn, validateAction } from "./catalog.js";
import type { Device, DesktopStore, QueuedAction } from "./DesktopStore.js";
import { desktopLimits } from "./DesktopStore.js";
import { desktopCommand } from "./intents.js";
import type { Push } from "./push.js";

/** What a desktop action needs to know about the turn that asks for it. */
export interface DesktopTurn {
  sessionId: string;
  turnId?: string | undefined;
  /** The user's own message of this turn: the only text an action may come from. */
  message: string;
  /** True once text from outside the user (research, a stored note) entered this turn. */
  untrusted?: () => boolean;
}

export interface DesktopOptions {
  /** How long the turn waits for the Link to report back before answering. */
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Actions that take an app name: the user's own alias is resolved here, before the Link sees it. */
const appActions = new Set(["app.open", "app.focus", "app.close"]);

/**
 * The DesktopAgent of the VOID: validates against the catalog, checks where the request came from, asks for
 * confirmation when the action needs it, queues it for the paired PC, wakes the Link and waits briefly for its report.
 */
export class DesktopService {
  private readonly waitMs: number;
  private readonly pollMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(readonly store: DesktopStore, readonly push: Push, options: DesktopOptions = {}) {
    this.waitMs = options.waitMs ?? desktopLimits.privateMs;
    this.pollMs = options.pollMs ?? 250;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  }

  /** The device that receives actions: the most recently seen one that can run this action. */
  private async target(capability: string): Promise<Device | undefined> {
    const devices = (await this.store.devices()).filter((device) => device.capabilities.includes(capability));
    return devices.sort((a, b) => (b.lastSeenAt ?? b.createdAt) - (a.lastSeenAt ?? a.createdAt))[0];
  }

  async hasDevice(): Promise<boolean> { return (await this.store.devices()).length > 0; }

  /** "aquele editor de código" → "editor de codigo"; an alias of the user's own → the app it names. */
  private resolveNames(spec: ActionSpec, params: Record<string, unknown>, aliases: AliasBook): Record<string, unknown> {
    if (!appActions.has(spec.name) || typeof params.name !== "string") return params;
    const bare = bareName(params.name);
    return { ...params, name: aliases.apps[bare] ?? (bare || params.name) };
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
        return "Não executo ações no PC a partir de conteúdo de pesquisa, de páginas ou da área de transferência. Peça a ação diretamente.";
      }
      const grounded = groundedIn(spec, checked.params, turn.message, aliases);
      const ok = grounded === "result" ? (await this.store.listedFileIds(turn.sessionId)).has(String(checked.params.id)) : grounded;
      if (!ok) {
        await this.store.log("refused", { name: spec.name, detail: "fora do pedido do usuário" });
        return "Só executo no PC o que você pediu com as suas palavras neste turno. Diga o que quer fazer.";
      }
    }
    const queuedParams = this.resolveNames(spec, checked.params, aliases);
    const device = await this.target(spec.capability);
    if (!device) return "Nenhum PC pareado. Diga \"pareia o PC\" para gerar um código.";
    const awaiting = checked.risk === "confirma";
    const queued = await this.store.enqueue({ deviceId: device.id, name: spec.name, params: queuedParams, risk: checked.risk,
      sessionId: turn.sessionId, ...(turn.turnId ? { turnId: turn.turnId } : {}), awaiting });
    if ("refused" in queued) return this.refusal(queued.refused);
    if (awaiting) {
      return `Confirma ${spec.summary(queuedParams)} no ${device.name}? Diga "sim" em até ${desktopLimits.confirmMs / 1000} s.`;
    }
    return this.dispatch(queued, device, spec);
  }

  private refusal(reason: "paused" | "rate" | "unknown_device"): string {
    if (reason === "paused") return "O Void Link está pausado. Diga \"retomar Link\" para voltar.";
    if (reason === "rate") return "Muitas ações no PC em pouco tempo. Espere um minuto.";
    return "Nenhum PC pareado. Diga \"pareia o PC\" para gerar um código.";
  }

  private async dispatch(queued: QueuedAction, device: Device, spec: ActionSpec): Promise<string> {
    await this.push.wake(device.channel);
    const final = await this.wait(queued);
    // The clipboard is read once by this turn and then wiped from the database.
    const read = spec.privateResult ? await this.store.takeResult(queued.id, true) ?? final : final;
    return this.outcome(read, device, spec);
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

  private outcome(action: QueuedAction, device: Device, spec: ActionSpec): string {
    switch (action.status) {
      case "done": return action.result?.detail || `Feito: ${spec.summary(action.params)}.`;
      case "failed": return `O ${device.name} não conseguiu ${spec.summary(action.params)}: ${action.result?.detail ?? "erro desconhecido"}.`;
      case "claimed": return `O ${device.name} recebeu o pedido e ainda está trabalhando nele (${spec.summary(action.params)}).`;
      case "refused": return `O ${device.name} recusou o pedido.`;
      default: return `O ${device.name} não respondeu. O pedido vale por ${desktopLimits.queueMs / 1000} s; confira se o Void Link está aberto.`;
    }
  }

  /** A plain command of the user, run before the model. Undefined: not a desktop command, or nothing to run it on. */
  async command(turn: DesktopTurn): Promise<string | undefined> {
    const command = desktopCommand(turn.message);
    if (!command) return undefined;
    if (command.kind === "pair") {
      const { code } = await this.store.createPairingCode();
      return `Código de pareamento: ${code.slice(0, 3)} ${code.slice(3)}. Vale por ${desktopLimits.pairingMs / 60_000} minutos e uma vez só. ` +
        "No PC, rode npm run link -- pair e digite o código.";
    }
    if (!await this.hasDevice()) return undefined;
    switch (command.kind) {
      case "answer": {
        // "sim" means something only while this session has a question pending; otherwise it is conversation.
        const pending = await this.store.pendingConfirmation(turn.sessionId);
        if (!pending) return undefined;
        const spec = actionSpec(pending.name);
        const answered = await this.store.answer(pending.id, command.yes);
        if (!answered || !spec) return "A confirmação venceu. Peça de novo.";
        if (!command.yes) return `Certo, não vou ${spec.summary(answered.params)}.`;
        const device = await this.store.device(answered.deviceId);
        if (!device) return "Esse PC não está mais pareado.";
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
      default:
        return this.request(command.name, command.params, turn, "command");
    }
  }

  /**
   * The tools this turn offers: none without a paired PC. The PC is an extra, so when its data cannot be read the
   * conversation goes on without it, and the log says why (a query of ours once failed every turn on Postgres).
   */
  async offeredTools(turn: DesktopTurn): Promise<LoopTool[]> {
    try { return await this.hasDevice() ? await this.tools(turn) : []; }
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
    return catalog.map((spec): LoopTool => ({
      label: "Void Link",
      status: "Falando com o PC…",
      spec: {
        name: "pc_" + spec.name.replace(/[^a-zA-Z0-9]/g, "_"),
        description: `No PC do usuário (Void Link): ${spec.description}` +
          (appActions.has(spec.name) && own ? ` Apelidos do usuário: ${own}.` : "") +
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
    }));
  }
}

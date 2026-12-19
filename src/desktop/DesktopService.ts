import type { LoopTool } from "../conversation/toolLoop.js";
import { ToolInputError } from "../conversation/toolLoop.js";
import { catalog, validateAction } from "./catalog.js";
import type { DesktopStore, Device, QueuedAction } from "./DesktopStore.js";
import { desktopLimits } from "./DesktopStore.js";
import { desktopCommand, grounded } from "./intents.js";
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

const describeTarget = (action: { name: string; params: Record<string, unknown> }) =>
  action.name === "web.open" ? String(action.params.url) : String(action.params.name ?? action.name);

/**
 * The DesktopAgent of the VOID: validates against the catalog, checks where the request came from, queues the action
 * for the paired PC, wakes the Link and waits briefly for its report.
 */
export class DesktopService {
  private readonly waitMs: number;
  private readonly pollMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(readonly store: DesktopStore, readonly push: Push, options: DesktopOptions = {}) {
    this.waitMs = options.waitMs ?? 8_000;
    this.pollMs = options.pollMs ?? 250;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
  }

  /** The device that receives actions: the most recently seen one that can run this action. */
  private async target(capability: string): Promise<Device | undefined> {
    const devices = (await this.store.devices()).filter((device) => device.capabilities.includes(capability));
    return devices.sort((a, b) => (b.lastSeenAt ?? b.createdAt) - (a.lastSeenAt ?? a.createdAt))[0];
  }

  async hasDevice(): Promise<boolean> { return (await this.store.devices()).length > 0; }

  /** Validates, queues, wakes and waits. Returns the sentence the VOID says. */
  async request(name: string, params: unknown, turn: DesktopTurn, origin: "command" | "model"): Promise<string> {
    const checked = validateAction(name, params);
    if (!checked.ok) {
      await this.store.log("refused", { name: String(name).slice(0, 40), detail: checked.reason });
      return "Não posso fazer isso no PC: " + checked.reason;
    }
    if (origin === "model") {
      if (turn.untrusted?.()) {
        await this.store.log("refused", { name: checked.spec.name, detail: "conteúdo externo no turno" });
        return "Não executo ações no PC a partir de conteúdo de pesquisa ou de páginas. Peça a ação diretamente.";
      }
      if (!grounded(checked.spec.name, checked.params, turn.message)) {
        await this.store.log("refused", { name: checked.spec.name, detail: "fora do pedido do usuário" });
        return "Só executo no PC o que você pediu com as suas palavras neste turno. Diga o que quer abrir.";
      }
    }
    if (checked.spec.risk === "confirma") {
      await this.store.log("refused", { name: checked.spec.name, detail: "confirmação ainda indisponível" });
      return "Essa ação precisa de confirmação, que ainda não está disponível.";
    }
    const device = await this.target(checked.spec.capability);
    if (!device) return "Nenhum PC pareado. Diga \"pareia o PC\" para gerar um código.";
    const queued = await this.store.enqueue({ deviceId: device.id, name: checked.spec.name, params: checked.params, risk: checked.spec.risk,
      sessionId: turn.sessionId, ...(turn.turnId ? { turnId: turn.turnId } : {}) });
    if ("refused" in queued) {
      if (queued.refused === "paused") return "O Void Link está pausado. Diga \"retomar Link\" para voltar.";
      if (queued.refused === "rate") return "Muitas ações no PC em pouco tempo. Espere um minuto.";
      return "Nenhum PC pareado. Diga \"pareia o PC\" para gerar um código.";
    }
    await this.push.wake(device.channel);
    return this.outcome(await this.wait(queued), device);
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

  private outcome(action: QueuedAction, device: Device): string {
    const target = describeTarget(action);
    switch (action.status) {
      case "done": return action.name === "web.open" ? `Abri ${target} no ${device.name}.` : `Abri ${action.result?.detail || target} no ${device.name}.`;
      case "failed": return `O ${device.name} não conseguiu: ${action.result?.detail ?? "erro desconhecido"}.`;
      case "claimed": return `O ${device.name} recebeu o pedido e ainda está abrindo ${target}.`;
      case "refused": return `O ${device.name} recusou o pedido.`;
      default: return `O ${device.name} não respondeu. O pedido vale por ${desktopLimits.queueMs / 1000} s; confira se o Void Link está aberto.`;
    }
  }

  /** A plain command of the user, run before the model. Undefined: not a desktop command, or nothing paired to run it. */
  async command(turn: DesktopTurn): Promise<string | undefined> {
    const command = desktopCommand(turn.message);
    if (!command) return undefined;
    if (command.kind === "pair") {
      const { code } = await this.store.createPairingCode();
      return `Código de pareamento: ${code.slice(0, 3)} ${code.slice(3)}. Vale por ${desktopLimits.pairingMs / 60_000} minutos e uma vez só. ` +
        "No PC, rode npm run link -- pair e digite o código.";
    }
    if (!await this.hasDevice()) return undefined;
    if (command.kind === "pause") {
      await this.store.setPaused(true);
      return "Void Link pausado. Nenhuma ação vai para o PC até você dizer \"retomar Link\".";
    }
    if (command.kind === "resume") {
      await this.store.setPaused(false);
      return "Void Link retomado.";
    }
    return this.request(command.name, command.params, turn, "command");
  }

  /** The catalog as tools of the conversation model: one tool per action, with its validated parameters. */
  tools(turn: DesktopTurn): LoopTool[] {
    return catalog.map((spec): LoopTool => ({
      label: "Void Link",
      status: "Falando com o PC…",
      spec: {
        name: "pc_" + spec.name.replace(/[^a-zA-Z0-9]/g, "_"),
        description: `No PC do usuário (Void Link): ${spec.description} Use só quando o usuário pedir isso com as palavras dele neste turno.`,
        parameters: spec.parameters,
      },
      run: async (args) => {
        const checked = spec.validate(args);
        if (!checked.ok) throw new ToolInputError(checked.reason);
        return this.request(spec.name, checked.params, turn, "model");
      },
    }));
  }
}

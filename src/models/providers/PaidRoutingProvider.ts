import { ExecutionError } from "../../types/failure.js";
import { currentGenerationTrace, type GenerationTrace } from "../generationTrace.js";
import type { PaidBudget, PaidRole } from "../paidBudget.js";
import type { PaidModelConfig } from "../paidModels.js";
import type { ModelProvider, ModelReasoning, ModelRequest, ModelResponse } from "../../types/model.js";

/**
 * Which paid role a call serves, from its trace and, where one trace covers two jobs, from the marker that opens its
 * system prompt: the dev specialist both answers and writes components, and the renderer both designs and reviews.
 * The conversation
 * ("decision"), every researcher call, the memory agent, the session summary, the dev answer, the renderer's design
 * and the component author are paid; the plan synthesis, the component review and anything else stay free
 * (docs/model-roles-eval.md).
 */
export function paidRole(trace: GenerationTrace | undefined, request?: Pick<ModelRequest, "messages">): PaidRole | undefined {
  if (!trace) return undefined;
  const opening = request?.messages[0]?.content ?? "";
  if (trace.agentId === undefined) {
    if (trace.role === "decision") return "orchestrator";
    if (trace.role === "memory") return "memory";
    if (trace.role === "summary") return "summary";
    if (trace.role === "narration") return "narration";
    return undefined;
  }
  if (trace.role !== "specialist") return undefined;
  if (trace.agentId === "research-agent") return "research";
  if (trace.agentId === "dev-agent") return opening.startsWith("VOID_UI_AUTHOR") ? "author" : "dev";
  if (trace.agentId === "agent-renderer" && opening.startsWith("VOID_UI_DESIGN")) return "renderer";
  return undefined;
}

/**
 * The reasoning each paid call asks for, as eval:roles measured it: off on the short capped calls, where thinking
 * would eat the whole output cap, and low on code. The conversation and the research keep the model's own default.
 */
const paidReasoning: Partial<Record<PaidRole, ModelReasoning>> = {
  memory: { effort: "none" }, summary: { effort: "none" }, renderer: { effort: "none" }, narration: { effort: "none" },
  dev: { effort: "low" }, author: { effort: "low" },
};

/** The narration of an action has no free reserve: the fixed sentence is its reserve. */
export const narrationUnavailable = "narration_unavailable";

/** No model may write the component: the renderer answers with a declarative display instead. */
export const authorUnavailable = "author_unavailable";

/**
 * Component authoring has no free reserve: the free models time out or write broken code (docs/model-roles-eval.md).
 * Wraps the free provider, so an author call that reaches it without a paid model is refused before any request.
 */
export function withoutFreeAuthor(inner: ModelProvider): ModelProvider {
  return { id: inner.id, async generate(request) {
    if (!request.paid && paidRole(currentGenerationTrace(), request) === "author") {
      throw new ExecutionError({ category: "api", code: authorUnavailable, retryable: false, provider: inner.id,
        message: "O modelo que escreve componentes não está disponível agora." });
    }
    return inner.generate(request);
  } };
}

/** The roles whose turn the user is waiting on: only they take the quota notice. */
const announcing: ReadonlySet<PaidRole> = new Set<PaidRole>(["orchestrator", "research"]);

/**
 * Puts a paid model on the configured roles while the budget allows, and the free request
 * otherwise. Governance and routes keep seeing the free model, so their free-only checks stay as they are; the paid
 * model comes only from the allowlist in the config. A paid call that fails retries the same request on the free
 * route (and its free fallbacks): the user always gets an answer.
 */
export class PaidRoutingProvider implements ModelProvider {
  readonly id: string;

  constructor(private readonly inner: ModelProvider, private readonly budget: PaidBudget, private readonly config: PaidModelConfig,
    /** The once-per-window notice ("Cota paga da sessão esgotada; …"), for the turn that hit the limit. */
    private readonly onNotice: (text: string, trace: GenerationTrace) => void = () => {}) {
    this.id = inner.id;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const trace = currentGenerationTrace();
    const role = paidRole(trace, request);
    const model = role ? this.config.models[role] : undefined;
    if (!role || !model || !trace) return this.inner.generate(request);
    // The spoken answer to an action has a fixed sentence to fall back on: once the quota is out, or the paid call
    // fails, it says that sentence instead of waiting on a free model.
    const paidOnly = role === "narration";
    const refuse = () => new ExecutionError({ category: "api", code: narrationUnavailable, retryable: false, provider: this.inner.id,
      message: "A fala das ações usa a frase fixa agora." });
    let decision: Awaited<ReturnType<PaidBudget["allow"]>>;
    try { decision = await this.budget.allow({ silent: !announcing.has(role) }); }
    catch { if (paidOnly) throw refuse(); return this.inner.generate(request); }
    if (!decision.allowed) {
      if (paidOnly) throw refuse();
      if (decision.notice) { try { this.onNotice(decision.notice, trace); } catch { /* The notice never breaks the turn. */ } }
      return this.inner.generate(request);
    }
    const { fallbackModels: _free, reasoning: _reasoning, ...rest } = request;
    const reasoning = paidReasoning[role];
    try {
      // No free fallbacks inside the paid call and no reasoning settings measured for the free routes.
      return await this.inner.generate({ ...rest, model, ...(reasoning ? { reasoning } : {}), paid: { role, maxPrice: this.config.maxPrice } });
    } catch (error) {
      request.signal?.throwIfAborted();
      if (paidOnly) throw error;
      // Partial text of the failed paid call is discarded before the free answer streams.
      request.onText?.("");
      return this.inner.generate(request);
    }
  }
}

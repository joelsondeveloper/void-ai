import { ExecutionError } from "../../types/failure.js";
import { currentGenerationTrace, type GenerationTrace } from "../generationTrace.js";
import type { PaidBudget, PaidRole } from "../paidBudget.js";
import { priceCap, type PaidModelConfig } from "../paidModels.js";
import type { ModelProvider, ModelReasoning, ModelRequest, ModelResponse } from "../../types/model.js";

/**
 * Which paid role a call serves, from its trace and, where one trace covers two jobs, from the marker that opens its
 * system prompt: the dev specialist both answers and writes components, and the renderer both designs and reviews.
 * The conversation ("decision", split in free conversation and requests), every researcher call, the memory agent, the
 * session summary, the dev answer, the renderer's design and the component author are paid; the plan synthesis, the component review and anything else stay free
 * (docs/model-roles-eval.md).
 */
export function paidRole(trace: GenerationTrace | undefined, request?: Pick<ModelRequest, "messages">): PaidRole | undefined {
  if (!trace) return undefined;
  const opening = request?.messages[0]?.content ?? "";
  if (trace.agentId === undefined) {
    if (trace.role === "decision") return trace.talk ? "conversation" : "orchestrator";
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
 * would eat the whole output cap, and low on code. Off on the free conversation too: Haiku 5.5 scored the same without
 * it and says the first word in about half the time (docs/conversation-model-eval.md). Requests and research keep the
 * model's own default.
 */
const paidReasoning: Partial<Record<PaidRole, ModelReasoning>> = {
  conversation: { effort: "none" }, memory: { effort: "none" }, summary: { effort: "none" }, renderer: { effort: "none" }, narration: { effort: "none" },
  dev: { effort: "low" }, author: { effort: "low" },
};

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

/**
 * Puts a paid model on the configured roles while the budget allows, and the free request
 * otherwise. Governance and routes keep seeing the free model, so their free-only checks stay as they are; the paid
 * model comes only from the allowlist in the config. A paid call that fails retries the same request on the free
 * route (and its free fallbacks): the user always gets an answer.
 */
export class PaidRoutingProvider implements ModelProvider {
  readonly id: string;

  constructor(private readonly inner: ModelProvider, private readonly budget: Pick<PaidBudget, "allow">, private readonly config: PaidModelConfig) {
    this.id = inner.id;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const role = paidRole(currentGenerationTrace(), request);
    const standard = role && this.config.models[role];
    if (!role || !standard) return this.inner.generate(request);
    // Out of quota (or the quota cannot be read), everything goes to the free models, the narration included: it has
    // its own short deadline and a fixed sentence behind it (src/desktop/narration.ts).
    const decision = await this.budget.allow().catch(() => undefined);
    if (!decision?.allowed) return this.inner.generate(request);
    const model = role === "conversation" && decision.strong && this.config.strong || standard;
    const { fallbackModels: _free, reasoning: _reasoning, ...rest } = request;
    const reasoning = this.config.reasoning?.[role] ?? paidReasoning[role];
    try {
      // No free fallbacks inside the paid call and no reasoning settings measured for the free routes.
      return await this.inner.generate({ ...rest, model, ...(reasoning ? { reasoning } : {}), paid: { role, maxPrice: priceCap(this.config, model) } });
    } catch (error) {
      request.signal?.throwIfAborted();
      // The spoken answer to an action has no time left for a second model.
      if (role === "narration") throw error;
      // Partial text of the failed paid call is discarded before the free answer streams.
      request.onText?.("");
      return this.inner.generate(request);
    }
  }
}

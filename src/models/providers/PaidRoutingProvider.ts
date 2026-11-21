import { currentGenerationTrace, type GenerationTrace } from "../generationTrace.js";
import type { PaidBudget, PaidRole } from "../paidBudget.js";
import type { PaidModelConfig } from "../paidModels.js";
import type { ModelProvider, ModelRequest, ModelResponse } from "../../types/model.js";

/**
 * Which paid role a call serves, from its trace. Only two: the orchestrator's own calls (role "decision", the reply
 * the user reads) and the research synthesis (marked by the researcher). The memory agent, session summaries,
 * specialists and every other call stay free.
 */
export function paidRole(trace: GenerationTrace | undefined): PaidRole | undefined {
  if (!trace) return undefined;
  if (trace.role === "decision" && !trace.agentId) return "orchestrator";
  if (trace.purpose === "research-synthesis") return "research-synthesis";
  return undefined;
}

/**
 * Puts a paid model on the orchestrator and the research synthesis while the budget allows, and the free request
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
    const role = paidRole(trace);
    const model = role ? this.config.models[role] : undefined;
    if (!role || !model || !trace) return this.inner.generate(request);
    let decision: Awaited<ReturnType<PaidBudget["allow"]>>;
    try { decision = await this.budget.allow(); }
    catch { return this.inner.generate(request); }
    if (!decision.allowed) {
      if (decision.notice) { try { this.onNotice(decision.notice, trace); } catch { /* The notice never breaks the turn. */ } }
      return this.inner.generate(request);
    }
    const { fallbackModels: _free, reasoning: _reasoning, ...rest } = request;
    try {
      // No free fallbacks inside the paid call and no reasoning settings measured for the free routes.
      return await this.inner.generate({ ...rest, model, paid: { role, maxPrice: this.config.maxPrice } });
    } catch (error) {
      request.signal?.throwIfAborted();
      // Partial text of the failed paid call is discarded before the free answer streams.
      request.onText?.("");
      return this.inner.generate(request);
    }
  }
}

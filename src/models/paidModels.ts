import type { ModelReasoning } from "../types/model.js";
import { defaultCaps, maxCapUsd, type PaidRole } from "./paidBudget.js";

/**
 * The paid models VOID may ever call. Nothing outside this list is paid for: no setting, route or fallback can pick
 * another one. VOID_PAID_MODELS can narrow it (comma list), never widen it.
 */
export const paidModelAllowlist: readonly string[] = ["openai/gpt-6-luna", "deepseek/deepseek-v4.1-flash",
  "anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.5"];

/** The conversation model the user may turn on by hand in the panel (Avançado): 17 times the cost of the default. */
export const strongConversationModel = "anthropic/claude-sonnet-5.5";
const strongPrice = { prompt: 2, completion: 10 };

/**
 * Default paid model per role, chosen by the paid comparison of 2026-11-21 (docs/orchestrator-model-eval.md and
 * docs/research-model-eval.md): GPT-6 Luna on the orchestrator (best score per cent), DeepSeek V4.1 Flash on the
 * whole research (the only 100, no invented URL). The other roles went to GPT-6 Luna after `npm run eval:roles` of
 * 2026-12-04 (docs/model-roles-eval.md). The free conversation is Claude Haiku 5.5, the owner's choice after
 * `npm run eval:conversation` of 2026-12-24 (docs/conversation-model-eval.md). The free routes stay as the fallback of every paid role.
 */
export const defaultPaidModels: Partial<Record<PaidRole, string>> = {
  conversation: "anthropic/claude-haiku-5.5",
  orchestrator: "openai/gpt-6-luna",
  research: "deepseek/deepseek-v4.1-flash",
  memory: "openai/gpt-6-luna",
  summary: "openai/gpt-6-luna",
  dev: "openai/gpt-6-luna",
  renderer: "openai/gpt-6-luna",
  author: "openai/gpt-6-luna",
};

/** The roles beside the conversation and the research, each with its own VOID_PAID_<ROLE>_MODEL. */
const supportRoles = ["memory", "summary", "dev", "renderer", "author"] as const;

export interface PaidModelConfig {
  models: Partial<Record<PaidRole, string>>;
  /** USD per million tokens: the most the provider may charge (OpenRouter provider.max_price). */
  maxPrice: { prompt: number; completion: number };
  /** A model that costs more than maxPrice has its own ceiling here. */
  prices?: Readonly<Record<string, { prompt: number; completion: number }>>;
  /** Reasoning asked of a role, over the measured one of PaidRoutingProvider (evals). */
  reasoning?: Partial<Record<PaidRole, ModelReasoning>>;
  /** Takes the free conversation while the user keeps its switch on (PaidSettings.strong). */
  strong?: string;
  monthlyCreditUsd: number;
  /** The caps while the panel has saved none (src/models/paidBudget.ts). */
  sessionUsd?: number;
  weekUsd?: number;
}

/** The most a model may charge per million tokens. */
export const priceCap = (config: Pick<PaidModelConfig, "maxPrice" | "prices">, model: string) => config.prices?.[model] ?? config.maxPrice;

const positive = (value: string | undefined, fallback: number) => {
  const number = value === undefined || !value.trim() ? fallback : Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

/**
 * The paid routing from the environment, or undefined when it is off (VOID_PAID=off, or no model chosen).
 * VOID_PAID_ORCHESTRATOR_MODEL and VOID_PAID_RESEARCH_MODEL pick per role (without a default for research, it
 * follows the orchestrator's). A model outside the allowlist is a configuration error, never a silent paid call.
 *
 * VOID_PAID_MEMORY_MODEL, _SUMMARY_, _DEV_, _RENDERER_ and _AUTHOR_ pick the other roles; "off" keeps one free.
 * Their default is simply left out when VOID_PAID_MODELS narrows it away.
 */
export function paidModelConfig(env: NodeJS.ProcessEnv, allowlist: readonly string[] = paidModelAllowlist,
  defaults: Partial<Record<PaidRole, string>> = defaultPaidModels): PaidModelConfig | undefined {
  if (env.VOID_PAID?.trim().toLowerCase() === "off") return undefined;
  const narrowed = env.VOID_PAID_MODELS?.trim()
    ? env.VOID_PAID_MODELS.split(",").map((id) => id.trim()).filter((id) => allowlist.includes(id)) : [...allowlist];
  const orchestrator = env.VOID_PAID_ORCHESTRATOR_MODEL?.trim() || defaults.orchestrator;
  const research = env.VOID_PAID_RESEARCH_MODEL?.trim() || defaults["research"] || orchestrator;
  const models: Partial<Record<PaidRole, string>> = {};
  for (const [role, model] of [["orchestrator", orchestrator], ["research", research]] as const) {
    if (!model) continue;
    if (!narrowed.includes(model)) throw new Error(`O modelo pago de ${role} não está na allowlist (src/models/paidModels.ts / VOID_PAID_MODELS).`);
    models[role] = model;
  }
  // Free conversation: its own model (VOID_PAID_CONVERSATION_MODEL), or the orchestrator's when the list was narrowed
  // without the default. "off" keeps it free.
  const talk = env.VOID_PAID_CONVERSATION_MODEL?.trim() || (defaults.conversation && narrowed.includes(defaults.conversation) ? defaults.conversation : undefined);
  if (talk && talk.toLowerCase() !== "off") {
    if (!narrowed.includes(talk)) throw new Error("O modelo pago de conversation não está na allowlist (src/models/paidModels.ts / VOID_PAID_MODELS).");
    models.conversation = talk;
  } else if (!talk && models.orchestrator) models.conversation = models.orchestrator;
  // The spoken answer to an action uses the orchestrator's model (VOID_PAID_NARRATION_MODEL may pick another, or "off").
  const narration = env.VOID_PAID_NARRATION_MODEL?.trim();
  if (narration && narration.toLowerCase() !== "off") {
    if (!narrowed.includes(narration)) throw new Error("O modelo pago de narration não está na allowlist (src/models/paidModels.ts / VOID_PAID_MODELS).");
    models.narration = narration;
  } else if (!narration && models.orchestrator) models.narration = models.orchestrator;
  for (const role of supportRoles) {
    const chosen = env[`VOID_PAID_${role.toUpperCase()}_MODEL`]?.trim();
    if (chosen?.toLowerCase() === "off") continue;
    if (chosen) {
      if (!narrowed.includes(chosen)) throw new Error(`O modelo pago de ${role} não está na allowlist (src/models/paidModels.ts / VOID_PAID_MODELS).`);
      models[role] = chosen;
    } else if (defaults[role] && narrowed.includes(defaults[role])) models[role] = defaults[role];
  }
  if (!Object.keys(models).length) return undefined;
  const strong = models.conversation && narrowed.includes(strongConversationModel) && models.conversation !== strongConversationModel;
  return { models, ...(strong ? { strong: strongConversationModel } : {}), prices: { [strongConversationModel]: strongPrice },
    maxPrice: { prompt: positive(env.VOID_PAID_MAX_PROMPT_PRICE, 0.5), completion: positive(env.VOID_PAID_MAX_COMPLETION_PRICE, 4) },
    monthlyCreditUsd: positive(env.VOID_MONTHLY_CREDIT_USD, 10),
    sessionUsd: Math.min(maxCapUsd, positive(env.VOID_PAID_SESSION_USD, defaultCaps.sessionUsd)),
    weekUsd: Math.min(maxCapUsd, positive(env.VOID_PAID_WEEK_USD, defaultCaps.weekUsd)) };
}

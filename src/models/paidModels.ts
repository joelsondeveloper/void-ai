import type { PaidRole } from "./paidBudget.js";

/**
 * The paid models VOID may ever call. Nothing outside this list is paid for: no setting, route or fallback can pick
 * another one. VOID_PAID_MODELS can narrow it (comma list), never widen it.
 */
export const paidModelAllowlist: readonly string[] = [];

/** Default paid model per role. Empty until a model is chosen by the paid comparison (docs/paid-model-eval.md). */
export const defaultPaidModels: Partial<Record<PaidRole, string>> = {};

export interface PaidModelConfig {
  models: Partial<Record<PaidRole, string>>;
  /** USD per million tokens: the most the provider may charge (OpenRouter provider.max_price). */
  maxPrice: { prompt: number; completion: number };
  monthlyCreditUsd: number;
  sessionShare: number;
}

const positive = (value: string | undefined, fallback: number) => {
  const number = value === undefined || !value.trim() ? fallback : Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

/** VOID_SESSION_SHARE accepts a fraction ("1/6") or a decimal ("0.2"). */
export function share(value: string | undefined): number {
  const match = value?.trim().match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  const number = match ? Number(match[1]) / Number(match[2]) : value?.trim() ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 && number <= 1 ? number : 1 / 6;
}

/**
 * The paid routing from the environment, or undefined when it is off (VOID_PAID=off, or no model chosen).
 * VOID_PAID_ORCHESTRATOR_MODEL and VOID_PAID_RESEARCH_MODEL pick per role (the research one defaults to the
 * orchestrator's). A model outside the allowlist is a configuration error, never a silent paid call.
 */
export function paidModelConfig(env: NodeJS.ProcessEnv, allowlist: readonly string[] = paidModelAllowlist,
  defaults: Partial<Record<PaidRole, string>> = defaultPaidModels): PaidModelConfig | undefined {
  if (env.VOID_PAID?.trim().toLowerCase() === "off") return undefined;
  const narrowed = env.VOID_PAID_MODELS?.trim()
    ? env.VOID_PAID_MODELS.split(",").map((id) => id.trim()).filter((id) => allowlist.includes(id)) : [...allowlist];
  const orchestrator = env.VOID_PAID_ORCHESTRATOR_MODEL?.trim() || defaults.orchestrator;
  const research = env.VOID_PAID_RESEARCH_MODEL?.trim() || defaults["research-synthesis"] || orchestrator;
  const models: Partial<Record<PaidRole, string>> = {};
  for (const [role, model] of [["orchestrator", orchestrator], ["research-synthesis", research]] as const) {
    if (!model) continue;
    if (!narrowed.includes(model)) throw new Error(`O modelo pago de ${role} não está na allowlist (src/models/paidModels.ts / VOID_PAID_MODELS).`);
    models[role] = model;
  }
  if (!models.orchestrator && !models["research-synthesis"]) return undefined;
  return { models,
    maxPrice: { prompt: positive(env.VOID_PAID_MAX_PROMPT_PRICE, 0.5), completion: positive(env.VOID_PAID_MAX_COMPLETION_PRICE, 4) },
    monthlyCreditUsd: positive(env.VOID_MONTHLY_CREDIT_USD, 10), sessionShare: share(env.VOID_SESSION_SHARE) };
}

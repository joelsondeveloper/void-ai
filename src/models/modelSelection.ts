import type { ExplicitEffort } from "../governance/effort.js";
import { isFreeOpenRouterRoute } from "./costAuthorization.js";
import { isModelReasoning } from "./reasoning.js";
import type { ModelRoute, ModelRoutes } from "../types/model.js";

export const freeModelIds = {
  superVl: "nvidia/nemotron-3.5-super-vl:free",
  gemma: "google/gemma-4-26b-a4b-it:free",
  lightning: "nvidia/nemotron-3.5-lightning:free",
  dots: "dots-studio/dots-3-note-preview:free",
  ultra: "nvidia/nemotron-3-ultra-550b-a55b:free",
  north: "cohere/north-mini-code:free",
  particle: "particle-ai/particle-1:free",
} as const;

/**
 * Tried in order when a route's own model fails before answering (catalog, reasoning or tools check, transport,
 * 404, 5xx). The order follows docs/orchestrator-model-eval.md: second and third place after the conversation
 * default, then Dots, which accepts response_format, for the JSON coordinator. Each one passes the same free-price,
 * tools and format checks as a primary route, and a route never falls back to itself.
 */
export const freeFallbackModels = [freeModelIds.particle, freeModelIds.superVl, freeModelIds.dots] as const;

/**
 * The researcher's default and its own fallbacks, in the order `npm run eval:research` ranked them
 * (docs/research-model-eval.md). They go on each research request (ModelRequest.fallbackModels): the provider-wide
 * list never applies to a capped request, and the researcher always caps its output.
 */
export const researchModel = freeModelIds.superVl;
export const researchFallbackModels = [freeModelIds.ultra, freeModelIds.particle] as const;

type AgentRouteDefinition = { id: string; model?: { configKey: string; fallback: string } };

// Defaults for standalone callers that do not supply a channel registry.
const standaloneAgents = [
  { id: "dev-agent", model: { configKey: "DEV", fallback: freeModelIds.particle } },
  { id: "research-agent", model: { configKey: "RESEARCH", fallback: researchModel } },
];

export function isModelLabel(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_.:-]+(?:\/[a-z0-9_.:-]+)?$/i.test(value) && value.length <= 160;
}

function isRoute(value: unknown): value is ModelRoute {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const route = value as Record<string, unknown>;
  return Object.keys(route).every((key) => ["providerId", "model", "maxOutputTokens", "temperature", "reasoning"].includes(key)) &&
    isModelLabel(route.providerId) && isModelLabel(route.model) &&
    (route.maxOutputTokens === undefined || (typeof route.maxOutputTokens === "number" &&
      Number.isSafeInteger(route.maxOutputTokens) && route.maxOutputTokens > 0)) &&
    (route.temperature === undefined || (typeof route.temperature === "number" &&
      Number.isFinite(route.temperature) && route.temperature >= 0 && route.temperature <= 2)) &&
    (route.reasoning === undefined || isModelReasoning(route.reasoning, route.maxOutputTokens));
}

export function isModelRoutes(value: unknown): value is ModelRoutes {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const routes = value as Record<string, unknown>;
  return isRoute(routes.decision) && isRoute(routes.synthesis) &&
    Object.entries(routes).every(([key, value]) => isModelLabel(key) && isRoute(value));
}

export function selectOpenRouterRoutes(effort: ExplicitEffort, env: NodeJS.ProcessEnv, agents: readonly AgentRouteDefinition[] = standaloneAgents): ModelRoutes {
  if (!["low", "medium", "high", "max"].includes(effort)) throw new Error("Nível de esforço inválido.");
  const route = (role: string, fallback: string): ModelRoute => {
    const config = (field: string) => env[`VOID_${role}_${field}_${effort.toUpperCase()}`] ??
      env[`VOID_${role}_${field}`];
    const model = config("MODEL")?.trim() ?? fallback;
    const configuredOutput = config("MAX_OUTPUT_TOKENS");
    const maxOutputTokens = configuredOutput === undefined ? undefined : Number(configuredOutput);
    const reasoningMax = config("REASONING_MAX_TOKENS");
    const suppressReasoning = model === freeModelIds.ultra && role === "SYNTHESIS" && effort === "medium";
    const requestedEffort = config("REASONING_EFFORT");
    // Ultra as the conversation model was measured with reasoning off, which the catalog lists as optional for it.
    // The researcher's chain was measured the same way (docs/research-model-eval.md).
    const quickStructuredRoute = ((role === "MAIN" || role === "SYNTHESIS" || role === "MEMORY") &&
      (model === freeModelIds.superVl || ((role === "MAIN" || role === "MEMORY") && model === freeModelIds.ultra) ||
        ((effort === "low" || effort === "medium") && (model === freeModelIds.dots || model === freeModelIds.lightning)))) ||
      (role === "RESEARCH" && (model === researchModel || researchFallbackModels.some((id) => id === model)));
    const disableReasoning = quickStructuredRoute && requestedEffort === undefined && reasoningMax === undefined;
    const reasoningEffort = requestedEffort ??
      (suppressReasoning && reasoningMax === undefined ? "none" : undefined);
    const reasoningExclude = config("REASONING_EXCLUDE");
    const reasoning = {
      ...(disableReasoning ? { enabled: false } : {}),
      ...(reasoningEffort === undefined || reasoningEffort === "default" ? {} : { effort: reasoningEffort }),
      ...(reasoningMax === undefined ? {} : { maxTokens: Number(reasoningMax) }),
      ...(reasoningExclude === undefined ? {} : { exclude: reasoningExclude === "true" ? true
        : reasoningExclude === "false" ? false : reasoningExclude }),
    };
    const value = { providerId: "openrouter", model,
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      ...(Object.keys(reasoning).length === 0 ? {} : { reasoning }) };
    if (Object.keys(reasoning).length > 0 && !isModelReasoning(reasoning, maxOutputTokens)) {
      throw new Error(`Configuração de raciocínio inválida para VOID_${role}.`);
    }
    if (!isRoute(value)) throw new Error(`VOID_${role}_MAX_OUTPUT_TOKENS deve ser um inteiro positivo.`);
    return value;
  };
  const decision = route("MAIN", freeModelIds.superVl);
  return {
    decision,
    // The tool-calling conversation has its own default, chosen by measurement (docs/orchestrator-model-eval.md):
    // Ultra had the best weighted score of `npm run eval:orchestrator` over 14 free models. It stays out of
    // `decision` because it does not accept response_format and failed the JSON coordinator. VOID_MAIN_MODEL
    // overrides both.
    conversation: route("MAIN", freeModelIds.ultra),
    // The memory agent's short call after each turn. VOID_MEMORY_MODEL overrides it; by default it follows the
    // conversation model that measured best.
    memory: route("MEMORY", freeModelIds.ultra),
    synthesis: route("SYNTHESIS", freeModelIds.superVl),
    ...Object.fromEntries(agents.flatMap(({ id, model }) => model
      ? [[id, route(model.configKey, model.fallback)]] : [])),
  };
}

export function liveModelRoutes(effort: ExplicitEffort, env: NodeJS.ProcessEnv = process.env, agents?: readonly AgentRouteDefinition[]): ModelRoutes {
  const routes = selectOpenRouterRoutes(effort, env, agents);
  for (const [role, route] of Object.entries(routes)) {
    if (!isFreeOpenRouterRoute(route.model)) {
      throw new Error(`A rota ${role} deve selecionar openrouter/free ou um modelo :free.`);
    }
  }
  return routes;
}

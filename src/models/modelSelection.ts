import type { ExplicitEffort } from "../governance/effort.js";
import { isFreeOpenRouterRoute } from "./costAuthorization.js";
import { isModelReasoning } from "./reasoning.js";
import type { ModelRoute, ModelRoutes } from "../types/model.js";

/**
 * Free ids the code and the evals name. Particle, Dots and North left the free catalog and stay only as records of past
 * measurements; on 2026-12-19 NVIDIA refused every call to the free Ultra ("DEGRADED function", http 400).
 */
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
 * 404, 5xx, or a 400 from its provider). The order follows docs/model-roles-eval.md ("Reservas gratuitas"): the two
 * that answer, then Ultra, which measured best and serves again the day NVIDIA brings it back. Each one passes the same free-price,
 * tools and format checks as a primary route, and a route never falls back to itself.
 */
export const freeFallbackModels = [freeModelIds.superVl, freeModelIds.lightning, freeModelIds.ultra] as const;

/**
 * The researcher's default and its own fallbacks, from `npm run eval:research`
 * (docs/research-model-eval.md): the best one that answers, then Ultra for the day it is back. They go on each research request (ModelRequest.fallbackModels): the provider-wide
 * list never applies to a capped request, and the researcher always caps its output.
 */
export const researchModel = freeModelIds.superVl;
export const researchFallbackModels = [freeModelIds.lightning, freeModelIds.ultra] as const;

/**
 * The memory agent's reserves: without Lightning, which kept "o usuário é administrador" from an e-mail the user had
 * pasted (docs/model-roles-eval.md). When none answers, the turn keeps nothing.
 */
export const memoryFallbackModels = [freeModelIds.superVl, freeModelIds.ultra] as const;

/**
 * The fallbacks a short capped call names on its own request (memory, session summary, JSON agents): the
 * provider-wide list never applies to a capped request. Only OpenRouter reads them.
 */
export function cappedFallbacks(route: { providerId: string; model: string },
  models: readonly string[] = freeFallbackModels): { fallbackModels?: readonly string[] } {
  return route.providerId === "openrouter" ? { fallbackModels: models.filter((model) => model !== route.model) } : {};
}

type AgentRouteDefinition = { id: string; model?: { configKey: string; fallback: string } };

// Defaults for standalone callers that do not supply a channel registry.
const standaloneAgents = [
  { id: "dev-agent", model: { configKey: "DEV", fallback: freeModelIds.superVl } },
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
    // The tool-calling conversation has its own route. Ultra measured best (docs/orchestrator-model-eval.md), but its
    // free endpoint is down, so the best free model that answers takes it. VOID_MAIN_MODEL overrides both.
    conversation: route("MAIN", freeModelIds.superVl),
    // The memory agent's short call after each turn. VOID_MEMORY_MODEL overrides it.
    memory: route("MEMORY", freeModelIds.superVl),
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

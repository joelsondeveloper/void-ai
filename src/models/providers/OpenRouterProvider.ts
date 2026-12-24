import type { PaidRole } from "../paidBudget.js";
import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelToolCall,
  ModelUsage,
} from "../../types/model.js";
import { describeFailure, ExecutionError, type FailureCategory } from "../../types/failure.js";
import type { OpenRouterFreeCatalog } from "./OpenRouterFreeCatalog.js";
import { isModelReasoning } from "../reasoning.js";
import type { ModelReasoning } from "../../types/model.js";

import { currentGenerationTrace, type GenerationTrace } from "../generationTrace.js";
import { isFreeOpenRouterRoute } from "../costAuthorization.js";
import { readOpenRouterStream } from "./readOpenRouterStream.js";
import { openRouterLimitEvidence, type OpenRouterLimitEvidence } from "./openRouterLimits.js";

type Failure = "transport" | "http" | "api" | "invalid_response" | "missing_content" | "incomplete";
const finishReasons = new Set(["stop", "length", "content_filter", "tool_calls", "error"]);
const apiErrorTypes = new Set([
  "authentication", "permission_denied", "payment_required",
  "rate_limit_exceeded", "provider_overloaded", "provider_unavailable",
  "context_length_exceeded", "max_tokens_exceeded", "token_limit_exceeded",
  "invalid_request", "invalid_prompt", "not_found", "content_policy_violation",
  "refusal", "timeout", "server", "unmapped",
]);
const transportCodes = new Set([
  "EAI_AGAIN", "ENOTFOUND", "ECONNRESET", "ECONNREFUSED", "ENETUNREACH", "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
]);

export class OpenRouterError extends ExecutionError {
  override readonly name = "OpenRouterError";
  /** The provider's own words about the refusal, for the server log only (redacted there): never in `failure`. */
  providerMessage?: string;
  /** A 400 that came from the upstream provider, not from OpenRouter: another model may still serve the request. */
  upstreamRefusal?: boolean;

  constructor(readonly category: Failure, message: string) {
    super({ category, message, retryable: category === "transport" });
  }
}

export interface OpenRouterDiagnostic {
  provider: "openrouter";
  requestedModel?: string;
  maxOutputTokens?: number;
  elapsedMs?: number;
  reasoningConfig?: ModelReasoning;
  returnedModel?: string;
  httpStatus?: number;
  retryAt?: number;
  limitEvidence?: OpenRouterLimitEvidence;
  costUsd?: number;
  /** Prompt tokens served from the provider's cache (usage.prompt_tokens_details.cached_tokens). */
  cachedTokens?: number;
  /** Set on a paid call: the role it served. */
  paid?: PaidRole;
  finishReason?: string;
  contentType?: string;
  contentLength?: number;
  hasReasoning?: boolean;
  usageStatus: "available" | "unavailable" | "invalid";
  usageIssue?: "invalid_totals" | "invalid_reasoning_breakdown";
  usage?: ModelUsage;
  apiCode?: number;
  apiErrorType?: string;
  transportCode?: string;
  failure?: FailureCategory;
  failureCode?: string;
  trace?: GenerationTrace;
  responseFormat?: "json_object";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isModelId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 160 &&
    /^[a-z0-9_.-]+\/[a-z0-9_.:-]+$/i.test(value);
}

function collectUsage(value: unknown, diagnostic: OpenRouterDiagnostic): void {
  if (value == null) {
    return;
  }
  if (isRecord(value) && typeof value.cost === "number" && Number.isFinite(value.cost) && value.cost >= 0) {
    diagnostic.costUsd = value.cost;
  }
  const promptDetails = isRecord(value) && isRecord(value.prompt_tokens_details) ? value.prompt_tokens_details : undefined;
  if (isTokenCount(promptDetails?.cached_tokens)) diagnostic.cachedTokens = promptDetails.cached_tokens;
  diagnostic.usageStatus = "invalid";
  if (!isRecord(value) || !isTokenCount(value.prompt_tokens) || !isTokenCount(value.completion_tokens)) {
    diagnostic.usageIssue = "invalid_totals";
    return;
  }

  const details = value.completion_tokens_details;
  if (details != null && !isRecord(details)) {
    diagnostic.usageIssue = "invalid_reasoning_breakdown";
    return;
  }
  const reasoning = details?.reasoning_tokens;
  if (reasoning != null && (!isTokenCount(reasoning) || reasoning > value.completion_tokens)) {
    diagnostic.usageIssue = "invalid_reasoning_breakdown";
    return;
  }

  diagnostic.usage = {
    inputTokens: value.prompt_tokens,
    outputTokens: value.completion_tokens,
    ...(reasoning == null ? {} : { reasoningTokens: reasoning }),
  };
  diagnostic.usageStatus = "available";
}

function collectApiError(value: unknown, diagnostic: OpenRouterDiagnostic): string {
  if (!isRecord(value)) {
    return "no structured API error";
  }
  if (isTokenCount(value.code) && value.code >= 100 && value.code <= 599) {
    diagnostic.apiCode = value.code;
  }
  const metadataType = isRecord(value.metadata) ? value.metadata.error_type : undefined;
  const type = metadataType ?? value.code;
  if (typeof type === "string" && apiErrorTypes.has(type)) {
    diagnostic.apiErrorType = type;
  }
  const details = [
    diagnostic.apiCode === undefined ? undefined : `API code ${diagnostic.apiCode}`,
    diagnostic.apiErrorType,
  ].filter(Boolean);
  return details.join(", ") || "API error without a recognized code";
}

/** Keeps the message OpenRouter sent and the upstream provider's (metadata.raw), which says what a 400 refused. */
function withProviderMessage(error: OpenRouterError, apiError: unknown): OpenRouterError {
  if (!isRecord(apiError)) return error;
  const raw = isRecord(apiError.metadata) ? apiError.metadata.raw : undefined;
  const text = [apiError.message, raw].filter((part): part is string => typeof part === "string").join(" | ").slice(0, 600);
  if (text) error.providerMessage = text;
  if (isRecord(apiError.metadata) && typeof apiError.metadata.provider_name === "string") error.upstreamRefusal = true;
  return error;
}

/**
 * The model cannot serve this request right now, whoever asks: it left the catalog (404) or its provider refuses it
 * (NVIDIA answers 400 "DEGRADED function cannot be invoked" for a free model it took down).
 */
function modelUnavailable(error: unknown): boolean {
  const { httpStatus } = describeFailure(error);
  return httpStatus === 404 || (httpStatus === 400 && error instanceof OpenRouterError && error.upstreamRefusal === true);
}

/** Providers whose prompt cache needs an explicit cache_control breakpoint (OpenRouter prompt caching). */
const explicitCache = (model: string) => model.startsWith("anthropic/");

const toolNamePattern =/^[a-zA-Z0-9_-]{1,64}$/;
const maxToolCalls = 8;
const maxToolArguments = 32_000;

function parseToolCalls(value: unknown): ModelToolCall[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const bad = (detail: string) => new OpenRouterError("invalid_response", `Invalid OpenRouter response: ${detail}.`);
  if (value.length > maxToolCalls) throw bad("too many tool calls");
  const seen = new Set<string>();
  return value.map((entry): ModelToolCall => {
    const fn = isRecord(entry) && isRecord(entry.function) ? entry.function : undefined;
    if (!isRecord(entry) || !fn || typeof entry.id !== "string" || !/^[\w.:-]{1,128}$/.test(entry.id) ||
        typeof fn.name !== "string" || !toolNamePattern.test(fn.name) ||
        typeof fn.arguments !== "string" || fn.arguments.length > maxToolArguments) {
      throw bad("malformed tool call");
    }
    if (seen.has(entry.id)) throw bad("duplicate tool call id");
    seen.add(entry.id);
    return { id: entry.id, name: fn.name, arguments: fn.arguments };
  });
}

function parseCompletion(data: unknown, response: Response, diagnostic: OpenRouterDiagnostic,
  toolsOffered = false): ModelResponse {
  const body = isRecord(data) ? data : undefined;
  const choice: unknown = Array.isArray(body?.choices) ? body.choices[0] : undefined;
  const first = isRecord(choice) ? choice : undefined;
  const message = isRecord(first?.message) ? first.message : undefined;
  const content = message?.content;
  const reason = first?.finish_reason;

  if (isModelId(body?.model)) {
    diagnostic.returnedModel = body.model;
  }
  if (reason != null) {
    diagnostic.finishReason = typeof reason === "string" && finishReasons.has(reason) ? reason : "unknown";
  }
  if (message) {
    diagnostic.contentType = content === undefined ? "missing" : content === null ? "null" : typeof content;
    if (typeof content === "string") {
      diagnostic.contentLength = content.length;
    }
    diagnostic.hasReasoning = (typeof message.reasoning === "string" && message.reasoning.length > 0) ||
      (Array.isArray(message.reasoning_details) && message.reasoning_details.length > 0);
  }
  collectUsage(body?.usage, diagnostic);
  // Tool calls are honored only when the request offered tools; otherwise they stay an unexpected response.
  const toolCalls = toolsOffered && message ? parseToolCalls(message.tool_calls) : undefined;

  const apiError = body?.error ?? first?.error;
  const errorDetail = apiError == null ? undefined : collectApiError(apiError, diagnostic);
  if (response.status === 429 || diagnostic.apiCode === 429 || diagnostic.apiErrorType === "rate_limit_exceeded") {
    diagnostic.limitEvidence = openRouterLimitEvidence(apiError, response.headers, Date.now(),
      diagnostic.requestedModel, diagnostic.returnedModel, body?.provider);
  }
  if (!response.ok) {
    throw withProviderMessage(new OpenRouterError("http", `OpenRouter HTTP ${response.status} (${errorDetail ?? "no structured API error"}).`), apiError);
  }
  if (reason === "length" || diagnostic.apiErrorType === "max_tokens_exceeded") {
    throw new OpenRouterError("incomplete", "OpenRouter generation incomplete: output token limit reached.");
  }
  if (errorDetail !== undefined || reason === "error") {
    throw withProviderMessage(new OpenRouterError("api", `OpenRouter generation failed (${errorDetail ?? "finish_reason=error"}).`), apiError);
  }
  if (!body || typeof body.model !== "string" || !body.model.trim() || !Array.isArray(body.choices)) {
    throw new OpenRouterError("invalid_response", "Invalid OpenRouter response: expected a model and choices array.");
  }
  if (body.choices.length === 0) {
    throw new OpenRouterError("invalid_response", "Invalid OpenRouter response: no choices.");
  }
  if (reason === "content_filter" || (reason === "tool_calls" && !toolCalls)) {
    throw new OpenRouterError("incomplete", `OpenRouter generation incomplete: finish_reason=${reason}.`);
  }
  if (!message) {
    throw new OpenRouterError("invalid_response", "Invalid OpenRouter response: missing or invalid message.");
  }
  if (toolCalls) {
    if (diagnostic.usageIssue === "invalid_totals") {
      throw new OpenRouterError("invalid_response", "Invalid OpenRouter response: invalid usage metrics.");
    }
    return {
      content: typeof content === "string" ? content : "",
      model: body.model,
      toolCalls,
      ...(diagnostic.usage === undefined ? {} : { usage: { ...diagnostic.usage } }),
    };
  }
  if (content == null || (typeof content === "string" && !content.trim())) {
    const source = content === undefined ? "missing" : content === null ? "null" : "empty";
    const reasoning = diagnostic.hasReasoning ? "; reasoning was returned separately" : "";
    throw new OpenRouterError("missing_content", `OpenRouter returned no final text (content=${source}${reasoning}).`);
  }
  if (typeof content !== "string") {
    throw new OpenRouterError("invalid_response", "Invalid OpenRouter response: content must be text.");
  }
  if (reason !== "stop") {
    const detail = reason == null ? "missing" : "unrecognized";
    throw new OpenRouterError("invalid_response", `Invalid OpenRouter response: ${detail} finish_reason.`);
  }
  // An inconsistent optional reasoning breakdown makes usage untrusted, like missing usage.
  // The caller still validates the final text and the model gate handles unknown token usage.
  if (diagnostic.usageIssue === "invalid_totals") {
    throw new OpenRouterError("invalid_response", "Invalid OpenRouter response: invalid usage metrics.");
  }

  return {
    content,
    model: body.model,
    ...(diagnostic.usage === undefined ? {} : { usage: { ...diagnostic.usage } }),
  };
}

export class OpenRouterProvider implements ModelProvider {
  readonly id = "openrouter";
  private readonly cooldowns = new Map<string, number>();

  constructor(
    private readonly apiKey: string,
    private readonly onDiagnostic?: (event: Readonly<OpenRouterDiagnostic>) => void | Promise<void>,
    private readonly freeCatalog?: OpenRouterFreeCatalog,
    private readonly fallbackModels: readonly string[] = [],
  ) {
    if (!apiKey.trim()) {
      throw new Error("OpenRouter API key is required.");
    }
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    try {
      return await this.attempt(request);
    } catch (error) {
      request.signal?.throwIfAborted();
      const failure = describeFailure(error);
      const eligible = ["transport", "missing_content", "timeout"].includes(failure.category) ||
        ["free_price_unverified", "reasoning_unsupported", "tools_unsupported", "context_length_exceeded", "decision_json", "decision_schema"].includes(failure.code ?? "") ||
        modelUnavailable(error) || (failure.httpStatus !== undefined && failure.httpStatus >= 500);
      // A request may name its own fallbacks (the researcher does, from its own measurement). Those apply even with an
      // output cap: the caller chose them for that cap. The provider-wide list keeps its old rule.
      const own = request.fallbackModels;
      if (!eligible || !this.freeCatalog || !isFreeOpenRouterRoute(request.model) ||
          (own === undefined && request.maxOutputTokens !== undefined)) throw error;
      for (const model of own ?? this.fallbackModels) {
        if (!isFreeOpenRouterRoute(model)) continue;
        if (model === request.model) continue;
        request.onText?.("");
        try {
          return await this.attempt({ ...request, model }, true);
        } catch (fallbackError) {
          request.signal?.throwIfAborted();
          const failure = describeFailure(fallbackError);
          const preflight = ["free_price_unverified", "fallback_incompatible", "reasoning_unsupported", "tools_unsupported", "context_length_exceeded"];
          // A reserve that is itself down gives way to the next one; any other failure ends the chain.
          if (modelUnavailable(fallbackError)) continue;
          if (failure.httpStatus !== undefined || !preflight.includes(failure.code ?? "")) throw fallbackError;
        }
      }
      throw error;
    }
  }

  private async attempt(request: ModelRequest, fallback = false): Promise<ModelResponse> {
    const cooldown = this.cooldowns.get(request.model);
    if (cooldown !== undefined) {
      request.signal?.throwIfAborted();
      if (Date.now() < cooldown) throw new ExecutionError({ category: "rate_limited", retryable: true,
        message: "Rota OpenRouter em pausa após um limite de requisições.", provider: this.id, model: request.model });
      this.cooldowns.delete(request.model);
    }
    request = { ...request, ...(request.reasoning ? { reasoning: { ...request.reasoning } } : {}) };
    const reasoning = request.reasoning;
    let startedAt: number | undefined;
    const idle = new AbortController();
    const signal = request.onText && request.signal ? AbortSignal.any([idle.signal, request.signal])
      : request.onText ? idle.signal : request.signal
        ? AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refreshTimeout = () => {
      if (!request.onText) return;
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(new DOMException("OpenRouter stream stalled", "TimeoutError")), 60_000);
      timer.unref();
    };
    const diagnostic: OpenRouterDiagnostic = { provider: this.id, usageStatus: "unavailable" };
    const trace = currentGenerationTrace();
    if (trace) diagnostic.trace = trace;
    if (isModelId(request.model)) {
      diagnostic.requestedModel = request.model;
    }
    if (isTokenCount(request.maxOutputTokens)) {
      diagnostic.maxOutputTokens = request.maxOutputTokens;
    }

    try {
      request.signal?.throwIfAborted();
      if (reasoning !== undefined && (!this.freeCatalog || !isModelReasoning(reasoning, request.maxOutputTokens))) {
        throw new ExecutionError({
          category: "permission_denied", code: "reasoning_unverified", retryable: false,
          message: "O controle de raciocínio exige configuração válida e confirmação no catálogo.", provider: this.id,
        });
      }
      if (reasoning) diagnostic.reasoningConfig = { ...reasoning };
      // A paid call (PaidRoutingProvider, allowlisted model, budget checked) skips the free-price check; its price is
      // capped per million tokens in the request itself (provider.max_price).
      const paid = request.paid;
      if (paid) diagnostic.paid = paid.role;
      const support = this.freeCatalog && !paid ? await this.freeCatalog.assertFree(request.model, request.signal, reasoning) : undefined;
      const responseFormat = support?.jsonObject || paid ? request.responseFormat : undefined;
      if (fallback && request.responseFormat && !responseFormat) {
        throw new ExecutionError({ category: "permission_denied", code: "fallback_incompatible",
          retryable: false, message: "A rota gratuita de reserva não suporta o formato solicitado." });
      }
      const tools = request.tools?.length ? request.tools : undefined;
      if (tools && support && !support.tools) {
        throw new ExecutionError({ category: "permission_denied", code: "tools_unsupported", retryable: false,
          message: "O catálogo não confirmou suporte a ferramentas para este modelo.", provider: this.id });
      }
      // UTF-8 bytes conservatively estimate text input and message framing.
      const input = request.messages.reduce((total, message) => total + Buffer.byteLength(message.content) + 16 +
        (message.toolCalls?.reduce((sum, call) => sum + Buffer.byteLength(call.name + call.arguments) + 32, 0) ?? 0),
      16) + (tools ? Buffer.byteLength(JSON.stringify(tools)) : 0);
      const available = support?.contextLength === undefined ? Infinity : support.contextLength - input;
      const limit = Math.min(request.maxOutputTokens ?? Infinity, support?.maxCompletionTokens ?? Infinity, available);
      if (limit <= 0 || (reasoning?.maxTokens !== undefined && reasoning.maxTokens >= limit)) {
        throw new ExecutionError({ category: "invalid_response", code: "context_length_exceeded",
          retryable: false, message: "O contexto disponível é insuficiente para esta solicitação." });
      }
      // Omit the optional parameter by default so the actual serving endpoint applies its limits.
      // Catalog maxima can differ from the endpoint's accepted max_tokens parameter.
      const maxOutputTokens = request.maxOutputTokens === undefined ? undefined : limit;
      if (maxOutputTokens !== undefined) diagnostic.maxOutputTokens = maxOutputTokens;
      if (responseFormat) diagnostic.responseFormat = responseFormat;
      refreshTimeout();
      const prefixed = request.messages.some(({ cachePrefix }) => cachePrefix);
      startedAt = performance.now();
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", redirect: "error",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          messages: request.messages.map((message) => message.toolCalls || message.toolCallId ? {
            role: message.role,
            content: message.toolCalls && !message.content ? null : message.content,
            ...(message.toolCalls ? { tool_calls: message.toolCalls.map(({ id, name, arguments: args }) =>
              ({ id, type: "function", function: { name, arguments: args } })) } : {}),
            ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
          } : paid && message.role === "system" && explicitCache(request.model)
            // Prompt caching: the system prompt is the stable prefix of every turn. Anthropic needs an explicit
            // breakpoint; OpenAI, DeepSeek, Gemini and the others cache a repeated prefix on their own.
            // With a prefix there are two: the tools and the persona, which never change, and the whole prompt, which
            // changes with the memory. The guidance of the turn, after the history, is never written to the cache.
            ? { role: "system", content: message.cachePrefix && message.cachePrefix < message.content.length
              ? [{ type: "text", text: message.content.slice(0, message.cachePrefix), cache_control: { type: "ephemeral" } },
                { type: "text", text: message.content.slice(message.cachePrefix), cache_control: { type: "ephemeral" } }]
              : [{ type: "text", text: message.content, ...(prefixed ? {} : { cache_control: { type: "ephemeral" } }) }] }
            : { role: message.role, content: message.content }),
          max_tokens: maxOutputTokens,
          ...(tools ? {
            tools: tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } })),
            tool_choice: request.toolChoice ?? "auto",
          } : {}),
          ...(request.onText ? { stream: true, stream_options: { include_usage: true } } : {}),
          temperature: request.temperature,
          ...(responseFormat ? { response_format: { type: responseFormat } } : {}),
          ...(reasoning ? { reasoning: {
            enabled: reasoning.enabled, effort: reasoning.effort, max_tokens: reasoning.maxTokens, exclude: reasoning.exclude,
          } } : {}),
          ...(paid ? { usage: { include: true }, provider: {
            ...(reasoning || responseFormat || tools ? { require_parameters: true } : {}),
            max_price: { prompt: paid.maxPrice.prompt, completion: paid.maxPrice.completion, request: 0 } } }
            : this.freeCatalog ? { provider: { allow_fallbacks: false,
              ...(reasoning || responseFormat || tools ? { require_parameters: true } : {}),
              max_price: { prompt: 0, completion: 0, request: 0 } } } : {}),
        }),
        signal: signal ?? null,
      });
      diagnostic.httpStatus = response.status;
      let data: unknown;
      try {
        data = response.ok && response.headers.get("content-type")?.includes("text/event-stream")
          ? await readOpenRouterStream(response, (content) => {
            signal?.throwIfAborted();
            request.onText?.(content);
          }, refreshTimeout)
          : await response.json();
      } catch (error) {
        request.signal?.throwIfAborted();
        if (response.ok) {
          if (error instanceof SyntaxError) {
            throw new OpenRouterError("invalid_response", "Invalid OpenRouter response: body is not JSON.");
          }
          throw error;
        }
      }
      request.signal?.throwIfAborted();
      const completion = parseCompletion(data, response, diagnostic, !!tools);
      // A tool-call turn has no final text to validate yet.
      if (!completion.toolCalls) request.validateContent?.(completion.content);
      return completion;
    } catch (error) {
      if (request.signal?.aborted) {
        diagnostic.failure = describeFailure(error, request.signal).category;
        request.signal.throwIfAborted();
      }
      if (error instanceof OpenRouterError) {
        const status = diagnostic.httpStatus;
        Object.assign(error.failure, {
          provider: this.id,
          ...(diagnostic.returnedModel || diagnostic.requestedModel
            ? { model: diagnostic.returnedModel ?? diagnostic.requestedModel } : {}),
          ...(status === undefined ? {} : { httpStatus: status }),
          ...(diagnostic.finishReason === undefined ? {} : { finishReason: diagnostic.finishReason }),
          ...(diagnostic.apiErrorType === undefined ? {} : { code: diagnostic.apiErrorType }),
          category: status === 429 || diagnostic.apiCode === 429 || diagnostic.apiErrorType === "rate_limit_exceeded" ? "rate_limited"
            : diagnostic.apiErrorType === "timeout" ? "timeout"
            : diagnostic.apiErrorType === "max_tokens_exceeded" ? "incomplete" : error.category,
          retryable: status === 429 || diagnostic.apiCode === 429 || (status !== undefined && status >= 500) ||
            diagnostic.apiErrorType === "rate_limit_exceeded" ||
            diagnostic.apiErrorType === "provider_unavailable" ||
            diagnostic.apiErrorType === "provider_overloaded" || diagnostic.apiErrorType === "timeout",
        });
        diagnostic.failure = error.failure.category;
        if (diagnostic.failure === "rate_limited" && this.freeCatalog) {
          diagnostic.retryAt = diagnostic.limitEvidence?.retryAfterAt ?? Date.now() + 60_000;
          this.cooldowns.set(request.model, diagnostic.retryAt);
        }
        if (error.failure.code) diagnostic.failureCode = error.failure.code;
        if (diagnostic.usage) error.usage = { ...diagnostic.usage };
        throw error;
      }
      if (idle.signal.aborted || signal?.reason?.name === "TimeoutError") {
        diagnostic.failure = "timeout";
        throw new ExecutionError({ category: "timeout", retryable: true, provider: this.id,
          message: "O OpenRouter deixou de enviar dados." });
      }
      if (error instanceof ExecutionError) {
        diagnostic.failure = error.failure.category;
        if (diagnostic.usage) error.usage = { ...diagnostic.usage };
        if (diagnostic.httpStatus !== undefined) error.failure.httpStatus = diagnostic.httpStatus;
        if (error.failure.code) diagnostic.failureCode = error.failure.code;
        throw error;
      }
      const code = isRecord(error) && isRecord(error.cause) ? error.cause.code : undefined;
      if (typeof code === "string" && transportCodes.has(code)) {
        diagnostic.transportCode = code;
      }
      diagnostic.failure = "transport";
      const action = diagnostic.httpStatus === undefined ? "sending the request" : "reading the response";
      const detail = diagnostic.transportCode ? ` (${diagnostic.transportCode})` : "";
      const failure = new OpenRouterError("transport", `OpenRouter transport failure while ${action}${detail}.`);
      Object.assign(failure.failure, {
        provider: this.id,
        ...(diagnostic.requestedModel === undefined ? {} : { model: diagnostic.requestedModel }),
        ...(diagnostic.transportCode === undefined ? {} : { code: diagnostic.transportCode }),
        ...(diagnostic.httpStatus === undefined ? {} : { httpStatus: diagnostic.httpStatus }),
      });
      throw failure;
    } finally {
      clearTimeout(timer);
      if ((this.freeCatalog || trace) && startedAt !== undefined) diagnostic.elapsedMs = Math.round(performance.now() - startedAt);
      // Observability must not change the result or create an unhandled rejection.
      try {
        void Promise.resolve(this.onDiagnostic?.(diagnostic)).catch(() => {});
      } catch {
        // Diagnostic consumers are optional and isolated from generation.
      }
    }
  }
}

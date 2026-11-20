import { describeFailure, ExecutionError } from "../types/failure.js";
import { extractWrittenToolCalls } from "./writtenToolCalls.js";
import type { ModelMessage, ModelResponse, ModelToolCall, ModelToolSpec, ModelUsage } from "../types/model.js";

/** A tool the model may call. `run` receives already-parsed JSON arguments and returns text for the model. */
export interface LoopTool {
  readonly spec: ModelToolSpec;
  /** Human label for status lines (for example the specialist's name). */
  readonly label: string;
  /** Status line shown while the tool runs. Defaults to "Usando <label>…". */
  readonly status?: string;
  /** Throw to report a failure to the model; it can recover or explain it to the user. */
  run(args: unknown, signal: AbortSignal): Promise<string>;
}

export interface ToolLoopTurn {
  readonly messages: ModelMessage[];
  readonly tools: readonly ModelToolSpec[];
  readonly toolChoice: "auto" | "none" | "required";
  readonly iteration: number;
}

export interface ToolLoopOptions {
  /** System, history and the new user message. Never mutated. */
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly LoopTool[];
  /** Upper bound on model calls. The last one is always made with tools disabled. */
  readonly maxIterations: number;
  /** Lets the caller force the final text answer earlier (for example when the call budget is nearly spent). */
  readonly forceFinal?: (iteration: number) => boolean;
  readonly maxToolCallsPerTurn?: number;
  readonly maxResultChars?: number;
  readonly signal: AbortSignal;
  generate(turn: ToolLoopTurn): Promise<ModelResponse>;
  onToolStart?(tool: LoopTool, call: ModelToolCall): void;
  /**
   * One more try when the model answered in text but should have acted. When `when` holds for a text answer, the
   * same turn is asked again once, offering only `tools` and requiring a call. A retry that fails or still calls
   * nothing leaves the first answer as it was.
   */
  readonly insist?: { readonly tools: readonly string[]; when(content: string): boolean };
  /** The reply when the model ends with no text, if the caller has one (what the tools did says it); else empty_reply. */
  emptyReply?(): string | undefined;
}

export interface ToolLoopResult {
  readonly content: string;
  readonly messages: ModelMessage[];
  readonly iterations: number;
  readonly toolCalls: number;
  readonly usage: ModelUsage;
}

function failure(code: string, message: string): ExecutionError {
  return new ExecutionError({ category: "invalid_response", code, message, retryable: false });
}

function describeToolError(error: unknown, signal: AbortSignal): string {
  signal.throwIfAborted();
  // Specialist failures carry a safe, already-localized message. Anything else stays generic.
  return error instanceof ExecutionError || (error instanceof Error && error.name === "ToolInputError")
    ? error.message : describeFailure(error, signal).message;
}

const retryWithTools = "Sua última resposta escreveu uma chamada de ferramenta como texto: isso não executa nada e o usuário não pode ver. " +
  "Use o mecanismo de chamada de ferramentas (tool calling) ou, se não precisar de ferramenta, responda em texto normal.";
const retryInText = "Sua última resposta escreveu uma chamada de ferramenta como texto, mas nesta rodada não há mais ferramentas. " +
  "Responda agora em texto normal, com o que já tem, sem escrever chamadas de ferramenta.";

/** Shown to the user when the model keeps writing calls as text. Never the raw markup. */
export const writtenCallMessage = "Não consegui concluir esta resposta: o modelo escreveu uma chamada de ferramenta como texto em vez de executá-la. Tente de novo.";

function writtenFailure(cause?: unknown): ExecutionError {
  const error = new ExecutionError({ category: "invalid_response", code: "written_tool_call", message: writtenCallMessage, retryable: true });
  if (cause instanceof ExecutionError && cause.usage) error.usage = cause.usage;
  return error;
}

export class ToolInputError extends Error {
  override readonly name = "ToolInputError";
}

/**
 * Runs the conversation as a loop: the model answers or asks for tools, the tools run (in parallel when it asks
 * for several at once) and their results go back to the model, until it produces its final text.
 * Tool failures and malformed arguments are returned to the model as results so it can recover.
 */
export async function runToolLoop(options: ToolLoopOptions): Promise<ToolLoopResult> {
  const { signal, tools } = options;
  const maxCallsPerTurn = options.maxToolCallsPerTurn ?? 4;
  const maxChars = options.maxResultChars ?? 12_000;
  if (!Number.isSafeInteger(options.maxIterations) || options.maxIterations < 1) {
    throw new Error("Invalid tool loop configuration.");
  }
  const byName = new Map(tools.map((tool) => [tool.spec.name, tool]));
  const specs = tools.map(({ spec }) => spec);
  const messages: ModelMessage[] = [...options.messages];
  const usage: ModelUsage = { inputTokens: 0, outputTokens: 0 };
  let reasoning = 0;
  let toolCalls = 0;
  let insisted = false;

  const run = async (call: ModelToolCall): Promise<string> => {
    const tool = byName.get(call.name);
    if (!tool) return `Erro: a ferramenta ${call.name} não existe. Disponíveis: ${[...byName.keys()].join(", ") || "nenhuma"}.`;
    let args: unknown;
    try { args = call.arguments.trim() ? JSON.parse(call.arguments) : {}; }
    catch { return "Erro: os argumentos não são JSON válido. Envie um objeto JSON."; }
    try {
      options.onToolStart?.(tool, call);
      const output = await tool.run(args, signal);
      return output.length > maxChars ? output.slice(0, maxChars) + "\n[resultado truncado]" : output;
    } catch (error) {
      return "Erro: " + describeToolError(error, signal);
    }
  };

  const count = (response: ModelResponse) => {
    if (!response.usage) return;
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    reasoning += response.usage.reasoningTokens ?? 0;
  };
  let retried = false;

  for (let iteration = 0; iteration < options.maxIterations; iteration++) {
    signal.throwIfAborted();
    const last = iteration >= options.maxIterations - 1 || !!options.forceFinal?.(iteration);
    const toolChoice = last || specs.length === 0 ? "none" : "auto";
    let response = await options.generate({ messages: [...messages], tools: specs, toolChoice, iteration });
    signal.throwIfAborted();
    count(response);

    // A call written as text is made for real when it can be read and tools are on this round. Otherwise the model
    // gets one more chance, and the text is never shown: the user would see raw call markup.
    for (let attempt = 0; specs.length && !response.toolCalls?.length; attempt++) {
      const written = extractWrittenToolCalls(response.content, specs);
      if (!written.calls.length && !written.malformed) break;
      if (written.calls.length && !written.malformed && toolChoice === "auto") {
        response = { ...response, content: written.rest,
          toolCalls: written.calls.map((call, index) => ({ id: `written_${iteration}_${index}`, name: call.name, arguments: call.arguments })) };
        break;
      }
      if (attempt > 0 || retried) throw writtenFailure();
      retried = true;
      try {
        response = await options.generate({ iteration, tools: specs, toolChoice,
          messages: [...messages, { role: "user", content: toolChoice === "auto" ? retryWithTools : retryInText }] });
      } catch (error) {
        signal.throwIfAborted();
        throw writtenFailure(error);
      }
      signal.throwIfAborted();
      count(response);
    }

    let requested = response.toolCalls;
    if (!requested?.length && !last && !insisted && options.insist?.when(response.content.trim())) {
      insisted = true;
      const forced = await insistOnTools(options, messages, iteration);
      if (forced) count(forced);
      if (forced?.toolCalls?.length) {
        requested = forced.toolCalls;
        response = forced;
      }
    }
    if (!requested?.length) {
      const content = response.content.trim() || options.emptyReply?.()?.trim() || "";
      if (!content) throw failure("empty_reply", "O modelo terminou sem uma resposta em texto.");
      return { content, messages, iterations: iteration + 1, toolCalls,
        usage: reasoning ? { ...usage, reasoningTokens: reasoning } : usage };
    }
    if (last) throw failure("tool_loop_exhausted", "O modelo continuou pedindo ferramentas depois do limite.");

    messages.push({ role: "assistant", content: response.content, toolCalls: requested });
    // Every call id needs an answer, otherwise the provider rejects the next request. Only the first N run.
    const results = await Promise.all(requested.map((call, index) => index < maxCallsPerTurn
      ? run(call)
      : Promise.resolve(`Erro: limite de ${maxCallsPerTurn} chamadas por vez. Refaça esta chamada se ainda precisar dela.`)));
    toolCalls += Math.min(requested.length, maxCallsPerTurn);
    requested.forEach((call, index) => {
      messages.push({ role: "tool", toolCallId: call.id, content: results[index] ?? "" });
    });
  }
  throw failure("tool_loop_exhausted", "O limite de iterações terminou sem uma resposta.");
}

/** The insisted call: only the named tools, a call required. Undefined when it cannot be made or fails. */
async function insistOnTools(options: ToolLoopOptions, messages: readonly ModelMessage[], iteration: number): Promise<ModelResponse | undefined> {
  const wanted = new Set(options.insist?.tools ?? []);
  const specs = options.tools.map(({ spec }) => spec).filter(({ name }) => wanted.has(name));
  if (!specs.length) return undefined;
  try {
    const response = await options.generate({ messages: [...messages], tools: specs, toolChoice: "required", iteration });
    options.signal.throwIfAborted();
    // Only calls to the offered tools count: a model that ignores the list gets no second chance here.
    return response.toolCalls?.every(({ name }) => wanted.has(name)) ? response : undefined;
  } catch (error) {
    // A cancel still cancels the turn. A model or route that refuses a required tool call keeps the first answer.
    options.signal.throwIfAborted();
    return undefined;
  }
}

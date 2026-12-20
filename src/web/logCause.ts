import { ExecutionError, type ExecutionFailure } from "../types/failure.js";

/** Keys, tokens, passwords in URLs and e-mails never reach the log, whatever the message quotes. One short line. */
export function redact(text: string, max = 300): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\b(Bearer|Basic)\s+\S+/gi, "$1 ***")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@")
    .replace(/\b(api[_-]?key|token|secret|senha|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2***")
    .replace(/\b(?:sk|vdl|tvly|re|pk)[-_][A-Za-z0-9_-]{8,}/g, "***")
    .replace(/\beyJ[A-Za-z0-9._-]{10,}/g, "***")
    .replace(/[^\s@]+@[^\s@]+\.[a-z]{2,}/gi, "***")
    .slice(0, max);
}

function failureLine(failure: ExecutionFailure): string {
  return [failure.category, failure.provider, failure.model, failure.httpStatus === undefined ? "" : `http=${failure.httpStatus}`,
    failure.code ? `code=${failure.code}` : "", failure.message].filter(Boolean).join(" ");
}

/** What went wrong, for the server log only: never sent to the browser. */
export function cause(error: unknown): string {
  if (error instanceof ExecutionError) {
    const body = (error as { providerMessage?: unknown }).providerMessage;
    return redact(`${error.name}: ${failureLine(error.failure)}`) + (typeof body === "string" ? ` corpo="${redact(body)}"` : "");
  }
  if (!(error instanceof Error)) return redact(`Erro sem classe: ${typeof error}`);
  // The Postgres driver keeps the SQLSTATE in `code`; `detail` may quote row values, so it stays out.
  const code = (error as { code?: unknown }).code;
  const inner = error.cause instanceof Error ? ` causa=${error.cause.name}: ${error.cause.message}` : "";
  return redact(`${error.name}${typeof code === "string" || typeof code === "number" ? ` [${code}]` : ""}: ${error.message}${inner}`);
}

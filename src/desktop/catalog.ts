/**
 * The catalog of desktop actions: the only thing the orchestrator and the Void Link know about the PC. Platform
 * independent. The API validates every action against it before queueing, and the Link validates again before
 * running (docs/research/desktop-agent.md, section 5.1). An action or parameter outside it is refused on both sides.
 */

/** livre: runs at once. confirma: asks "sim" first (stage 2). bloqueado actions simply do not exist here. */
export type Risk = "livre" | "confirma";

export interface ActionSpec {
  readonly name: string;
  readonly description: string;
  readonly risk: Risk;
  /** The capability a device must declare to receive it. */
  readonly capability: string;
  /** JSON schema for the model's tool call. */
  readonly parameters: Record<string, unknown>;
  /** The parameters as they will be queued, or a reason in Portuguese. Never trusts the input. */
  validate(params: unknown): { ok: true; params: Record<string, unknown> } | { ok: false; reason: string };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function onlyKeys(params: Record<string, unknown>, keys: readonly string[]): string | undefined {
  const extra = Object.keys(params).filter((key) => !keys.includes(key));
  return extra.length ? `Parâmetro fora do catálogo: ${extra.join(", ")}.` : undefined;
}

// Control characters never reach a launcher, a URL or a typed text.
const control = /[\u0000-\u001f\u007f-\u009f]/;

export const maxUrlLength = 2_000;
export const maxAppNameLength = 80;

/** An http(s) URL with a host, normalized; never javascript:, file:, a UNC path or credentials. */
export function safeUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > maxUrlLength || control.test(value)) return;
  let text = value.trim();
  // "github.com/x" is what people say; it means https.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = "https://" + text;
  let url: URL;
  try { url = new URL(text); } catch { return; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  if (!url.hostname || url.username || url.password) return;
  if (!/^[a-z0-9.-]+$/i.test(url.hostname) && !/^\[[0-9a-f:]+\]$/i.test(url.hostname)) return;
  if (!url.hostname.includes(".") && url.hostname !== "localhost") return;
  return url.href;
}

/** An application name as the user says it: letters, digits, spaces and a few signs. */
export function safeAppName(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const name = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!name || name.length > maxAppNameLength || control.test(name)) return;
  if (!/^[\p{L}\p{N} .+&'()_-]+$/u.test(name)) return;
  return name;
}

export const catalog: readonly ActionSpec[] = [
  {
    name: "web.open",
    description: "Abre um endereço http(s) no navegador padrão do PC.",
    risk: "livre",
    capability: "web",
    parameters: {
      type: "object", additionalProperties: false, required: ["url"],
      properties: { url: { type: "string", maxLength: maxUrlLength, description: "Endereço http ou https, como o usuário pediu." } },
    },
    validate(params) {
      if (!isRecord(params)) return { ok: false, reason: "Parâmetros inválidos." };
      const extra = onlyKeys(params, ["url"]);
      if (extra) return { ok: false, reason: extra };
      const url = safeUrl(params.url);
      return url ? { ok: true, params: { url } } : { ok: false, reason: "Só endereços http ou https válidos." };
    },
  },
  {
    name: "app.open",
    description: "Abre um aplicativo instalado no PC pelo nome (como aparece no Menu Iniciar ou como o usuário o chama).",
    risk: "livre",
    capability: "apps",
    parameters: {
      type: "object", additionalProperties: false, required: ["name"],
      properties: { name: { type: "string", maxLength: maxAppNameLength, description: "Nome do aplicativo, por exemplo \"Bloco de Notas\"." } },
    },
    validate(params) {
      if (!isRecord(params)) return { ok: false, reason: "Parâmetros inválidos." };
      const extra = onlyKeys(params, ["name"]);
      if (extra) return { ok: false, reason: extra };
      const name = safeAppName(params.name);
      return name ? { ok: true, params: { name } } : { ok: false, reason: "Nome de aplicativo inválido." };
    },
  },
];

export const actionNames = catalog.map(({ name }) => name);

export function actionSpec(name: unknown): ActionSpec | undefined {
  return typeof name === "string" ? catalog.find((spec) => spec.name === name) : undefined;
}

export type Validated = { ok: true; spec: ActionSpec; params: Record<string, unknown> } | { ok: false; reason: string };

/** The one validation both sides run. */
export function validateAction(name: unknown, params: unknown): Validated {
  const spec = actionSpec(name);
  if (!spec) return { ok: false, reason: "Ação fora do catálogo." };
  const checked = spec.validate(params ?? {});
  return checked.ok ? { ok: true, spec, params: checked.params } : checked;
}

/** What a device of this platform can do, declared at pairing. */
export const capabilities = ["web", "apps"] as const;

import { researchCacheMs, TtlCache } from "./cache.js";
import { canonicalUrl, checkUrl } from "./urlGuard.js";

export type Recency = "day" | "week" | "month" | "year";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  published?: string;
}

export interface SearchOptions {
  maxResults: number;
  recency?: Recency;
  signal: AbortSignal;
}

export interface SearchProvider {
  readonly id: "tavily" | "brave" | string;
  search(query: string, options: SearchOptions): Promise<SearchResult[]>;
}

export type SearchErrorCode = "unauthorized" | "rate_limited" | "quota" | "http" | "invalid_response" | "network" | "timeout";

export class SearchError extends Error {
  override readonly name = "SearchError";
  constructor(readonly code: SearchErrorCode, message: string, readonly status?: number, readonly retryAfterMs?: number) {
    super(message);
  }
}

const searchTimeoutMs = 12_000;
const text = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
const isoDate = (value: unknown) => {
  if (typeof value !== "string") return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : undefined;
};

function retryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 3_600) * 1_000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** Maps an HTTP status to a SearchError. The message never carries the key or the body. */
function statusError(provider: string, response: Response): SearchError {
  const { status } = response;
  if (status === 401 || status === 403) return new SearchError("unauthorized", `${provider}: chave de busca inválida ou sem permissão.`, status);
  if (status === 429) return new SearchError("rate_limited", `${provider}: limite de requisições atingido. Tente de novo em instantes.`, status,
    retryAfter(response.headers.get("retry-after")));
  // Tavily: 432 = plan limit, 433 = pay-as-you-go limit. Brave reports plan exhaustion as 402.
  if (status === 402 || status === 432 || status === 433) return new SearchError("quota", `${provider}: a cota do plano de busca acabou.`, status);
  return new SearchError("http", `${provider}: a busca respondeu HTTP ${status}.`, status);
}

async function call(provider: string, fetcher: typeof fetch, url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  const deadline = AbortSignal.timeout(searchTimeoutMs);
  let response: Response;
  try {
    response = await fetcher(url, { ...init, signal: AbortSignal.any([signal, deadline]) });
  } catch (error) {
    if (signal.aborted) throw signal.reason ?? error;
    if (deadline.aborted) throw new SearchError("timeout", `${provider}: a busca não respondeu a tempo.`);
    throw new SearchError("network", `${provider}: falha de rede na busca.`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw statusError(provider, response);
  }
  try { return await response.json(); }
  catch {
    signal.throwIfAborted();
    throw new SearchError("invalid_response", `${provider}: resposta de busca ilegível.`);
  }
}

/** Keeps only http(s) results with a public-looking URL, without duplicates. */
export function cleanResults(results: readonly SearchResult[], max: number): SearchResult[] {
  const seen = new Set<string>();
  const kept: SearchResult[] = [];
  for (const result of results) {
    if (!result.url || !result.title) continue;
    try { checkUrl(result.url); } catch { continue; }
    const key = canonicalUrl(result.url);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(result);
    if (kept.length >= max) break;
  }
  return kept;
}

/** Tavily Search (docs.tavily.com, POST /search, Bearer key). Free plan: 1.000 credits a month; basic depth costs 1. */
export class TavilySearch implements SearchProvider {
  readonly id = "tavily";
  constructor(private readonly key: string, private readonly fetcher: typeof fetch = fetch) {
    if (!key.trim()) throw new Error("TAVILY_API_KEY vazia.");
  }

  async search(query: string, { maxResults, recency, signal }: SearchOptions): Promise<SearchResult[]> {
    const body = await call("Tavily", this.fetcher, "https://api.tavily.com/search", {
      method: "POST",
      headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ query, max_results: maxResults, search_depth: "basic", include_answer: false,
        include_raw_content: false, include_images: false, include_published_date: true, ...(recency ? { time_range: recency } : {}) }),
    }, signal);
    const results = body && typeof body === "object" && Array.isArray((body as { results?: unknown }).results)
      ? (body as { results: unknown[] }).results : undefined;
    if (!results) throw new SearchError("invalid_response", "Tavily: formato de resposta inesperado.");
    return cleanResults(results.flatMap((item): SearchResult[] => {
      if (!item || typeof item !== "object") return [];
      const entry = item as Record<string, unknown>;
      const published = isoDate(entry.published_date);
      return [{ title: text(entry.title, 200), url: text(entry.url, 2_048), snippet: text(entry.content, 500), ...(published ? { published } : {}) }];
    }), maxResults);
  }
}

const freshness: Record<Recency, string> = { day: "pd", week: "pw", month: "pm", year: "py" };

/** Brave Search (GET /res/v1/web/search, X-Subscription-Token). Plans are metered with a monthly credit. */
export class BraveSearch implements SearchProvider {
  readonly id = "brave";
  constructor(private readonly key: string, private readonly fetcher: typeof fetch = fetch) {
    if (!key.trim()) throw new Error("BRAVE_API_KEY vazia.");
  }

  async search(query: string, { maxResults, recency, signal }: SearchOptions): Promise<SearchResult[]> {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(maxResults));
    if (recency) url.searchParams.set("freshness", freshness[recency]);
    const body = await call("Brave", this.fetcher, url.toString(), {
      method: "GET", headers: { accept: "application/json", "x-subscription-token": this.key },
    }, signal);
    const web = body && typeof body === "object" ? (body as { web?: unknown }).web : undefined;
    const results = web && typeof web === "object" && Array.isArray((web as { results?: unknown }).results)
      ? (web as { results: unknown[] }).results : body && typeof body === "object" && !("web" in body) ? [] : undefined;
    if (!results) throw new SearchError("invalid_response", "Brave: formato de resposta inesperado.");
    return cleanResults(results.flatMap((item): SearchResult[] => {
      if (!item || typeof item !== "object") return [];
      const entry = item as Record<string, unknown>;
      const published = isoDate(entry.page_age) ?? isoDate(entry.age);
      return [{ title: text(entry.title, 200).replace(/<\/?strong>/g, ""), url: text(entry.url, 2_048),
        snippet: text(entry.description, 500).replace(/<\/?strong>/g, ""), ...(published ? { published } : {}) }];
    }), maxResults);
  }
}

/** Caches results per (provider, query, size, recency) for 15 minutes, so a repeated question costs no quota. */
export class CachedSearch implements SearchProvider {
  private readonly cache: TtlCache<SearchResult[]>;
  constructor(private readonly inner: SearchProvider, now?: () => number) {
    this.cache = new TtlCache(researchCacheMs, 200, now);
  }
  get id() { return this.inner.id; }
  async search(query: string, options: SearchOptions): Promise<SearchResult[]> {
    const key = JSON.stringify([query.trim().toLowerCase(), options.maxResults, options.recency ?? ""]);
    const hit = this.cache.get(key);
    if (hit) return hit;
    const results = await this.inner.search(query, options);
    this.cache.set(key, results);
    return results;
  }
}

export type SearchSelection = { provider: SearchProvider } | { provider: undefined; reason: "off" | "missing_key" | "invalid" };

/**
 * VOID_SEARCH_PROVIDER: tavily, brave, off, or auto/empty (default). Auto takes Tavily when TAVILY_API_KEY exists,
 * else Brave when BRAVE_API_KEY exists, else none. Naming a provider whose key is missing selects none.
 */
export function selectSearchProvider(env: NodeJS.ProcessEnv, fetcher: typeof fetch = fetch): SearchSelection {
  const choice = (env.VOID_SEARCH_PROVIDER ?? "auto").trim().toLowerCase() || "auto";
  const tavily = env.TAVILY_API_KEY?.trim();
  const brave = env.BRAVE_API_KEY?.trim();
  if (choice === "off") return { provider: undefined, reason: "off" };
  if (!["auto", "tavily", "brave"].includes(choice)) return { provider: undefined, reason: "invalid" };
  if ((choice === "auto" || choice === "tavily") && tavily) return { provider: new CachedSearch(new TavilySearch(tavily, fetcher)) };
  if ((choice === "auto" || choice === "brave") && brave) return { provider: new CachedSearch(new BraveSearch(brave, fetcher)) };
  return { provider: undefined, reason: "missing_key" };
}

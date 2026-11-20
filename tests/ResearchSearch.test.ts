import assert from "node:assert/strict";
import test from "node:test";
import { BraveSearch, CachedSearch, cleanResults, SearchError, selectSearchProvider, TavilySearch } from "../src/research/searchProviders.js";

// ---------- search providers ----------

const key = ["tvly", "test", "x".repeat(20)].join("-");
const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("Tavily sends the key as a Bearer header and maps, filters and deduplicates results", async () => {
  let seen: RequestInit | undefined;
  let url = "";
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    url = String(input); seen = init;
    return jsonResponse(200, { results: [
      { title: "A", url: "https://a.com/x?utm_source=y", content: "trecho A", published_date: "2026-11-01" },
      { title: "A de novo", url: "https://www.a.com/x", content: "dup" },
      { title: "Interno", url: "http://192.168.0.1/admin", content: "não" },
      { title: "", url: "https://b.com", content: "sem título" },
      { title: "C", url: "https://c.com/", content: "trecho C" },
    ] });
  }) as typeof fetch;
  const results = await new TavilySearch(key, fake).search("preço gasolina", { maxResults: 5, recency: "week", signal: AbortSignal.timeout(1_000) });
  assert.equal(url, "https://api.tavily.com/search");
  assert.equal((seen?.headers as Record<string, string>).authorization, `Bearer ${key}`);
  const body = JSON.parse(String(seen?.body));
  assert.equal(body.max_results, 5);
  assert.equal(body.time_range, "week");
  assert.equal(body.query, "preço gasolina");
  assert.deepEqual(results.map(({ title }) => title), ["A", "C"]);
  assert.equal(results[0]?.published, "2026-11-01");
});

test("Brave sends the subscription token and maps web.results with freshness", async () => {
  let url = "";
  let headers: Record<string, string> = {};
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    url = String(input); headers = init?.headers as Record<string, string>;
    return jsonResponse(200, { web: { results: [{ title: "<strong>X</strong>", url: "https://x.com/", description: "d", page_age: "2026-10-30T00:00:00" }] } });
  }) as typeof fetch;
  const results = await new BraveSearch(key, fake).search("x", { maxResults: 3, recency: "month", signal: AbortSignal.timeout(1_000) });
  assert.match(url, /^https:\/\/api\.search\.brave\.com\/res\/v1\/web\/search\?q=x&count=3&freshness=pm$/);
  assert.equal(headers["x-subscription-token"], key);
  assert.deepEqual(results, [{ title: "X", url: "https://x.com/", snippet: "d", published: "2026-10-30" }]);
});

for (const [status, code, extra] of [[401, "unauthorized", {}], [403, "unauthorized", {}], [429, "rate_limited", { "retry-after": "7" }],
  [432, "quota", {}], [402, "quota", {}], [500, "http", {}]] as const) {
  test(`search adapters map HTTP ${status} to ${code} without leaking the key`, async () => {
    const fake = (async () => jsonResponse(status, { error: `bad key ${key}` }, extra)) as typeof fetch;
    for (const provider of [new TavilySearch(key, fake), new BraveSearch(key, fake)]) {
      await assert.rejects(provider.search("q", { maxResults: 3, signal: AbortSignal.timeout(1_000) }), (error: unknown) =>
        error instanceof SearchError && error.code === code && !error.message.includes(key) &&
        (status !== 429 || error.retryAfterMs === 7_000));
    }
  });
}

test("search adapters reject an unexpected format and a network failure", async () => {
  const odd = (async () => jsonResponse(200, { items: "nope" })) as typeof fetch;
  await assert.rejects(new TavilySearch(key, odd).search("q", { maxResults: 3, signal: AbortSignal.timeout(1_000) }),
    (error: unknown) => error instanceof SearchError && error.code === "invalid_response");
  const oddBrave = (async () => jsonResponse(200, { web: { results: "nope" } })) as typeof fetch;
  await assert.rejects(new BraveSearch(key, oddBrave).search("q", { maxResults: 3, signal: AbortSignal.timeout(1_000) }),
    (error: unknown) => error instanceof SearchError && error.code === "invalid_response");
  const broken = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
  await assert.rejects(new BraveSearch(key, broken).search("q", { maxResults: 3, signal: AbortSignal.timeout(1_000) }),
    (error: unknown) => error instanceof SearchError && error.code === "network");
  const notJson = (async () => new Response("<html>", { status: 200 })) as typeof fetch;
  await assert.rejects(new TavilySearch(key, notJson).search("q", { maxResults: 3, signal: AbortSignal.timeout(1_000) }),
    (error: unknown) => error instanceof SearchError && error.code === "invalid_response");
});

test("selectSearchProvider picks by VOID_SEARCH_PROVIDER and the keys present, and caches", async () => {
  assert.equal(selectSearchProvider({}).provider, undefined);
  assert.deepEqual(selectSearchProvider({}), { provider: undefined, reason: "missing_key" });
  assert.equal(selectSearchProvider({ TAVILY_API_KEY: key }).provider?.id, "tavily");
  assert.equal(selectSearchProvider({ BRAVE_API_KEY: key }).provider?.id, "brave");
  assert.equal(selectSearchProvider({ TAVILY_API_KEY: key, BRAVE_API_KEY: key }).provider?.id, "tavily");
  assert.equal(selectSearchProvider({ TAVILY_API_KEY: key, BRAVE_API_KEY: key, VOID_SEARCH_PROVIDER: "brave" }).provider?.id, "brave");
  assert.deepEqual(selectSearchProvider({ BRAVE_API_KEY: key, VOID_SEARCH_PROVIDER: "tavily" }), { provider: undefined, reason: "missing_key" });
  assert.deepEqual(selectSearchProvider({ TAVILY_API_KEY: key, VOID_SEARCH_PROVIDER: "off" }), { provider: undefined, reason: "off" });
  assert.deepEqual(selectSearchProvider({ TAVILY_API_KEY: key, VOID_SEARCH_PROVIDER: "google" }), { provider: undefined, reason: "invalid" });
  let calls = 0;
  const cached = new CachedSearch({ id: "fake", async search() { calls++; return [{ title: "t", url: "https://t.com", snippet: "" }]; } });
  await cached.search("Q", { maxResults: 3, signal: AbortSignal.timeout(1_000) });
  await cached.search(" q ", { maxResults: 3, signal: AbortSignal.timeout(1_000) });
  assert.equal(calls, 1);
});

test("cleanResults keeps the order and the limit", () => {
  const list = ["https://a.com", "https://b.com", "https://c.com"].map((url) => ({ title: url, url, snippet: "" }));
  assert.deepEqual(cleanResults(list, 2).map(({ url }) => url), ["https://a.com", "https://b.com"]);
});

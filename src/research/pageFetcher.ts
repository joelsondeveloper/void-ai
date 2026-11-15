import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { LookupAddress } from "node:dns";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import { researchCacheMs, TtlCache } from "./cache.js";
import { htmlToText, stripInvisible } from "./htmlText.js";
import { robotsAllows } from "./robots.js";
import { BlockedUrlError, canonicalUrl, checkAddresses, checkUrl, strictPolicy, type NetworkPolicy } from "./urlGuard.js";

export type Resolver = (hostname: string) => Promise<readonly { address: string; family: number }[]>;

export interface FetchedPage {
  /** What was asked for. */
  url: string;
  /** Where the content came from, after redirects. */
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  published?: string;
  text: string;
  /** Body bytes read (after decompression). */
  bytes: number;
  truncated: boolean;
  redirects: number;
  ms: number;
}

export type PageErrorCode = "blocked" | "robots" | "http" | "type" | "timeout" | "redirects" | "network" | "empty";

export class PageError extends Error {
  override readonly name = "PageError";
  constructor(readonly code: PageErrorCode, message: string, readonly status?: number) { super(message); }
}

export interface PageReader {
  fetch(url: string, signal: AbortSignal): Promise<FetchedPage>;
}

export interface PageFetcherOptions {
  policy?: NetworkPolicy;
  resolve?: Resolver;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  robots?: boolean;
  userAgent?: string;
  now?: () => number;
}

export const pageLimits = Object.freeze({ timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024, maxRedirects: 5, robotsBytes: 64 * 1024, robotsTimeoutMs: 4_000 });
export const voidUserAgent = "VoidResearch/1.0 (+https://github.com/joelsondeveloper/void-ai; assistente pessoal, leitura sob pedido do usuário)";

const htmlTypes = new Set(["text/html", "application/xhtml+xml"]);
const textTypes = new Set(["text/plain", "application/json", "application/ld+json", "application/xml", "text/xml",
  "application/rss+xml", "application/atom+xml", "text/markdown"]);
const allowedTypes = new Set([...htmlTypes, ...textTypes]);

interface RawResponse { status: number; type: string; charset?: string; location?: string; body: Buffer; truncated: boolean }

const defaultResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

function decode(body: Buffer, charset: string | undefined, html: boolean): string {
  let label = charset;
  if (!label && html) label = /<meta[^>]+charset\s*=\s*["']?([a-z0-9_-]+)/i.exec(body.subarray(0, 4_096).toString("latin1"))?.[1];
  try { return new TextDecoder(label ?? "utf-8").decode(body); }
  catch { return new TextDecoder("utf-8").decode(body); }
}

/**
 * Downloads public pages for the research agent. Every hop is checked by the URL policy, the host is resolved here
 * and every address it resolves to is checked, and the socket connects to exactly those checked addresses (custom
 * `lookup`), so DNS rebinding between the check and the connection is not possible. Redirects are followed by hand
 * (at most five), each one checked again. The body is read as a stream and cut at the byte limit, after
 * decompression, so a large or compressed body never fills the memory. No cookies, no credentials, an identifiable
 * User-Agent, and robots.txt is respected.
 */
export class PageFetcher implements PageReader {
  private readonly policy: NetworkPolicy;
  private readonly resolve: Resolver;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly maxRedirects: number;
  private readonly robots: boolean;
  private readonly userAgent: string;
  private readonly pages: TtlCache<FetchedPage>;
  private readonly robotsCache: TtlCache<string>;

  constructor(options: PageFetcherOptions = {}) {
    this.policy = options.policy ?? strictPolicy;
    this.resolve = options.resolve ?? defaultResolver;
    this.timeoutMs = options.timeoutMs ?? pageLimits.timeoutMs;
    this.maxBytes = options.maxBytes ?? pageLimits.maxBytes;
    this.maxRedirects = options.maxRedirects ?? pageLimits.maxRedirects;
    this.robots = options.robots ?? true;
    this.userAgent = options.userAgent ?? voidUserAgent;
    this.pages = new TtlCache(researchCacheMs, 100, options.now);
    this.robotsCache = new TtlCache(researchCacheMs, 200, options.now);
  }

  async fetch(raw: string, signal: AbortSignal): Promise<FetchedPage> {
    signal.throwIfAborted();
    const key = canonicalUrl(raw);
    const cached = this.pages.get(key);
    if (cached) return { ...cached, ms: 0 };
    const startedAt = performance.now();
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const combined = AbortSignal.any([signal, deadline]);
    try {
      let url = this.check(raw);
      for (let hop = 0; ; hop++) {
        if (this.robots) await this.assertRobots(url, combined);
        const response = await this.request(url, combined, this.maxBytes, allowedTypes);
        if (response.location !== undefined) {
          if (hop >= this.maxRedirects) throw new PageError("redirects", `Redirecionamentos demais (mais de ${this.maxRedirects}).`);
          url = this.check(new URL(response.location, url).toString());
          continue;
        }
        const html = htmlTypes.has(response.type);
        const decoded = decode(response.body, response.charset, html);
        const extracted = html ? htmlToText(decoded) : { text: stripInvisible(decoded).trim() };
        if (!extracted.text) throw new PageError("empty", "A página não tem texto legível.");
        const page: FetchedPage = { url: raw, finalUrl: url.toString(), status: response.status, contentType: response.type,
          ...extracted, bytes: response.body.length, truncated: response.truncated, redirects: hop,
          ms: Math.round(performance.now() - startedAt) };
        this.pages.set(key, page);
        return page;
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason ?? error;
      if (deadline.aborted) throw new PageError("timeout", `A página não respondeu em ${Math.round(this.timeoutMs / 1000)} s.`);
      if (error instanceof PageError) throw error;
      if (error instanceof BlockedUrlError) throw new PageError("blocked", error.message);
      throw new PageError("network", "Não consegui abrir a página (erro de rede).");
    }
  }

  private check(raw: string): URL {
    try { return checkUrl(raw, this.policy); }
    catch (error) { throw new PageError("blocked", error instanceof Error ? error.message : "URL recusada."); }
  }

  private async assertRobots(url: URL, signal: AbortSignal): Promise<void> {
    const origin = url.origin;
    let rules = this.robotsCache.get(origin);
    if (rules === undefined) {
      rules = "";
      try {
        let target = new URL("/robots.txt", origin);
        const robotsSignal = AbortSignal.any([signal, AbortSignal.timeout(pageLimits.robotsTimeoutMs)]);
        for (let hop = 0; hop < 3; hop++) {
          const response = await this.request(target, robotsSignal, pageLimits.robotsBytes, undefined);
          if (response.location === undefined) {
            if (response.status >= 200 && response.status < 300) rules = decode(response.body, response.charset, false);
            break;
          }
          target = this.check(new URL(response.location, target).toString());
        }
      } catch {
        // The page's own request decides about cancellation; an unreadable robots.txt allows everything.
        signal.throwIfAborted();
      }
      this.robotsCache.set(origin, rules);
    }
    if (rules && !robotsAllows(rules, url.pathname + url.search)) {
      throw new PageError("robots", "O robots.txt do site não permite que o Void leia esta página.");
    }
  }

  private lookup = (hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void): void => {
    this.resolve(hostname).then((addresses) => {
      checkAddresses(addresses, this.policy);
      const list = addresses.map(({ address, family }) => ({ address, family })) as LookupAddress[];
      if (options.all) callback(null, list);
      else callback(null, list[0]?.address, list[0]?.family);
    }, (error: unknown) => callback(error)).catch((error: unknown) => callback(error));
  };

  /** One GET. Redirect statuses come back with `location`; error statuses and other types are refused here. */
  private request(url: URL, signal: AbortSignal, maxBytes: number, types: ReadonlySet<string> | undefined): Promise<RawResponse> {
    signal.throwIfAborted();
    const client = url.protocol === "https:" ? https : http;
    return new Promise<RawResponse>((resolve, reject) => {
      let settled = false;
      const finish = (error: unknown, value?: RawResponse) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve(value as RawResponse);
      };
      const request = client.request(url, {
        method: "GET", agent: false, signal, lookup: this.lookup as never,
        headers: { "user-agent": this.userAgent, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,application/xml;q=0.8,*/*;q=0.1",
          "accept-encoding": "gzip, deflate, br", "accept-language": "pt-BR,pt;q=0.9,en;q=0.8" },
      }, (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (status >= 300 && status < 400 && location) {
          response.resume();
          finish(null, { status, type: "", location, body: Buffer.alloc(0), truncated: false });
          return;
        }
        if (types && (status < 200 || status >= 300)) {
          response.resume();
          finish(new PageError("http", `A página respondeu HTTP ${status}.`, status));
          return;
        }
        const header = String(response.headers["content-type"] ?? "").toLowerCase();
        const type = header.split(";")[0]?.trim() ?? "";
        const charset = /charset\s*=\s*"?([a-z0-9_-]+)/i.exec(header)?.[1];
        if (types && !types.has(type)) {
          response.destroy();
          finish(new PageError("type", type === "application/pdf"
            ? "Formato não suportado: PDF (o Void não lê PDF)." : `Formato não suportado: ${type || "tipo não informado"}.`));
          return;
        }
        const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase().trim();
        let stream: Readable = response;
        if (encoding === "gzip" || encoding === "x-gzip") stream = response.pipe(zlib.createGunzip());
        else if (encoding === "deflate") stream = response.pipe(zlib.createInflate());
        else if (encoding === "br") stream = response.pipe(zlib.createBrotliDecompress());
        else if (encoding !== "identity" && encoding !== "") {
          response.destroy();
          finish(new PageError("type", "Codificação de conteúdo não suportada."));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let raw = 0;
        const done = (truncated: boolean) => {
          finish(null, { status, type, ...(charset ? { charset } : {}), body: Buffer.concat(chunks), truncated });
        };
        const cut = () => {
          done(true);
          response.destroy();
          if (stream !== response) stream.destroy();
        };
        response.on("data", (chunk: Buffer) => { raw += chunk.length; if (raw > maxBytes * 2 && !settled) cut(); });
        stream.on("data", (chunk: Buffer) => {
          if (settled) return;
          const room = maxBytes - size;
          if (chunk.length >= room) {
            chunks.push(chunk.subarray(0, room));
            size += room;
            cut();
            return;
          }
          chunks.push(chunk);
          size += chunk.length;
        });
        stream.on("end", () => done(false));
        stream.on("error", (error) => finish(error));
        response.on("error", (error) => finish(error));
      });
      request.on("error", (error) => finish(error));
      request.end();
    });
  }
}

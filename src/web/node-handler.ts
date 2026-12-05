import type { IncomingMessage } from "node:http";
import type { Readable } from "node:stream";

export type NodeRequest = Pick<IncomingMessage, "url" | "method" | "headers"> & Pick<Readable, "iterator" | "resume">;
export interface NodeResponse {
  readonly destroyed: boolean;
  writeHead(status: number, headers: Record<string, string>): unknown;
  /** false asks the caller to wait for "drain" (Node backpressure). */
  write(chunk: string | Uint8Array): unknown;
  end(): unknown;
  once(event: "close" | "drain", listener: () => void): unknown;
  destroy(): unknown;
}

function requestBody(request: NodeRequest): ReadableStream<Uint8Array> {
  let chunks: AsyncIterator<Buffer | string> | undefined;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      chunks ??= request.iterator({ destroyOnReturn: false })[Symbol.asyncIterator]();
      const next = await chunks.next();
      if (next.done) controller.close();
      else controller.enqueue(Buffer.from(next.value));
    },
    // The rest of a refused body is read and thrown away, so the answer can still be sent.
    cancel() { request.resume(); },
  }, { highWaterMark: 0 });
}

/**
 * Serves a fetch-style handler on a Node request and response. Resolves when the response was sent, except for event
 * streams, which it only starts.
 */
export function nodeHandler(handler: (request: Request) => Promise<Response>) {
  return async (incoming: NodeRequest, outgoing: NodeResponse): Promise<void> => {
    const gone = new AbortController();
    let sent = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    outgoing.once("close", () => {
      if (sent) return;
      gone.abort();
      void reader?.cancel().catch(() => {});
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined && !name.startsWith(":")) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const method = incoming.method ?? "GET";
    let result: Response;
    try {
      result = await handler(new Request(new URL("http://local" + (incoming.url ?? "/")), {
        method, headers, signal: gone.signal,
        ...(method === "GET" || method === "HEAD" ? {} : { body: requestBody(incoming), duplex: "half" }),
      } as RequestInit));
    } catch {
      // A method or header a Request cannot carry.
      result = new Response(null, { status: 400 });
    }
    if (outgoing.destroyed) { void result.body?.cancel().catch(() => {}); return; }
    outgoing.writeHead(result.status, Object.fromEntries(result.headers));
    const pump = async () => {
      reader = result.body?.getReader();
      try {
        for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
          if (outgoing.destroyed) break;
          if (outgoing.write(next.value) === false) {
            await new Promise<void>((resolve) => { outgoing.once("drain", resolve); outgoing.once("close", resolve); });
          }
        }
        sent = true;
        if (!outgoing.destroyed) outgoing.end();
      } catch {
        outgoing.destroy();
      }
    };
    if (result.headers.get("content-type")?.startsWith("text/event-stream")) void pump();
    else await pump();
  };
}

import { createServer } from "node:http";
import { resolve } from "node:path";
import next from "next";
import { webSettings } from "../src/web/app.ts";
import { projectRoot } from "../src/web/paths.ts";

// The local server: Next on this computer only. The API is the same Next route handler that runs on Vercel.
const dev = process.argv.includes("--dev");
if (process.argv.includes("--live")) process.env.VOID_LIVE = "1";
const { live, port } = webSettings(process.env);
const hostname = "127.0.0.1";
const app = next({ dev, dir: resolve(projectRoot, "web"), hostname, port, webpack: dev });
await app.prepare();
const handle = app.getRequestHandler();
const server = createServer((request, response) => {
  const host = request.headers.host;
  if (host !== hostname + ":" + port && host !== "localhost:" + port) {
    response.writeHead(403).end("Acesso local apenas.");
    return;
  }
  void handle(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.requestTimeout = 30_000;
server.listen(port, hostname, () => console.log("VOID " + (live ? "LIVE" : "MOCK") + " — http://" + hostname + ":" + port));

/** Entry of link.mjs, the bundle the PC app starts (scripts/build-desktop-link.mjs). Not for a terminal: use `npm run link`. */
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { EmbeddedLink } from "./embedded.js";
import { SimulatedExecutor, WindowsExecutor } from "./executor.js";
import { claimLink, isAdministrator, windowsSession } from "./host.js";

declare const VOID_VERSION: string;

const simulated = process.env.VOID_LINK_DRY_RUN === "1" || process.platform !== "win32";
const link = new EmbeddedLink({
  send: (message) => { process.stdout.write(JSON.stringify(message) + "\n"); },
  fetch, executor: simulated ? new SimulatedExecutor() : new WindowsExecutor(),
  version: typeof VOID_VERSION === "string" ? VOID_VERSION : "dev",
  // As in link.ts: only the executor that acts on the PC refuses to run as administrator.
  claim: claimLink, elevated: async () => !simulated && await isAdministrator(),
  exit: () => process.exit(0),
  ...(process.platform === "win32" ? { session: windowsSession } : {}),
  sleep: (ms, signal) => wait(ms, undefined, { signal }).catch(() => {}),
});

// A clock that jumped means the PC slept: the push connection may look open and be dead.
const beatMs = 15_000;
let beat = Date.now();
setInterval(() => {
  const late = Date.now() - beat - beatMs;
  beat = Date.now();
  if (late > 30_000) link.reconnect();
}, beatMs);

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => void link.receive(line));
// The app closed, or went away without a word: the Link never outlives it.
lines.on("close", () => { link.stop(); process.exit(0); });

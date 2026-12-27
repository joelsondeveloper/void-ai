import { mkdirSync } from "node:fs";
import { deployment } from "../storage/deploy.js";
import { createWebHandler } from "./api.js";
import { createAuth, type AuthSettings } from "./auth.js";
import { passkeySettings } from "./passkeys.js";
import { webDatabasePath } from "./paths.js";
import { rehearse, rehearsing } from "./rehearsal.js";
import { createWebRuntime } from "./runtime.js";

/** What Vercel gives a Hobby function (maxDuration 300 s), less the margin to write the partial answer. */
const hostedTurnSeconds = 240;

function turnLimit(value: string | undefined, hosted: boolean): number | undefined {
  const seconds = value?.trim() ? Number(value) : hosted ? hostedTurnSeconds : undefined;
  if (seconds === undefined) return undefined;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 280) throw new Error("VOID_TURN_LIMIT_SECONDS inválido (1 a 280).");
  return seconds * 1000;
}

export interface WebSettings {
  hosted: boolean;
  live: boolean;
  port: number;
}

/**
 * Where this process runs. On Vercel (or with VOID_HOSTED=1) it is a serverless host: LIVE unless VOID_LIVE=0, and
 * only on Postgres. On this computer it is MOCK unless VOID_LIVE=1, which `web/server.mjs --live` sets.
 */
export function webSettings(env: NodeJS.ProcessEnv): WebSettings {
  const hosted = !!env.VERCEL || env.VOID_HOSTED === "1";
  const port = Number(env.VOID_WEB_PORT ?? 3030);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) throw new Error("VOID_WEB_PORT inválida.");
  return { hosted, live: hosted ? env.VOID_LIVE !== "0" : env.VOID_LIVE === "1", port };
}

/**
 * Who may use the API. The host always asks for the password; this computer only with VOID_AUTH=on.
 */
export function webAuthSettings(env: NodeJS.ProcessEnv): AuthSettings | undefined {
  const choice = env.VOID_AUTH?.trim().toLowerCase();
  if (choice && choice !== "on" && choice !== "off") throw new Error('VOID_AUTH inválida: use "on" ou "off".');
  if (!webSettings(env).hosted && choice !== "on") return undefined;
  return { passwordHash: env.VOID_AUTH_PASSWORD_HASH?.trim(), sessionSecret: env.VOID_SESSION_SECRET?.trim() };
}

/**
 * A preview deployment spends no paid credit, whatever its variables say: no paid models and no ElevenLabs.
 */
export function spending(env: NodeJS.ProcessEnv): { voiceEnv: NodeJS.ProcessEnv; paid?: null } {
  if (deployment(env) !== "preview") return { voiceEnv: env };
  return { voiceEnv: { ...env, VOID_ELEVENLABS_TTS: "0" }, paid: null };
}

function create(env: NodeJS.ProcessEnv, defer: (work: Promise<unknown>) => void) {
  const { hosted, live, port } = webSettings(env);
  if (hosted && !env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL é obrigatória na hospedagem: o disco da função não persiste.");
  let filename = ":memory:";
  if (!env.DATABASE_URL?.trim()) {
    const database = webDatabasePath(env, live);
    if (database.directory) mkdirSync(database.directory, { recursive: true });
    if (database.legacy) {
      console.log("VOID: há um banco da 0.1 em " + database.legacy + "; o servidor agora usa " + database.filename +
        " (nada foi migrado). Para usar o antigo, defina VOID_WEB_DB.");
    }
    filename = database.filename;
  }
  const key = env.OPENROUTER_API_KEY?.trim();
  const runtime = createWebRuntime({
    live: live && !rehearsing(env), ...(rehearsing(env) ? { rehearsal: rehearse } : {}), ...spending(env), filename, periodicPurge: !hosted,
    // A preview's database is a copy of production's: there the reminders would be spoken a second time.
    secretary: { readOnly: deployment(env) === "preview" },
    ...(key ? { key } : {}),
    ...(env.VOID_WEB_MAX_CALLS === undefined ? {} : { maxCalls: Number(env.VOID_WEB_MAX_CALLS) }),
  });
  const auth = webAuthSettings(env);
  if (auth && !createAuth(auth, runtime.auth, hosted).configured) {
    console.warn("VOID: login exigido, mas VOID_AUTH_PASSWORD_HASH ou VOID_SESSION_SECRET falta ou está inválida; a API recusa tudo.");
  }
  return createWebHandler(runtime, {
    hosted, port: () => port, defer, auth, passkeys: passkeySettings(env, hosted, port),
    turnLimitMs: turnLimit(env.VOID_TURN_LIMIT_SECONDS, hosted),
    cronSecret: env.CRON_SECRET?.trim(),
  });
}

// One runtime per process, also when Next evaluates this module again (development reloads).
const shared = globalThis as typeof globalThis & { voidWebHandler?: (request: Request) => Promise<Response> };

/** The API of this process, built from the environment on the first request. */
export function webHandlerFromEnv(defer: (work: Promise<unknown>) => void): (request: Request) => Promise<Response> {
  return shared.voidWebHandler ??= create(process.env, defer);
}

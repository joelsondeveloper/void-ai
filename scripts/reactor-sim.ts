/**
 * The reactor's simulator (hardware/reator, stage F1): the same HTTP conversation the ESP32 will have with the VOID,
 * from this computer, before the board exists.
 *
 *   npm run reator:sim -- --server http://localhost:3000 pair 123456     six digits from Painel → Parear
 *   npm run reator:sim -- say frase.wav                                    a 16 kHz mono 16-bit WAV, as the reactor records
 *   npm run reator:sim -- text "que horas são"                             a phrase already transcribed (private mode)
 *   npm run reator:sim -- hello
 *
 * The answer's voice is saved as resposta-N.wav next to the input (the reactor plays the same PCM). The device token
 * is kept in ~/.void/reator-sim.json, readable only by this user, and is never printed.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { wav } from "../src/reactor/stt.js";

interface Saved { server: string; token: string; deviceId: string }
const file = join(homedir(), ".void", "reator-sim.json");

function load(): Saved {
  if (!existsSync(file)) throw new Error("Sem pareamento. Rode: reator:sim -- --server <url> pair <6 dígitos>");
  return JSON.parse(readFileSync(file, "utf8")) as Saved;
}

/** The samples of a 16 kHz mono 16-bit PCM WAV; anything else is refused with what to convert it to. */
export function pcmOf(bytes: Buffer): Uint8Array {
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") throw new Error("Não é um WAV.");
  let offset = 12, format: { channels: number; rate: number; bits: number; code: number } | undefined;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      format = { code: bytes.readUInt16LE(offset + 8), channels: bytes.readUInt16LE(offset + 10),
        rate: bytes.readUInt32LE(offset + 12), bits: bytes.readUInt16LE(offset + 22) };
    } else if (id === "data") {
      if (!format || format.code !== 1 || format.channels !== 1 || format.rate !== 16_000 || format.bits !== 16) {
        throw new Error("O WAV precisa ser PCM 16 kHz, mono, 16 bits. Ex.: ffmpeg -i entrada -ar 16000 -ac 1 -c:a pcm_s16le frase.wav");
      }
      return new Uint8Array(bytes.subarray(offset + 8, offset + 8 + size));
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error("WAV sem dados.");
}

async function post(saved: Pick<Saved, "server"> & { token?: string }, path: string, payload: object | Uint8Array, headers: Record<string, string> = {}) {
  const raw = payload instanceof Uint8Array;
  const response = await fetch(saved.server.replace(/\/$/, "") + path, {
    method: "POST",
    headers: { "content-type": raw ? "audio/L16; rate=16000" : "application/json",
      ...(saved.token ? { authorization: "Bearer " + saved.token } : {}), ...headers },
    body: (raw ? payload : JSON.stringify(payload)) as BodyInit,
  });
  return response;
}

async function failIfBad(response: Response) {
  if (response.ok) return;
  const text = await response.text();
  let message = text;
  try { message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text; } catch { /* plain text */ }
  throw new Error(`HTTP ${response.status}: ${message}`);
}

async function conversation(saved: Saved, id: string, out: string) {
  const started = performance.now();
  let state: { status: string; text?: string; parts?: number } = { status: "running" };
  while (state.status === "running") {
    await new Promise((resolve) => { setTimeout(resolve, 400); });
    const response = await post(saved, "/api/reator/reply", { id });
    await failIfBad(response);
    state = await response.json() as typeof state;
  }
  console.log(`[${state.status}] em ${Math.round(performance.now() - started)} ms`);
  if (state.text) console.log("VOID: " + state.text);
  for (let part = 0; part < (state.parts ?? 0); part++) {
    const voiceStarted = performance.now();
    const response = await post(saved, "/api/reator/voice", { id, part });
    if (!response.ok) { console.log(`voz parte ${part}: HTTP ${response.status}`); break; }
    const pcm = new Uint8Array(await response.arrayBuffer());
    const target = join(dirname(out), `resposta-${part}.wav`);
    writeFileSync(target, wav(pcm));
    console.log(`voz parte ${part}: ${(pcm.byteLength / 32_000).toFixed(1)} s em ${Math.round(performance.now() - voiceStarted)} ms → ${basename(target)}`);
  }
}

async function main(args: string[]) {
  const at = args.indexOf("--server");
  const server = at >= 0 ? args.splice(at, 2)[1] : undefined;
  const [command, value] = args;
  if (command === "pair") {
    if (!server || !value || !/^\d{6}$/.test(value)) throw new Error("Uso: reator:sim -- --server <url> pair <6 dígitos>");
    const response = await post({ server }, "/api/desktop/link/pair", { code: value, name: "Reator simulador", platform: "reactor", capabilities: [] });
    await failIfBad(response);
    const paired = await response.json() as { token: string; deviceId: string };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ server, token: paired.token, deviceId: paired.deviceId }), { mode: 0o600 });
    try { chmodSync(file, 0o600); } catch { /* Windows */ }
    console.log(`Pareado como ${paired.deviceId}. Token guardado em ${file}.`);
    return;
  }
  const saved = load();
  if (command === "hello") {
    const response = await post(saved, "/api/reator/hello", { firmware: "sim" });
    await failIfBad(response);
    console.log(await response.json());
  } else if (command === "say" && value) {
    const pcm = pcmOf(readFileSync(value));
    const id = randomUUID();
    const started = performance.now();
    const response = await post(saved, "/api/reator/turn", pcm, { "x-turn-id": id });
    await failIfBad(response);
    const heard = await response.json() as { heard: string; engine?: string };
    console.log(`Ouvido (${heard.engine ?? "?"}, ${Math.round(performance.now() - started)} ms): ${heard.heard || "(nada)"}`);
    if (heard.heard) await conversation(saved, id, value);
  } else if (command === "text" && value) {
    const id = randomUUID();
    const response = await post(saved, "/api/reator/turn", { id, text: value });
    await failIfBad(response);
    await conversation(saved, id, join(process.cwd(), "texto"));
  } else {
    throw new Error("Comandos: pair <6 dígitos>, hello, say <frase.wav>, text \"frase\"");
  }
}

if (process.argv[1] && /reactor-sim\.ts$/.test(process.argv[1])) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

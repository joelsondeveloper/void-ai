/**
 * Stage F2 of the reactor (hardware/reator): latency and accuracy of each speech-to-text engine on Joelson's own
 * recordings, before choosing thresholds and before the board exists.
 *
 *   npm run reator:stt -- [pasta] [--local "whisper-cli -m ggml-small.bin -l pt -nt -f {wav}"]
 *
 * The folder (default ~/.void/gravacoes-reator, never inside the repository) holds pairs: frase.wav (16 kHz mono 16-bit)
 * and frase.txt with what was said. Each configured engine transcribes every phrase: Groq and Cloudflare from the keys
 * in the local .env (the same names as on Vercel), and Whisper on this PC when --local gives its command, with {wav}
 * where the file goes. The audio goes only to the engines configured; the report prints text, never keys.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { type SpeechToText, sttEngines } from "../src/reactor/stt.js";
import { pcmOf } from "./reactor-sim.js";

const run = promisify(execFile);

/** Lowercase words without punctuation or accents: what WER compares. */
export function words(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
}

/** Word error rate: (substitutions + deletions + insertions) / words said. */
export function wer(said: string, heard: string): number {
  const a = words(said), b = words(heard);
  if (!a.length) return b.length ? 1 : 0;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length]! / a.length;
}

/** Whisper on this PC through a command line (whisper.cpp's whisper-cli, faster-whisper's CLI…). */
export function localStt(command: string, path: () => string): SpeechToText {
  return {
    name: "pc",
    async transcribe() {
      const [program, ...args] = command.match(/"[^"]*"|\S+/g)!.map((part) => part.replace(/^"|"$/g, ""));
      const { stdout } = await run(program!, args.map((arg) => arg.replace("{wav}", path())), { timeout: 60_000, windowsHide: true });
      return stdout.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
    },
  };
}

async function main(args: string[]) {
  const at = args.indexOf("--local");
  const local = at >= 0 ? args.splice(at, 2)[1] : undefined;
  const folder = args[0] ?? join(homedir(), ".void", "gravacoes-reator");
  if (!existsSync(folder)) throw new Error(`Pasta ${folder} não existe. Grave pares frase.wav + frase.txt lá.`);
  let current = "";
  const engines = [...sttEngines(process.env), ...(local ? [localStt(local, () => current)] : [])];
  if (!engines.length) throw new Error("Nenhum motor: ponha GROQ_API_KEY e/ou CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_AI_TOKEN no .env local, ou use --local.");
  const phrases = readdirSync(folder).filter((name) => name.endsWith(".wav") && existsSync(join(folder, name.replace(/\.wav$/, ".txt"))));
  if (!phrases.length) throw new Error("Nenhum par frase.wav + frase.txt na pasta.");
  const totals = new Map<string, { ms: number[]; wer: number[]; failed: number }>();
  for (const name of phrases) {
    current = join(folder, name);
    const pcm = pcmOf(readFileSync(current));
    const said = readFileSync(current.replace(/\.wav$/, ".txt"), "utf8").trim();
    console.log(`\n${name} (${(pcm.byteLength / 32_000).toFixed(1)} s): "${said}"`);
    for (const engine of engines) {
      const total = totals.get(engine.name) ?? { ms: [], wer: [], failed: 0 };
      totals.set(engine.name, total);
      const started = performance.now();
      try {
        const heard = await engine.transcribe(pcm, new AbortController().signal);
        const ms = Math.round(performance.now() - started);
        const error = wer(said, heard);
        total.ms.push(ms); total.wer.push(error);
        console.log(`  ${engine.name.padEnd(10)} ${String(ms).padStart(5)} ms  WER ${(error * 100).toFixed(0).padStart(3)}%  "${heard}"`);
      } catch (error) {
        total.failed++;
        console.log(`  ${engine.name.padEnd(10)} falhou: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const median = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]! : NaN;
  const p95 = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * 0.95) - 1)]! : NaN;
  console.log("\nmotor       frases  falhas  latência p50/p95   WER médio");
  for (const [name, total] of totals) {
    const meanWer = total.wer.reduce((sum, value) => sum + value, 0) / (total.wer.length || 1);
    console.log(`${name.padEnd(10)} ${String(total.ms.length).padStart(7)} ${String(total.failed).padStart(7)}  ${String(median(total.ms)).padStart(6)} / ${String(p95(total.ms)).padStart(6)} ms   ${(meanWer * 100).toFixed(1)}%`);
  }
}

if (process.argv[1] && /reactor-stt-bench\.ts$/.test(process.argv[1])) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

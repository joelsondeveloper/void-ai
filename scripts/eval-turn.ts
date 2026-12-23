// Voice plan, Phase 3: Smart Turn as VOID runs it (src/web/voice-turn.ts, onnxruntime-web) on labeled samples: the
// folder written by scripts/fetch-turn-eval.py (WAVs at 16 kHz and meta.json with "complete" per file).
//   node --import tsx scripts/eval-turn.ts <folder> [threshold]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ort from "onnxruntime-web/wasm";
import { decodeWav } from "../src/web/voice-pcm.ts";
import { SmartTurn } from "../src/web/voice-turn.ts";
import type { OrtLike } from "../src/web/voice-vad.ts";

const [folder, rawThreshold] = process.argv.slice(2);
if (!folder) throw new Error("uso: eval-turn.ts <pasta> [limiar]");
const threshold = Number(rawThreshold ?? 0.5);
ort.env.wasm.numThreads = 1;
const model = await SmartTurn.load(ort as unknown as OrtLike, readFileSync("web/public/models/smart-turn-v3.2-cpu.onnx"));
const meta = JSON.parse(readFileSync(join(folder, "meta.json"), "utf8")) as { file: string; complete: boolean }[];
let tp = 0, tn = 0, fp = 0, fn = 0;
const times: number[] = [];
for (const sample of meta) {
  const started = performance.now();
  const prob = await model.complete(decodeWav(readFileSync(join(folder, sample.file))).samples);
  times.push(performance.now() - started);
  if (prob >= threshold) { if (sample.complete) tp++; else fp++; } else if (sample.complete) fn++; else tn++;
}
times.sort((a, b) => a - b);
const pct = (part: number, whole: number) => (whole ? (part / whole) * 100 : 0).toFixed(1) + "%";
console.log(`${meta.length} amostras, limiar ${threshold}: acerto ${pct(tp + tn, meta.length)}`
  + ` · "terminou" cedo demais (falso positivo) ${pct(fp, fp + tn)} · "continua" quando acabou ${pct(fn, fn + tp)}`
  + ` · ${Math.round(times[times.length >> 1]!)} ms por avaliação (p95 ${Math.round(times[Math.floor(times.length * 0.95)]!)})`);

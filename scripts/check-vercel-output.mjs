// Checks what `vercel build` produced: the API function carries the files it reads at run time and its time limit,
// the cron is registered, and nothing private went along. Run in CI, on Linux, as the host builds.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const output = ".vercel/output";
const read = (path) => JSON.parse(readFileSync(join(output, path), "utf8"));
const failures = [];
const expect = (condition, message) => { if (!condition) failures.push(message); };

const config = read("config.json");
expect(config.crons?.some(({ path }) => path === "/api/cron/purge"), "o cron diário não está registrado");

const folder = "functions/api/[...path].func";
expect(existsSync(join(output, folder)), "não há função para /api");
if (existsSync(join(output, folder))) {
  const settings = read(folder + "/.vc-config.json");
  const files = Object.keys(settings.filePathMap ?? {});
  expect(/^nodejs22/.test(settings.runtime ?? ""), "runtime: " + settings.runtime);
  expect(settings.maxDuration === 300, "maxDuration: " + settings.maxDuration);
  for (const wanted of ["src/conversation/personality.md", "src/web/preview-worker.mjs", "src/web/preview-frame.mjs",
    "migrations/postgres/001_init.sql", "migrations/postgres/004_environment.sql", "node_modules/esbuild/lib/main.js",
    "node_modules/@esbuild/linux-x64/bin/esbuild", "node_modules/react-dom/package.json",
    "node_modules/react-reconciler/package.json", "node_modules/scheduler/package.json", "node_modules/pg/package.json"]) {
    expect(files.some((file) => file === wanted || file.endsWith("/" + wanted)), "falta no pacote: " + wanted);
  }
  const private_ = files.filter((file) => /(^|\/)\.env($|\.(?!example))|(^|\/)\.data\/|\.sqlite/.test(file));
  expect(!private_.length, "arquivos privados no pacote: " + private_.join(", "));
  console.log(`função /api: ${files.length} arquivos, ${settings.runtime}, maxDuration ${settings.maxDuration}`);
}

// Voice plan, Phase 2: the VAD's model and runtime are served by the app itself.
for (const file of ["models/silero_vad_16k_op15.onnx", "models/smart-turn-v3.2-cpu.onnx", "models/campplus-zh-en-advanced.onnx", "models/wake-mel-spectrogram.onnx", "models/wake-speech-embedding.onnx", "models/ort/ort-wasm-simd-threaded.wasm", "models/ort/ort-wasm-simd-threaded.mjs"]) {
  expect(existsSync(join(output, "static", file)), "falta o arquivo estático " + file);
}

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("Saída da Vercel conferida.");

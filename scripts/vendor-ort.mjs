// Voice plan, Phase 2: onnxruntime-web's WebAssembly runtime, served by the app itself (CSP 'self', nothing from a CDN).
// Copied from node_modules at build time, so the version is the one in package-lock.json and nothing binary is in Git.
// Only the plain SIMD build: one thread (no cross-origin isolation), no WebGPU, no JSPI.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// The package exports no package.json; its main entry lives in dist/ next to the WebAssembly files.
const dist = dirname(createRequire(import.meta.url).resolve("onnxruntime-web"));
const target = "web/public/models/ort";
mkdirSync(target, { recursive: true });
for (const file of ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) copyFileSync(join(dist, file), join(target, file));
console.log("onnxruntime-web copiado para " + target);

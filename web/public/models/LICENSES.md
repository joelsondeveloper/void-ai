# Modelos de voz do VOID

Modelos auto-hospedados (servidos pela própria origem, CSP `'self'`), usados no navegador pelo plano de voz
(`docs/research/voice-owner.md`, adendo "só soluções gratuitas"). Cada modelo entra com a licença conferida no
repositório oficial e a atribuição que ela pedir.

| Arquivo | Modelo | Origem | Licença | Fase |
|---|---|---|---|---|
| `silero_vad_16k_op15.onnx` | Silero VAD v6.3 (16 kHz, opset 15) | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) `src/silero_vad/data/`, tag `v6.3` (blob `5c410bd6`, SHA-256 `59892301…b354b`) | MIT (Copyright (c) 2020-present Silero Team) | 2 · VAD |
| `smart-turn-v3.2-cpu.onnx` | Smart Turn v3.2 (int8, CPU) | [pipecat-ai/smart-turn](https://github.com/pipecat-ai/smart-turn), pesos no Hugging Face [pipecat-ai/smart-turn-v3](https://huggingface.co/pipecat-ai/smart-turn-v3) revisão `f766f81d`, SHA-256 `2bb02631…967e4f` | BSD-2-Clause (Copyright (c) 2024–2025, Daily), no repositório e no cartão do modelo | 3 · fim de turno |
| `ort/ort-wasm-simd-threaded.{wasm,mjs}` | runtime onnxruntime-web 1.31.1 | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime), npm `onnxruntime-web`; copiado no build por `scripts/vendor-ort.mjs`, fora do Git | MIT (Copyright (c) Microsoft Corporation) | 2 · VAD |

A máquina de estados do VAD (`src/web/voice-vad.ts`) segue o algoritmo documentado do
[@ricky0123/vad-web](https://github.com/ricky0123/vad) (ISC); o pacote não é usado.

Cache: os `.onnx` ficam 30 dias no navegador (`web/next.config.mjs`), então **um modelo novo entra com outro nome de
arquivo**, nunca por cima do antigo. Os arquivos do onnxruntime ficam um dia. Nada disso é baixado com as flags de voz
desligadas.

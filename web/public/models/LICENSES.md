# Modelos de voz do VOID

Modelos auto-hospedados (servidos pela própria origem, CSP `'self'`), usados no navegador pelo plano de voz
(`docs/research/voice-owner.md`, adendo "só soluções gratuitas"). Cada modelo entra com a licença conferida no
repositório oficial e a atribuição que ela pedir.

| Arquivo | Modelo | Origem | Licença | Fase |
|---|---|---|---|---|
| `silero_vad_16k_op15.onnx` | Silero VAD v6.3 (16 kHz, opset 15) | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) `src/silero_vad/data/`, tag `v6.3` (blob `5c410bd6`, SHA-256 `59892301…b354b`) | MIT (Copyright (c) 2020-present Silero Team) | 2 · VAD |
| `smart-turn-v3.2-cpu.onnx` | Smart Turn v3.2 (int8, CPU) | [pipecat-ai/smart-turn](https://github.com/pipecat-ai/smart-turn), pesos no Hugging Face [pipecat-ai/smart-turn-v3](https://huggingface.co/pipecat-ai/smart-turn-v3) revisão `f766f81d`, SHA-256 `2bb02631…967e4f` | BSD-2-Clause (Copyright (c) 2024–2025, Daily), no repositório e no cartão do modelo | 3 · fim de turno |
| `campplus-zh-en-advanced.onnx` | CAM++ zh/en "advanced" (3D-Speaker, 192 dimensões, fp32) | [modelscope/3D-Speaker](https://github.com/modelscope/3D-Speaker) (LICENSE Apache-2.0); pesos [iic/speech_campplus_sv_zh_en_16k-common_advanced](https://modelscope.cn/models/iic/speech_campplus_sv_zh_en_16k-common_advanced) (cartão: Apache License 2.0); ONNX do [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models) (Apache-2.0), SHA-256 `53cab20b…44574b` | Apache-2.0 | 4 · voz do dono |
| `wake-mel-spectrogram.onnx` | espectrograma mel do Hey Buddy (32 faixas, janela de 1,08 s), SHA-256 `ba2b0e0f…` | [painebenjamin/hey-buddy](https://github.com/painebenjamin/hey-buddy) (LICENSE Apache-2.0), commit `6e78d262`; arquivo do npm `hey-buddy-onnx` (Apache-2.0) | Apache-2.0 (Copyright Benjamin Paine) | 5 · wake word |
| `wake-speech-embedding.onnx` | "speech embedding" do Google (96 dimensões), em ONNX pelo Hey Buddy, SHA-256 `70d16429…` | mesmo repositório; modelo original [google/speech_embedding](https://www.kaggle.com/models/google/speech-embedding) (Apache-2.0) | Apache-2.0 | 5 · wake word |
| `void-wakeword.onnx` | a "cabeça" do "void" (MLP sobre 16 × 96), **ainda não está aqui**: sai do treino em `scripts/wakeword/` | treinado com falas sintéticas (abaixo) | o modelo treinado é do VOID; sem restrição herdada | 5 · wake word |
| `ort/ort-wasm-simd-threaded.{wasm,mjs}` | runtime onnxruntime-web 1.31.1 | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime), npm `onnxruntime-web`; copiado no build por `scripts/vendor-ort.mjs`, fora do Git | MIT (Copyright (c) Microsoft Corporation) | 2 · VAD |

**Só para treinar o "void"**, nos dois modelos (`void.onnx` e `void.tflite`); nada disso é servido, nem vai para o Git:

| O quê | Origem | Licença | Uso |
|---|---|---|---|
| Vozes pt-BR do Piper `cadu`, `faber`, `jeff` (medium) | [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices) `pt/pt_BR`; dados de treino conforme o `MODEL_CARD` de cada voz | conjuntos de dados CC0 (a voz `edresson` fica de fora: o cartão não diz a licença) | geram as falas sintéticas em português, positivas e negativas |
| `piper-phonemize` (`piper-phonemize-cross` 1.2.1) | [rhasspy/piper-phonemize](https://github.com/rhasspy/piper-phonemize) | MIT (usa o espeak-ng, GPL-3.0, só como ferramenta no Colab) | texto → fonemas; o pacote `piper-tts` (GPL) não é usado |
| Hey Buddy (código de treino, voz inglesa libritts) | [painebenjamin/hey-buddy](https://github.com/painebenjamin/hey-buddy) | Apache-2.0 | o treino e as falas em inglês |
| Embeddings prontos `training-medium`, `validation` | [painebenjamin/hey-buddy](https://huggingface.co/datasets/painebenjamin/hey-buddy) no Hugging Face | CC-BY-4.0 | negativos gerais |
| microWakeWord (código de treino e arquitetura) | [kahrendt/microWakeWord](https://github.com/kahrendt/microWakeWord), commit `4665173c` | Apache-2.0 | o treino do modelo do celular e do reator |
| TensorFlow 2.19.1 e `pymicro-features` | [tensorflow/tensorflow](https://github.com/tensorflow/tensorflow), [rhasspy/pymicro-features](https://github.com/rhasspy/pymicro-features) | Apache-2.0 | treino, conversão para TFLite e as 40 faixas de entrada |
| Ruídos do freesound, "commercial tiny" | [benjamin-paine/freesound-laion-640k-commercial-16khz-tiny](https://huggingface.co/datasets/benjamin-paine/freesound-laion-640k-commercial-16khz-tiny) | CC0, CC-BY ou CC-Sampling+, por arquivo | aumento: ruído |
| Músicas do FMA, "commercial full" | [benjamin-paine/free-music-archive-commercial-16khz-full](https://huggingface.co/datasets/benjamin-paine/free-music-archive-commercial-16khz-full) | licenças comerciais, por arquivo | aumento: música |
| Ecos de sala do MIT (Traer e McDermott, 2016) | [benjamin-paine/mit-impulse-response-survey-16khz](https://huggingface.co/datasets/benjamin-paine/mit-impulse-response-survey-16khz) | CC-BY-4.0 | aumento: sala |

Ficaram de fora: os negativos prontos do microWakeWord (`kahrendt/microwakeword`, **CC-BY-NC-4.0**) e qualquer
gravação do dono. Os embeddings prontos do Hey Buddy vêm de áudio público, inclusive fala de verdade.

A máquina de estados do VAD (`src/web/voice-vad.ts`) segue o algoritmo documentado do
[@ricky0123/vad-web](https://github.com/ricky0123/vad) (ISC); o pacote não é usado.

Cache: os `.onnx` ficam 30 dias no navegador (`web/next.config.mjs`), então **um modelo novo entra com outro nome de
arquivo**, nunca por cima do antigo. Os arquivos do onnxruntime ficam um dia. Nada disso é baixado com as flags de voz
desligadas.

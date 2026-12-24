# Origem das fixtures de voz

- `hey-buddy.wav`: a frase "hey buddy" (0,86 s, 16 kHz), decodificada de `examples/hey_buddy.mp3` do conjunto
  [painebenjamin/hey-buddy](https://huggingface.co/datasets/painebenjamin/hey-buddy) (CC-BY-4.0, Benjamin Paine).
- `hey-buddy-head.onnx`: a cabeça pré-treinada "hey buddy" do [Hey Buddy](https://github.com/painebenjamin/hey-buddy)
  (Apache-2.0), SHA-256 `dfeb1222…`. Faz o papel da cabeça "void" nos testes, até o modelo treinado chegar.
- `wake-reference.json`: saída do Hey Buddy em Python para `hey-buddy.wav` e `fala.wav` (`scripts/wakeword-reference.py`).
- As demais (`fala`, `silencio`, `ruido`, `ruido-fala`, `tv`, `eco`, `hesitacao`) são sintéticas, geradas por `scripts/voice-fixtures.ts` (Fase 1).

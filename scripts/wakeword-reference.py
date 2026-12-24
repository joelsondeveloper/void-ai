"""Reference numbers for tests/voice-wake.test.ts, from Hey Buddy's own Python code (heybuddy.embeddings).

Usage: python scripts/wakeword-reference.py MODELS_DIR > tests/fixtures/voice/wake-reference.json
MODELS_DIR holds hey-buddy.onnx (from benjamin-paine/hey-buddy); heybuddy downloads its own mel-spectrogram and
speech-embedding models, the same files the browser serves from web/public/models/.
Needs heybuddy, torch, onnxruntime and numpy. The browser code must give the same embeddings and probabilities.
"""
import json
import pathlib
import sys
import wave

import numpy as np
import onnxruntime
from heybuddy.embeddings import SpeechEmbeddings

FIXTURES = pathlib.Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "voice"
TARGET = int(1.44 * 16_000)


def read(name: str) -> np.ndarray:
    with wave.open(str(FIXTURES / name), "rb") as file:
        data = np.frombuffer(file.readframes(file.getnframes()), dtype=np.int16)
    return data.astype(np.float32) / 32768


def centred(audio: np.ndarray) -> np.ndarray:
    audio = audio[:TARGET]
    missing = TARGET - len(audio)
    return np.pad(audio, (missing // 2, missing - missing // 2))


def main() -> None:
    models = pathlib.Path(sys.argv[1])
    embeddings = SpeechEmbeddings()
    head = onnxruntime.InferenceSession(str(models / "hey-buddy.onnx"), providers=["CPUExecutionProvider"])
    name = head.get_inputs()[0].name
    out = {"source": "heybuddy.embeddings.SpeechEmbeddings + hey-buddy.onnx", "clips": {}}
    for clip in ["hey-buddy.wav", "fala.wav"]:
        audio = centred(read(clip))
        emb = embeddings([audio])[0].astype(np.float32)  # [16, 96]
        prob = float(np.ravel(head.run(None, {name: emb[None]})[0])[0])
        out["clips"][clip] = {"embeddings": [round(float(v), 5) for v in emb.ravel()], "probability": round(prob, 6)}
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()

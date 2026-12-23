# Voice plan, Phase 3: the reference for tests/fixtures/voice/whisper-features.json. The official Smart Turn inference
# (pipecat-ai/smart-turn inference.py) feeds the model with transformers' WhisperFeatureExtractor(chunk_length=8); this
# runs it on fixtures and keeps every 50th frame, which src/web/voice-turn.ts must match. Needs numpy and transformers
# (5.27.1 when written), no torch:
#   python scripts/whisper-features-reference.py tests/fixtures/voice/whisper-features.json tests/fixtures/voice/fala.wav tests/fixtures/voice/hesitacao.wav
import sys, wave, json, numpy as np
from transformers import WhisperFeatureExtractor
fe = WhisperFeatureExtractor(chunk_length=8)
out = {}
for path in sys.argv[2:]:
    w = wave.open(path); a = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
    m = 128000
    a = a[-m:] if len(a) > m else np.pad(a, (m - len(a), 0))
    f = fe(a, sampling_rate=16000, return_tensors="np", padding="max_length", max_length=m, truncation=True, do_normalize=True).input_features[0]
    out[path.split("/")[-1]] = {"shape": list(f.shape), "rows": f[:, ::50].round(5).tolist(), "mean": float(f.mean())}
json.dump(out, open(sys.argv[1], "w"))

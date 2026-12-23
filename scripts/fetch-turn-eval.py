# Voice plan, Phase 3: Portuguese samples of the official Smart Turn test set (pipecat-ai/smart-turn-data-v3.2-test,
# CC-BY-4.0) for scripts/eval-turn.ts. Kept out of Git (voices of other people, and size): writes WAVs and meta.json
# into a folder you choose. Needs numpy and soundfile:
#   python scripts/fetch-turn-eval.py <folder> 300
import json, sys, urllib.request, urllib.parse, io, soundfile as sf, numpy as np, wave, os
out = sys.argv[1]; want = int(sys.argv[2])
rows = []
for offset in range(0, want, 100):
    q = urllib.parse.urlencode({"dataset": "pipecat-ai/smart-turn-data-v3.2-test", "config": "default", "split": "train",
        "where": "\"language\"='por'", "offset": offset, "length": 100})
    d = json.load(urllib.request.urlopen("https://datasets-server.huggingface.co/filter?" + q))
    rows += d["rows"]
meta = []
for r in rows:
    row = r["row"]
    data = urllib.request.urlopen(row["audio"][0]["src"]).read()
    a, sr = sf.read(io.BytesIO(data), dtype="float32")
    if a.ndim > 1: a = a.mean(axis=1)
    assert sr == 16000, sr
    name = row["id"] + ".wav"
    with wave.open(os.path.join(out, name), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
        w.writeframes((np.clip(a, -1, 1) * 32767).astype(np.int16).tobytes())
    meta.append({"file": name, "complete": row["endpoint_bool"], "synthetic": row["synthetic"], "dataset": row["dataset"],
                 "midfiller": row["midfiller"], "endfiller": row["endfiller"], "seconds": round(len(a) / 16000, 2)})
json.dump(meta, open(os.path.join(out, "meta.json"), "w"), indent=1)
print(len(meta), sum(m["complete"] for m in meta), "complete;", sum(not m["synthetic"] for m in meta), "human")

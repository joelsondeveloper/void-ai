import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as ort from "onnxruntime-web/wasm";
import { centroid, cosine, fbankBins, fbankFrames, kaldiFbank, OwnerModel, unit } from "../src/web/voice-owner.ts";
import { decodeWav } from "../src/web/voice-pcm.ts";
import type { OrtLike } from "../src/web/voice-vad.ts";

// Voice plan, Phase 4: the owner's voice. The model's input against kaldi-native-fbank (what the official ONNX export
// is fed with), and the real CAM++ in onnxruntime-web against the same model in Python.

type Reference = Record<string, { frames: number; rows: Record<string, number[]>; voiceprint: number[] }>;
const reference = JSON.parse(readFileSync("tests/fixtures/voice/owner-reference.json", "utf8")) as Reference;
const fixture = (file: string) => decodeWav(readFileSync(`tests/fixtures/voice/${file}`)).samples;

test("Kaldi's filter bank matches kaldi-native-fbank to 1e-3 (25 ms frames, 10 ms shift, 80 bins)", () => {
  for (const [file, expected] of Object.entries(reference)) {
    const audio = fixture(file);
    const features = kaldiFbank(audio);
    assert.equal(fbankFrames(audio.length), expected.frames, file);
    assert.equal(features.length, expected.frames * fbankBins);
    let worst = 0;
    for (const [frame, row] of Object.entries(expected.rows)) {
      row.forEach((value, band) => { worst = Math.max(worst, Math.abs(features[Number(frame) * fbankBins + band]! - value)); });
    }
    assert.ok(worst < 1e-3, `${file}: largest difference ${worst}`);
  }
});

test("the comparison: unit vectors, the centroid, the cosine", () => {
  const a = unit([3, 4]);
  assert.deepEqual([...a].map((v) => Number(v.toFixed(3))), [0.6, 0.8]);
  assert.ok(Math.abs(cosine(a, a) - 1) < 1e-6);
  assert.ok(Math.abs(cosine(unit([1, 0]), unit([0, 1]))) < 1e-6);
  const c = centroid([unit([1, 0]), unit([0, 1])]);
  assert.ok(Math.abs(c[0]! - Math.SQRT1_2) < 1e-6 && Math.abs(c[1]! - Math.SQRT1_2) < 1e-6);
});

test("CAM++ in onnxruntime-web gives the same voiceprint as the model in Python (cosine > 0.999)", async () => {
  ort.env.wasm.numThreads = 1;
  const model = await OwnerModel.load(ort as unknown as OrtLike, readFileSync("web/public/models/campplus-zh-en-advanced.onnx"));
  for (const [file, expected] of Object.entries(reference)) {
    const print = await model.voiceprint(fixture(file));
    assert.ok(print, file);
    assert.equal(print.length, 192);
    const similarity = cosine(print, expected.voiceprint);
    assert.ok(similarity > 0.999, `${file}: ${similarity}`);
  }
  assert.equal(await model.voiceprint(new Float32Array(4_000)), undefined, "a quarter of a second says nothing");
  await model.close();
});

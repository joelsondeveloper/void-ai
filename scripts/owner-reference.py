# Voice plan, Phase 4: the reference for tests/fixtures/voice/owner-reference.json. kaldi-native-fbank (what
# sherpa-onnx feeds the official CAM++ ONNX export) on fixtures, every 25th frame, and the model's unit voiceprint of
# each one (onnxruntime in Python). Needs numpy, soundfile, kaldi-native-fbank and onnxruntime:
#   python scripts/owner-reference.py web/public/models/campplus-zh-en-advanced.onnx tests/fixtures/voice/owner-reference.json tests/fixtures/voice/fala.wav tests/fixtures/voice/hesitacao.wav tests/fixtures/voice/tv.wav
import sys, json, numpy as np, soundfile as sf, kaldi_native_fbank as knf, onnxruntime as ort
model, out, files = sys.argv[1], sys.argv[2], sys.argv[3:]
s = ort.InferenceSession(model); ref = {}
for f in files:
    a, sr = sf.read(f, dtype='float32'); assert sr == 16000
    o = knf.FbankOptions(); o.frame_opts.dither = 0; o.frame_opts.samp_freq = 16000; o.mel_opts.num_bins = 80
    k = knf.OnlineFbank(o); k.accept_waveform(16000, a.tolist()); k.input_finished()
    x = np.stack([k.get_frame(i) for i in range(k.num_frames_ready)])
    e = s.run(None, {'x': (x - x.mean(0))[None].astype('float32')})[0][0]; e = e / np.linalg.norm(e)
    ref[f.split('/')[-1]] = dict(frames=int(x.shape[0]), rows={str(t): [round(float(v), 5) for v in x[t]] for t in range(0, x.shape[0], 25)}, voiceprint=[round(float(v), 6) for v in e])
json.dump(ref, open(out, 'w'))

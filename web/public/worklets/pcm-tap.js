/**
 * VOID's PCM tap (voice plan, Phase 1). Runs in the audio thread on the one microphone the page opened: resamples
 * the context rate to 16 kHz mono and posts frames of 512 samples (~32 ms, the frame of Silero VAD v5) with their RMS.
 * Same algorithm as Resampler and Framer in src/web/voice-pcm.ts, which the tests check. Nothing here leaves the page.
 */
const targetRate = 16000;
const frameSize = 512;

/** A second-order Butterworth low-pass (RBJ biquad). */
function biquad(cutoff, rate) {
  const w = 2 * Math.PI * cutoff / rate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * Math.SQRT1_2), a0 = 1 + alpha;
  const b0 = (1 - cos) / 2 / a0, b1 = (1 - cos) / a0, b2 = b0, a1 = -2 * cos / a0, a2 = (1 - alpha) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  return (x) => {
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  };
}

class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / targetRate;
    // Fourth order at 0.4 × 16 kHz before decimating, as Resampler does.
    this.filters = sampleRate > targetRate ? [biquad(0.4 * targetRate, sampleRate), biquad(0.4 * targetRate, sampleRate)] : [];
    this.position = 0;
    this.previous = 0;
    this.frame = new Float32Array(frameSize);
    this.filled = 0;
    this.open = true;
    this.port.onmessage = (event) => { if (event.data === "close") this.open = false; };
    this.port.postMessage({ type: "ready", rate: sampleRate });
  }

  emit(value) {
    this.frame[this.filled++] = value;
    if (this.filled < frameSize) return;
    let sum = 0;
    for (let i = 0; i < frameSize; i++) sum += this.frame[i] * this.frame[i];
    const frame = this.frame;
    this.port.postMessage({ type: "frame", samples: frame, rms: Math.sqrt(sum / frameSize), time: currentTime }, [frame.buffer]);
    this.frame = new Float32Array(frameSize);
    this.filled = 0;
  }

  process(inputs) {
    if (!this.open) return false;
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      let current = channel[i];
      for (let f = 0; f < this.filters.length; f++) current = this.filters[f](current);
      while (this.position <= 1) {
        this.emit(this.previous + (current - this.previous) * this.position);
        this.position += this.step;
      }
      this.position -= 1;
      this.previous = current;
    }
    return true;
  }
}

registerProcessor("void-pcm-tap", PcmTap);

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { AudioEngine } from "../web/app/audio-engine.js";
import { MicSession } from "../web/app/mic-session.js";

function install(t: TestContext, name: "AudioContext" | "webkitAudioContext") {
  const made: ContextMock[] = [];
  class ContextMock {
    state = "suspended"; refuse = false; disconnected = 0; level = 0;
    constructor() { made.push(this); }
    async resume() { if (!this.refuse) this.state = "running"; }
    async close() { this.state = "closed"; }
    createAnalyser() { return { fftSize: 0, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(this.level) }; }
    createMediaStreamSource() { return { connect() {}, disconnect: () => { this.disconnected++; } }; }
  }
  for (const key of ["AudioContext", "webkitAudioContext"]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: key === name ? ContextMock : undefined });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  return made;
}

test("every user of sound gets the same context, also where only webkitAudioContext exists", async (t) => {
  const made = install(t, "webkitAudioContext");
  const engine = new AudioEngine();
  assert.equal(engine.running, undefined);
  const first = engine.unlock();
  assert.equal(await first.ready, true);
  assert.equal(engine.unlock().context, first.context);
  assert.equal(engine.running, first.context);
  assert.equal(made.length, 1);
});

test("a context that does not start, or that the system closed, is replaced at the next touch", async (t) => {
  const made = install(t, "AudioContext");
  const engine = new AudioEngine();
  const first = engine.unlock();
  await first.ready;
  made[0]!.state = "closed";
  const second = engine.unlock();
  assert.notEqual(second.context, first.context);
  engine.discard(second.context);
  assert.equal(made[1]!.state, "closed");
  assert.equal(engine.running, undefined);
  engine.unlock();
  assert.equal(made.length, 3);
});

test("without Web Audio, unlock throws instead of pretending", (t) => {
  install(t, "AudioContext");
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: undefined });
  assert.throws(() => new AudioEngine().unlock());
});

test("a microphone session reports its level and its events, and closing stops the track but not the context", async (t) => {
  const made = install(t, "AudioContext");
  const { context, ready } = new AudioEngine().unlock();
  await ready;
  let stopped = 0;
  const track = Object.assign(new EventTarget(), { readyState: "live", stop() { stopped++; } });
  const events: string[] = [];
  const mic = new MicSession({ getTracks: () => [track], getAudioTracks: () => [track] } as never, context,
    { muted: () => events.push("muted"), unmuted: () => events.push("unmuted"), ended: () => events.push("ended") });
  made[0]!.level = 0.5;
  assert.equal(mic.level(), 0.5);
  for (const name of ["mute", "unmute", "ended"]) track.dispatchEvent(new Event(name));
  assert.deepEqual(events, ["muted", "unmuted", "ended"]);
  mic.close();
  assert.deepEqual([stopped, made[0]!.disconnected, context.state], [1, 1, "running"]);
});

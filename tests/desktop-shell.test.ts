import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { setImmediate, setTimeout as sleep } from "node:timers/promises";
import { followCore, missesAwake, missesInARow, pageAway, RecognizerWatch, type ShellReport } from "../web/app/desktop-shell.js";
import { coreParams, dockedOff } from "../web/app/particle-core.js";
import { VoiceInput, type InputState } from "../web/app/voice-input.js";

function globals(t: TestContext, values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
}

function watch(online: boolean[]) {
  const reports: string[] = [];
  const waits: (() => void)[] = [];
  let resumed = 0;
  const watcher = new RecognizerWatch({
    online: async () => online.length > 1 ? online.shift()! : online[0]!,
    report: (reason) => { reports.push(reason); }, resume: () => { resumed++; },
    wait: (run) => { waits.push(run); return 0 as unknown as ReturnType<typeof setTimeout>; },
  });
  return { watcher, reports, waits, resumed: () => resumed };
}

test("a hidden page is away in a browser and not inside the PC app", (t) => {
  globals(t, { document: { hidden: true } });
  assert.equal(pageAway(), true);
  globals(t, { voidDesktop: { listening: true, report() {} } });
  assert.equal(pageAway(), false);
});

test("the watch reports a recognizer fault once the server answers, never a permission or microphone problem", async () => {
  const { watcher, reports } = watch([true]);
  for (const reason of ["not-allowed", "start · NotAllowedError", "audio-capture"]) watcher.failed(reason);
  await setImmediate();
  assert.deepEqual(reports, []);
  watcher.failed("network");
  await setImmediate();
  watcher.failed("service-not-allowed");
  await setImmediate();
  assert.deepEqual(reports, ["network", "service-not-allowed"]);
});

test("without internet nothing is reported: the listening comes back when the server answers", async () => {
  const { watcher, reports, waits, resumed } = watch([false, false, true]);
  watcher.failed("network");
  await setImmediate();
  assert.equal(waits.length, 1);
  waits[0]!();
  await setImmediate();
  assert.equal(resumed(), 0);
  assert.equal(waits.length, 2, "still offline: asks again later");
  waits[1]!();
  await setImmediate();
  assert.equal(resumed(), 1);
  assert.deepEqual(reports, []);
});

test("sound without words: three in a row awake, many more asleep, and any text starts over", async () => {
  const { watcher, reports } = watch([true]);
  for (let i = 1; i < missesAwake; i++) watcher.missed(true);
  watcher.heard();
  for (let i = 1; i < missesAwake; i++) watcher.missed(true);
  await setImmediate();
  assert.deepEqual(reports, []);
  watcher.missed(true);
  await setImmediate();
  assert.equal(reports.length, 1);
  for (let i = 1; i < missesInARow; i++) watcher.missed(false);
  await setImmediate();
  assert.equal(reports.length, 1, "a noisy room does not open Edge that fast");
  watcher.missed(false);
  await setImmediate();
  assert.equal(reports.length, 2);
});

test("a closed watch reports nothing, even from a check already on its way", async () => {
  const { watcher, reports } = watch([true]);
  watcher.failed("network");
  watcher.close();
  await setImmediate();
  assert.deepEqual(reports, []);
});

function app(t: TestContext, { hidden = false, shell = true } = {}) {
  const reports: ShellReport[] = [];
  const recognitions: Recognition[] = [];
  class Recognition {
    lang = ""; continuous = false; interimResults = false; maxAlternatives = 1;
    onstart: (() => void) | null = null; onend: (() => void) | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onresult: ((event: never) => void) | null = null;
    start() { recognitions.push(this); this.onstart?.(); }
    stop() { this.onend?.(); }
    abort() {}
  }
  class Audio {
    state = "running";
    async resume() {} async close() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0) }; }
  }
  const track = Object.assign(new EventTarget(), { readyState: "live", stop() {} });
  const page = { hidden };
  globals(t, {
    window: { isSecureContext: true, AudioContext: Audio }, document: page, AudioContext: Audio,
    navigator: { permissions: { query: async () => ({ state: "granted" }) },
      mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } },
    ...(shell ? { voidDesktop: { listening: true, report: (report: ShellReport) => { reports.push(report); } } } : {}),
  });
  let state!: InputState;
  const input = new VoiceInput(Recognition as never, (next) => { state = next; }, () => {}, () => {});
  t.after(() => input.dispose());
  return { input, reports, recognitions, page, state: () => state };
}

test("in the PC app the microphone opens with the page hidden; in a browser it does not", async (t) => {
  await t.test("app", async (t) => {
    const { input, state } = app(t, { hidden: true });
    await setImmediate();
    await input.startAutomatically();
    await setImmediate();
    assert.equal(state().phase, "wake");
  });
  await t.test("navegador", async (t) => {
    const { input, state } = app(t, { hidden: true, shell: false });
    await setImmediate();
    await input.startAutomatically();
    await setImmediate();
    assert.equal(state().mode, null);
  });
});

test("the page's own controls tell the tray; the tray's commands do not echo back", async (t) => {
  const { input, reports, state } = app(t);
  await setImmediate();
  input.start("hands-free");
  await setImmediate();
  input.turnOff();
  assert.deepEqual(reports, [{ type: "listening", on: true }, { type: "listening", on: false }]);
  await input.startAutomatically();
  assert.equal(state().mode, null, "off stays off");
  input.allow();
  await input.startAutomatically();
  await setImmediate();
  assert.equal(state().phase, "wake");
  input.turnOff("app");
  assert.equal(state().mode, null);
  assert.equal(reports.length, 2);
});

test("the service refusing every try (the WebView2 403) reaches the watch after the retries", async (t) => {
  const { input, recognitions, state } = app(t);
  const { watcher, reports } = watch([true]);
  input.watch = watcher;
  await setImmediate();
  await input.startAutomatically();
  await setImmediate();
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(reports, []);
    recognitions.at(-1)!.onerror?.({ error: "network" });
    // The next try comes 0.4, 0.8 and 1.2 s later.
    for (let waited = 0; i < 3 && recognitions.length < i + 2 && waited < 3_000; waited += 20) await sleep(20);
  }
  await setImmediate();
  assert.equal(recognitions.length, 4);
  assert.deepEqual(reports, ["network"]);
  assert.equal(state().mode, null, "the microphone is off");
});

test("the mini-VOID gets each state once, and the volume only while it is seen and there is a voice", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const reports: ShellReport[] = [];
  const shell = (mini?: boolean) => ({ listening: true, ...(mini === undefined ? {} : { mini }), report: (report: ShellReport) => { reports.push(report); } });
  const during = (mode: "sleep" | "listen" | "speak", mini?: boolean) => {
    reports.length = 0;
    const stop = followCore(shell(mini), mode, () => 0.5);
    t.mock.timers.tick(1_000);
    stop();
    const count = reports.length;
    t.mock.timers.tick(1_000);
    assert.equal(reports.length, count, "stopped");
    return count;
  };
  assert.equal(during("speak"), 0, "an app without the mini-VOID");
  assert.equal(during("speak", false), 1);
  assert.equal(during("sleep", true), 1);
  assert.equal(during("listen", true), 16);
  assert.equal(during("speak", true), 16);
  assert.deepEqual(reports.at(-1), { type: "core", mode: "speak", level: 0.5 });
  followCore(undefined, "speak", () => 1)();
});

test("the mini-VOID draws the same core as the page", () => {
  const rust = readFileSync("desktop-app/src-tauri/src/mini_core.rs", "utf8");
  const names = ["R", "spread", "spin", "bright", "breathe", "audio", "swirl", "burst", "ripple", "jitter", "size", "pull"] as const;
  // Asleep, the web's dust would be a smudge at this size: the mini has a dim ring of its own.
  const web = { ...coreParams, off: dockedOff };
  for (const mode of ["off", "listen", "think", "research", "speak", "error"] as const) {
    const line = new RegExp("Mode::" + mode[0]!.toUpperCase() + mode.slice(1) + " => \\[([^\\]]+)\\]").exec(rust);
    assert.deepEqual(line?.[1]?.split(",").map(Number), names.map((name) => web[mode][name]), mode);
  }
});

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { type StartApp, WindowsExecutor } from "../desktop/executor.js";

const calculator: StartApp = { name: "Calculadora", appId: "Calc" };
const spotify: StartApp = { name: "Spotify", appId: "Spotify" };

/** Windows' list of apps answers only when the test says so, and the clock is the test's. */
function pc(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const readings: { answer: (apps: StartApp[]) => void; fail: () => void }[] = [];
  const started: string[] = [];
  const executor = new WindowsExecutor({
    listApps: () => new Promise((resolve, reject) => { readings.push({ answer: resolve, fail: () => reject(new Error("PowerShell")) }); }),
    start: async (_file, args) => { started.push(args[0]!); },
  });
  const open = (name: string) => executor.run("app.open", { name });
  /** Lets everything that does not depend on a reading finish. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const pending = async (request: Promise<unknown>) => {
    let done = false;
    void request.then(() => { done = true; });
    await settle();
    return !done;
  };
  return { executor, readings, started, open, settle, pending, later: (minutes: number) => t.mock.timers.tick(minutes * 60_000) };
}

test("the list is read once behind the scenes, and a request during that reading waits for it", async (t) => {
  const { executor, readings, started, open, pending } = pc(t);
  executor.prepare();
  executor.prepare();
  assert.equal(readings.length, 1);
  const first = open("calculadora");
  const second = executor.run("spotify.open", {});
  assert.equal(await pending(first), true);
  readings[0]!.answer([calculator, spotify]);
  assert.deepEqual(await first, { ok: true, detail: "Abri Calculadora." });
  assert.deepEqual(await second, { ok: true, detail: "Abri o Spotify." });
  assert.deepEqual(started, ["shell:AppsFolder\\Calc", "spotify:"]);
  executor.prepare();
  await open("calculadora");
  assert.equal(readings.length, 1, "connecting again, or another request, reads nothing");
});

test("a failed reading breaks nothing: the next request, or the next connection, tries again", async (t) => {
  const { executor, readings, open, settle } = pc(t);
  executor.prepare();
  readings[0]!.fail();
  await settle();
  executor.prepare();
  assert.equal(readings.length, 2);
  readings[1]!.fail();
  await settle();
  const request = open("calculadora");
  assert.equal(readings.length, 3);
  readings[2]!.answer([calculator]);
  assert.equal((await request).ok, true);
});

test("an old list answers at once and is renewed behind, one reading at a time and only when asked", async (t) => {
  const { executor, readings, open, settle, later } = pc(t);
  executor.prepare();
  readings[0]!.answer([calculator]);
  await settle();
  later(9);
  await open("calculadora");
  assert.equal(readings.length, 1, "still fresh");
  later(600);
  await settle();
  assert.equal(readings.length, 1, "idle for hours: nothing runs by the clock");

  assert.equal((await open("calculadora")).ok, true, "without waiting for the reading");
  assert.equal((await open("calculadora")).ok, true);
  assert.equal(readings.length, 2, "one reading for both");
  readings[1]!.fail();
  await settle();
  assert.equal((await open("calculadora")).ok, true, "the old list outlives a failed renewal");
  assert.equal(readings.length, 3);
  readings[2]!.answer([]);
  await settle();
  assert.equal((await open("calculadora")).ok, true, "and an empty answer");
  readings[3]!.answer([calculator, spotify]);
  await settle();
  assert.equal((await executor.run("spotify.open", {})).ok, true, "the renewed list is the one in use");
  assert.equal(readings.length, 4);
});

test("an app installed just now is found: a miss reads once more before saying no", async (t) => {
  const { executor, readings, open, pending, settle } = pc(t);
  executor.prepare();
  readings[0]!.answer([calculator]);
  await settle();
  const music = executor.run("spotify.open", {});
  assert.equal(await pending(music), true);
  readings[1]!.answer([calculator, spotify]);
  assert.deepEqual(await music, { ok: true, detail: "Abri o Spotify." });

  const missing = open("photoshop");
  readings[2]!.answer([calculator]);
  assert.deepEqual(await missing, { ok: false, detail: 'não achei um app chamado "photoshop"' });
  const gone = executor.run("spotify.open", {});
  readings[3]!.fail();
  assert.deepEqual(await gone, { ok: false, detail: "o Spotify não está instalado neste PC" }, "a failed second look answers from the list at hand");
  assert.equal(readings.length, 4, "one more reading per miss, never two");
});

test("with no list yet, a miss does not read twice", async (t) => {
  const { readings, open } = pc(t);
  const missing = open("photoshop");
  readings[0]!.answer([calculator]);
  assert.equal((await missing).ok, false);
  assert.equal(readings.length, 1);
});

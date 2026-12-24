import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { featuresOf, needs } from "../src/web/parity.ts";

const page = "web/app";
const sources = (readdirSync(page, { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file)).map((file) => join(page, file));

test("the web uses nothing from the browser that nobody decided how the apps give (docs/parity.md)", () => {
  for (const file of sources) for (const feature of featuresOf(readFileSync(file, "utf8"))) {
    assert.ok(needs[feature], `${file} uses ${feature}: a WebView may not have it. Add it to src/web/parity.ts with who gives it in the app.`);
  }
});

test("what the apps give in place of the browser is still there", () => {
  for (const [feature, { android, pc = [] }] of Object.entries(needs)) {
    for (const { file, has } of [...android === "webview" ? [] : android, ...pc]) assert.ok(readFileSync(file, "utf8").includes(has), `${feature}: ${file} lost ${has}`);
  }
});

test("the page and the app speak the same messages", () => {
  const web = readFileSync("web/app/app-shell.ts", "utf8");
  const native = readFileSync("android-link/android/app/src/main/java/com/voidai/link/PageBridge.kt", "utf8");
  const sent = [...web.matchAll(/(?:send|ask)\("([^"]+)"/g)].map(([, name]) => name).sort();
  const known = [...native.matchAll(/^\s+"([\w.]+)" -> /gm)].map(([, name]) => name).sort();
  assert.deepEqual([...new Set(sent)], known);
});

test("a feature is found in code and not in a comment", () => {
  assert.deepEqual(featuresOf("// navigator.share\n/* WebSocket */ navigator.vibrate(1); new Audio(x)"), ["navigator.vibrate", "Audio"]);
});

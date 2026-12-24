import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The Colab notebook carries treinar_void.py inside it (it must run with nothing from the repository).
// After a change to the script: python scripts/wakeword/montar_notebook.py
test("the Colab notebook carries the current treinar_void.py, and pins numpy 1 and Hey Buddy's commit", () => {
  const notebook = JSON.parse(readFileSync("scripts/wakeword/void_wakeword_colab.ipynb", "utf8")) as { cells: { source: string[] }[] };
  const script = readFileSync("scripts/wakeword/treinar_void.py", "utf8").replace(/\r\n/g, "\n");
  const cells = notebook.cells.map((cell) => cell.source.join(""));
  const embedded = cells.find((cell) => cell.startsWith("%%writefile /content/treinar_void.py\n"));
  assert.ok(embedded, "the %%writefile cell");
  assert.equal(embedded.slice(embedded.indexOf("\n") + 1).trimEnd(), script.trimEnd(), "run montar_notebook.py");
  const install = cells.join("\n").split("\n").filter((line) => /^\s*!/.test(line)).join("\n");
  assert.match(install, /"numpy<2"/);
  assert.match(install, /hey-buddy@6e78d262/);
  assert.doesNotMatch(install, /piper-tts|microwakeword/i, "installs no GPL piper-tts, no CC-BY-NC negatives");
});

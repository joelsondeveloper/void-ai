import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The Colab notebook carries both training scripts inside it (it must run with nothing from the repository).
// After a change to either: python scripts/wakeword/montar_notebook.py
const notebook = JSON.parse(readFileSync("scripts/wakeword/void_wakeword_colab.ipynb", "utf8")) as { cells: { source: string[] }[] };
const cells = notebook.cells.map((cell) => cell.source.join(""));
const installs = cells.join("\n").split("\n").filter((line) => /^!uv pip install/.test(line));

for (const name of ["treinar_void.py", "treinar_micro.py"]) {
  test("the Colab notebook carries the current " + name, () => {
    const script = readFileSync("scripts/wakeword/" + name, "utf8").replace(/\r\n/g, "\n");
    const embedded = cells.find((cell) => cell.startsWith("%%writefile /content/" + name + "\n"));
    assert.ok(embedded, "the %%writefile cell");
    assert.equal(embedded.slice(embedded.indexOf("\n") + 1).trimEnd(), script.trimEnd(), "run montar_notebook.py");
  });
}

test("the notebook keeps Hey Buddy (numpy 1) and microWakeWord (numpy 2) apart, both pinned to a commit", () => {
  const browser = installs.filter((line) => line.includes("/content/hb/")).join("\n");
  const micro = installs.filter((line) => line.includes("/content/mww/")).join("\n");
  assert.match(browser, /"numpy<2"/);
  assert.match(browser, /"pyarrow<20"/, "a newer pyarrow needs numpy 2");
  assert.match(browser, /hey-buddy@6e78d262/);
  assert.match(micro, /"numpy>=2,<2\.2"/);
  assert.match(micro, /microWakeWord@4665173c/);
});

test("the training takes no non-commercial negatives, no GPL piper-tts and no recordings", () => {
  assert.doesNotMatch(cells.join("\n"), /datasets\/kahrendt|dinner_party|agkphysics/i, "microWakeWord's own negatives are CC-BY-NC");
  assert.doesNotMatch(installs.join("\n"), /piper-tts/i);
  assert.doesNotMatch(cells.join("\n"), /files\.upload/, "nothing is uploaded: synthetic speech only");
});

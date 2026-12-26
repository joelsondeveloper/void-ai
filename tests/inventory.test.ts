import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { controlsOf, features, inventoryTable, type Side, tableEnd, tableStart } from "../src/web/inventory.ts";
import { panelRegistry } from "../src/web/ui-contracts.ts";
import { listeningSwitches, voiceFlagNames } from "../src/web/voice-flags.ts";

const page = "web/app";
const read = (file: string) => readFileSync(file, "utf8");
// The kit itself and the developer's galleries are not screens of VOID.
const screens = (readdirSync(page, { recursive: true }) as string[]).filter((file) => file.endsWith(".tsx") && !/^(?:hud|dev)[\\/]/.test(file));
const offered = new Map(screens.flatMap((file) => controlsOf(read(join(page, file))).map((label) => [label, file] as const)));
const listed = new Set(Object.values(features).flatMap(({ controls = [] }) => controls));

test("every control of the web is in the inventory of parity, and the other way round", () => {
  assert.ok(offered.size >= 25, "the controls were found: " + offered.size);
  for (const [label, file] of offered) assert.ok(listed.has(label), `${file} offers "${label}" and no row of src/web/inventory.ts has it: say how it is on the PC and on Android.`);
  for (const label of listed) assert.ok(offered.has(label), `src/web/inventory.ts lists "${label}", which the web no longer offers.`);
});

test("a new panel, voice flag or listening switch asks for a decision about the apps", () => {
  assert.deepEqual(Object.keys(panelRegistry).sort(), ["display", "generated", "memory", "operations", "research", "sessions", "settings", "usage"], "a panel changed: review src/web/inventory.ts");
  assert.deepEqual(Object.keys(voiceFlagNames).sort(), ["bargeAberto", "bargeEstrito", "calibracao", "ecoTotal", "filtroDono", "fimDeTurno", "metricas", "micAberto", "pcm", "trilhaUnica", "vad", "vozDoDono", "wakeAcustico"], "a voice flag changed: review src/web/inventory.ts");
  assert.deepEqual(Object.keys(listeningSwitches).sort(), ["bargeAberto", "bargeEstrito", "calibracao", "ecoTotal", "fimDeTurno", "trilhaUnica", "vad"], "a listening switch changed: review src/web/inventory.ts");
});

test("each row is still true: the web has it, the comparison in the app exists, and what is missing is still missing", () => {
  const pcItems = read("web/browser/parity.mjs"), android = read("web/browser/parity.test.mjs");
  /** The ids and screens written by a loop: "configuracoes-" + name, "Painel · " + tab. */
  const comparedOnPc = (by: string) => pcItems.includes(`id: "${by}"`) ||
    [["painel-", /\["Operações", "Uso", "Memória", "Pesquisas"\]/], ["configuracoes-", /const tabs = \[(.*?)\]/]].some(([start, list]) =>
      by.startsWith(start as string) && (pcItems.match(list as RegExp)?.[0] ?? "").includes(`"${by.slice((start as string).length)}"`));
  const tabs = [...read(join(page, "console.tsx")).matchAll(/\{ id: "\w+", label: "([^"]+)", content:/g)].map(([, label]) => label);
  assert.equal(tabs.length, 8, "the tabs of the Control Panel");
  const comparedOnAndroid = (by: string) => by.startsWith("Painel · ") ? tabs.includes(by.slice("Painel · ".length)) && android.includes('shot("Painel · " + tab)') : android.includes(`"${by}"`);
  const side = (id: string, value: Side, compared: (by: string) => boolean) => {
    if (value.state === "tem" && value.by) assert.ok(compared(value.by), `${id}: nothing compares "${value.by}" in the app any more`);
    if (value.state === "falta" && value.until) assert.ok(!read(value.until.file).includes(value.until.has), `${id}: ${value.until.file} has it now. Mark it as "tem" in src/web/inventory.ts.`);
  };
  for (const [id, { web, pc, android: phone }] of Object.entries(features)) {
    assert.ok(read(web.file).includes(web.has), `${id}: ${web.file} lost ${web.has}. Did the web lose it, or did the row change?`);
    side(id, pc, comparedOnPc);
    side(id, phone, comparedOnAndroid);
  }
});

test("docs/parity.md shows the inventory (node --import tsx scripts/parity-doc.ts)", () => {
  const text = read("docs/parity.md").replace(/\r\n/g, "\n");
  assert.equal(text.slice(text.indexOf(tableStart) + tableStart.length, text.indexOf(tableEnd)).trim(), inventoryTable());
});

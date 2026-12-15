import assert from "node:assert/strict";
import test from "node:test";
import { actionAlert, captionText, cleanScreenKey, isCleanShortcut, readCleanScreen, showCaption, writeCleanScreen } from "../src/web/clean-screen.ts";

const memory = () => {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); }, items };
};
const broken = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("QuotaExceededError"); } };
const key = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
  ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test("clean screen · off by default, saved per device, and a broken storage never throws", () => {
  const storage = memory();
  assert.equal(readCleanScreen(storage), false, "off by default");
  writeCleanScreen(storage, true);
  assert.equal(storage.items.get(cleanScreenKey), "on");
  assert.equal(readCleanScreen(storage), true, "survives a reload");
  writeCleanScreen(storage, false);
  assert.equal(readCleanScreen(storage), false);
  storage.setItem(cleanScreenKey, "yes");
  assert.equal(readCleanScreen(storage), false, "only “on” turns it on");
  assert.doesNotThrow(() => writeCleanScreen(broken, true));
  assert.equal(readCleanScreen(broken), false);
  assert.equal(readCleanScreen(undefined), false);
});

test("clean screen · the shortcut is Ctrl+. or ⌘+., never a plain key, the space bar or Ctrl+K", () => {
  assert.equal(isCleanShortcut(key(".", { ctrlKey: true })), true);
  assert.equal(isCleanShortcut(key(".", { metaKey: true })), true);
  for (const event of [key("."), key("f"), key("F"), key(" "), key("k", { ctrlKey: true }), key(".", { ctrlKey: true, shiftKey: true }),
    key(".", { ctrlKey: true, altKey: true })]) assert.equal(isCleanShortcut(event), false, JSON.stringify(event));
});

test("clean screen · a line only for errors that need the user", () => {
  const none = { micDenied: false, micError: "", offline: false };
  assert.equal(actionAlert(none), "");
  assert.match(actionAlert({ ...none, offline: true }), /Sem conexão/);
  assert.equal(actionAlert({ ...none, micDenied: true, micError: "O acesso ao microfone foi recusado." }), "O acesso ao microfone foi recusado.");
  assert.equal(actionAlert({ ...none, failure: { category: "rate_limited", text: "O provedor atingiu o limite de requisições." } }),
    "O provedor atingiu o limite de requisições.");
  assert.equal(actionAlert({ ...none, failure: { category: "budget_exceeded", text: "Limite." } }), "Limite.");
  assert.equal(actionAlert({ ...none, failure: { category: "timeout", text: "O tempo se esgotou." } }), "", "other failures are the core's error state");
});

test("clean screen · the reply is a caption only when it is not heard", () => {
  assert.equal(showCaption({ voiceEnabled: true, notHeard: false }), false, "a working voice: no text");
  assert.equal(showCaption({ voiceEnabled: false, notHeard: false }), true);
  assert.equal(showCaption({ voiceEnabled: true, notHeard: true }), true);
  assert.equal(captionText("  doze  "), "doze");
  const long = Array.from({ length: 80 }, (_, i) => "palavra" + i).join(" ");
  const short = captionText(long, 60);
  assert.ok(short.startsWith("…") && short.length <= 61 && long.endsWith(short.slice(1)), short);
});

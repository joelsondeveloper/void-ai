import assert from "node:assert/strict";
import { test } from "node:test";
import { describeProfile, voiceProfile, type VoiceCapabilities } from "../src/web/voice-profile.js";
import { probeVoice } from "../web/app/voice-probe.js";

const chrome: VoiceCapabilities = { secure: true, microphonePolicy: true, getUserMedia: true, audioContext: true, audioWorklet: true,
  speechRecognition: true, localPack: "unavailable", audioSession: false, mediaSource: true, touch: false, permission: "granted",
  embedded: "", cloud: false, browserAllowed: true, browserPreferred: false };
const skipped = (able: VoiceCapabilities, kind: string) => voiceProfile(able).steps.find((step) => step.kind === kind)!.skipped;

test("desktop: the local pack first, then the browser's service, hands-free", () => {
  const local = voiceProfile({ ...chrome, localPack: "available" });
  assert.equal(local.active.kind, "local");
  assert.equal(local.name, "Computador com pacote local");
  const browser = voiceProfile(chrome);
  assert.equal(browser.active.kind, "browser");
  assert.equal(browser.bargeIn, "por voz");
  assert.match(skipped(chrome, "local"), /não há pacote pt-BR/);
  assert.equal(voiceProfile({ ...chrome, localPack: "available", browserPreferred: true, browserAllowed: false }).active.kind, "browser");
});

test("a phone on the browser's service takes turns, and a touch interrupts", () => {
  const phone = voiceProfile({ ...chrome, touch: true });
  assert.equal(phone.name, "Celular ou tablet");
  assert.match(phone.interaction, /um turno por vez/);
  assert.equal(phone.bargeIn, "toque na tela");
  assert.equal(voiceProfile({ ...chrome, touch: true, audioSession: true }).name, "Celular ou tablet da Apple");
});

test("every skipped step says why, and the keyboard is always there", () => {
  const firefox = { ...chrome, speechRecognition: false };
  assert.equal(voiceProfile(firefox).active.kind, "keyboard");
  assert.match(skipped(firefox, "browser"), /não tem reconhecimento/);
  assert.match(skipped({ ...chrome, browserAllowed: false }, "browser"), /desligado nas Configurações/);
  assert.match(skipped({ ...chrome, permission: "denied" }, "browser"), /permissão do microfone/);
  assert.match(skipped({ ...chrome, secure: false }, "browser"), /HTTPS/);
  assert.match(skipped({ ...chrome, microphonePolicy: false }, "browser"), /política/);
  assert.match(skipped(chrome, "cloud"), /ainda não disponível/);
  assert.equal(voiceProfile({ ...firefox, cloud: true }).active.kind, "cloud");
  for (const step of voiceProfile({ ...firefox, secure: false }).steps) assert.equal(!step.skipped, step.kind === "keyboard");
});

test("the description names the profile, every step in order and the raw capabilities", () => {
  const text = describeProfile({ ...chrome, touch: true, embedded: "WhatsApp" });
  assert.match(text, /Navegador embutido \(WhatsApp\)/);
  assert.match(text, /3\. serviço do navegador · escolhido/);
  assert.match(text, /5\. teclado · reserva/);
  assert.match(text, /audioWorklet=sim/);
});

test("the probe only reads: no permission prompt and no microphone", (t) => {
  const values: Record<string, unknown> = {
    window: { isSecureContext: true, matchMedia: () => ({ matches: true }) }, document: {}, AudioContext: class {}, AudioWorkletNode: class {},
    navigator: { userAgent: "Mozilla/5.0 (Linux; Android 10) Chrome/158.0 Mobile", mediaDevices: { getUserMedia() { throw new Error("asked"); } },
      permissions: { query() { throw new Error("asked"); } } },
  };
  for (const [key, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else Reflect.deleteProperty(globalThis, key); });
  }
  const able = probeVoice({ status: "unavailable", permission: "prompt", browserSupported: true }, { cloud: false, browserAllowed: true, browserPreferred: false });
  assert.deepEqual(able, { ...chrome, touch: true, permission: "prompt", mediaSource: false });
});

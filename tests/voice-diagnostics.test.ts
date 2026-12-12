import assert from "node:assert/strict";
import { test } from "node:test";
import { describePolicy, detectBrowser, embeddedAdvice } from "../src/web/voice-diagnostics.js";

const chromeAndroid = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const safariIphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

test("detects the real browser and the in-app ones", () => {
  assert.deepEqual(detectBrowser(chromeAndroid), { name: "Chrome", platform: "Android", embedded: "" });
  assert.deepEqual(detectBrowser(safariIphone), { name: "Safari", platform: "iPhone/iPad", embedded: "" });
  assert.equal(detectBrowser(safariIphone + " Instagram 330.0").embedded, "Instagram");
  assert.equal(detectBrowser(chromeAndroid + " [FBAN/FB4A;FBAV/450.0]").embedded, "Facebook");
  assert.equal(detectBrowser(chromeAndroid.replace("Pixel 8)", "Pixel 8; wv)")).embedded, "navegador embutido de outro app");
  assert.equal(detectBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0").name, "Edge");
});

test("an in-app browser gets instructions for the real one; a normal browser gets none", () => {
  assert.equal(embeddedAdvice(detectBrowser(chromeAndroid)), "");
  assert.match(embeddedAdvice(detectBrowser(safariIphone + " Instagram 330.0")), /Instagram.*Abrir no navegador.*Safari/s);
  assert.match(embeddedAdvice(detectBrowser(chromeAndroid + " WhatsApp/2.24")), /WhatsApp.*Chrome/s);
});

test("describes the effective Permissions-Policy", () => {
  assert.equal(describePolicy(undefined).microphone, "não informado pelo navegador");
  const policy = { features: () => ["microphone", "on-device-speech-recognition"], allowsFeature: (f: string) => f === "microphone" };
  const report = describePolicy(policy);
  assert.equal(report.microphone, "permitido");
  assert.equal(report.onDeviceSpeech, "bloqueado");
  assert.equal(describePolicy({ features: () => ["camera"], allowsFeature: () => true }).microphone, "sem política (permitido)");
});

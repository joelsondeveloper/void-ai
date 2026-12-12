import assert from "node:assert/strict";
import { test } from "node:test";

type Rule = { source: string; headers: Array<{ key: string; value: string }> };

test("pages allow the microphone and the on-device recognizer for this origin only", async () => {
  const specifier = "../web/next.config.mjs";
  const { default: config } = (await import(specifier)) as { default: { headers?: () => Promise<Rule[]> } };
  const rules = (await config.headers?.()) ?? [];
  const policy = rules[0]?.headers.find((header) => header.key === "Permissions-Policy")?.value ?? "";
  assert.match(policy, /microphone=\(self\)/);
  assert.match(policy, /on-device-speech-recognition=\(self\)/);
  assert.match(policy, /camera=\(\)/);
});

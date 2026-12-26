// What the app reads to find a new version: node desktop-app/manifest.mjs <setup.exe> <version> <address of the setup> <public key> <latest.json>
// The signature (<setup.exe>.sig, from `tauri signer sign`) is checked here first, as the app will: a manifest signed with
// the wrong key would leave every installed app without updates and without a word.
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

/** Tauri's key and signature files are minisign's, in base64. */
const lines = (base64) => Buffer.from(base64.trim(), "base64").toString("utf8").split(/\r?\n/);

export function checkSignature(file, signature, publicKey, version) {
  const key = Buffer.from(lines(publicKey)[1], "base64"), [, first, comment, last] = lines(signature);
  const signed = Buffer.from(first, "base64"), trusted = comment.replace(/^trusted comment: /, "");
  assert.equal(signed.subarray(0, 2).toString(), "ED", "signature of a hash");
  assert.deepEqual(signed.subarray(2, 10), key.subarray(2, 10), "signed with another key");
  const ed25519 = createPublicKey({ format: "der", type: "spki", key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]) });
  assert.ok(verify(null, createHash("blake2b512").update(file).digest(), ed25519, signed.subarray(10)), "the file is not the signed one");
  assert.ok(verify(null, Buffer.concat([signed.subarray(10), Buffer.from(trusted)]), ed25519, Buffer.from(last, "base64")), "the comment is not the signed one");
  assert.ok(trusted.split(/\s+/).includes("version:" + version), `not signed for ${version}: ${trusted}`);
}

export function manifest(setup, version, url, publicKey) {
  const signature = readFileSync(setup + ".sig", "utf8").trim();
  checkSignature(readFileSync(setup), signature, publicKey, version);
  return { version, notes: `VOID ${version}`, pub_date: new Date().toISOString(), platforms: { "windows-x86_64": { url, signature } } };
}

if (process.argv[1]?.endsWith("manifest.mjs")) {
  const [setup, version, url, publicKey, out] = process.argv.slice(2);
  writeFileSync(out, JSON.stringify(manifest(setup, version, url, publicKey), null, 2) + "\n");
  console.log(`${out}: ${version}, assinatura conferida`);
}

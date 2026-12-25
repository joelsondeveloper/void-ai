// The owner's voiceprint between the person's own devices (docs/research/voice-owner.md, addendum of 24/12/2026): what
// is sealed before it leaves a device, and the code that passes the key to another one. WebCrypto only, so the page and
// the Node tests run the same code. The server (owner-vault.ts) never gets the group key, the code or the numbers.

/**
 * What the numbers mean: the model, the audio processing before it and the model file (SHA-256). Voiceprints of
 * different formats cannot be compared, so a device never uses one of another format.
 */
export const ownerPrintFormat = "campplus-zh-en-advanced/fbank80-16k-v1/53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b";
/** The consent text the person agreed to (web/app/owner-sync-panel.tsx). Changes with the text. */
export const syncConsent = "2026-12-24";
export const printSize = 192;
export const inviteMs = 10 * 60_000;
/** A device that could not ask the server for this long stops using the voiceprint until it can. */
export const staleMs = 7 * 24 * 3_600_000;

export interface Sealed { iv: string; data: string }
/** What the seal of a voiceprint is bound to: with any of them changed, the package does not open. */
export interface PrintLabel { group: string; generation: number; format: string }
export interface SharedPrint { created: number; centroid: number[] }

const bytes = (text: string) => new TextEncoder().encode(text);

export function toBase64Url(data: Uint8Array): string {
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
export const newGroupKey = () => random(32);
/** An id for a group or a device: says nothing about either. */
export const newId = () => toBase64Url(random(16));

const aes = (key: Uint8Array) => crypto.subtle.importKey("raw", key as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);

async function seal(key: Uint8Array, plain: Uint8Array, label: string): Promise<Sealed> {
  const iv = random(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bytes(label) }, await aes(key), plain as BufferSource);
  return { iv: toBase64Url(iv), data: toBase64Url(new Uint8Array(data)) };
}

/** Rejects when anything was changed: the key, the label or one bit of the package. */
async function unseal(key: Uint8Array, sealed: Sealed, label: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(sealed.iv), additionalData: bytes(label) },
    await aes(key), fromBase64Url(sealed.data)));
}

const printLabel = ({ group, generation, format }: PrintLabel) => JSON.stringify(["void-voz", 1, group, generation, format]);
const keyLabel = (group: string) => JSON.stringify(["void-voz-chave", 1, group]);

/** Seals only the mean voiceprint and its date: 8 bytes of date, then 192 floats. Always the same size. */
export function sealPrint(key: Uint8Array, print: SharedPrint, label: PrintLabel): Promise<Sealed> {
  if (print.centroid.length !== printSize || !print.centroid.every(Number.isFinite)) throw new Error("Impressão inválida.");
  const plain = new DataView(new ArrayBuffer(8 + 4 * printSize));
  plain.setFloat64(0, print.created, true);
  print.centroid.forEach((value, at) => { plain.setFloat32(8 + 4 * at, value, true); });
  return seal(key, new Uint8Array(plain.buffer), printLabel(label));
}

export async function openPrint(key: Uint8Array, sealed: Sealed, label: PrintLabel): Promise<SharedPrint> {
  const plain = await unseal(key, sealed, printLabel(label));
  if (plain.length !== 8 + 4 * printSize) throw new Error("Impressão inválida.");
  const view = new DataView(plain.buffer, plain.byteOffset, plain.length);
  const centroid = Array.from({ length: printSize }, (_, at) => view.getFloat32(8 + 4 * at, true));
  if (!centroid.every(Number.isFinite)) throw new Error("Impressão inválida.");
  return { created: view.getFloat64(0, true), centroid };
}

// ---------- the code from one device to the other ----------

/** Crockford's base 32: no I, L, O or U, which read as something else. 16 of them are 80 random bits. */
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const codeLength = 16;

export const newCode = () => [...random(codeLength)].map((byte) => alphabet[byte & 31]).join("");
export const showCode = (code: string) => code.match(/.{1,4}/g)!.join("-");

/** What the person typed, as the code; undefined when it cannot be one. */
export function readCode(typed: string): string | undefined {
  const code = typed.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  return code.length === codeLength && [...code].every((char) => alphabet.includes(char)) ? code : undefined;
}

async function fromCode(code: string, purpose: "id" | "chave"): Promise<Uint8Array> {
  const secret = await crypto.subtle.importKey("raw", bytes(code), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: bytes("void-voz-codigo-v1"), info: bytes(purpose) }, secret, 256));
}

/** The name the server keeps the invite under. The key comes from the same code by another way, never from this. */
export const inviteId = async (code: string) => toBase64Url(await fromCode(code, "id"));
export const sealGroupKey = async (code: string, key: Uint8Array, group: string) => seal(await fromCode(code, "chave"), key, keyLabel(group));

export async function openGroupKey(code: string, sealed: Sealed, group: string): Promise<Uint8Array> {
  const key = await unseal(await fromCode(code, "chave"), sealed, keyLabel(group));
  if (key.length !== 32) throw new Error("Chave inválida.");
  return key;
}

// ---------- what the server answers ----------

export interface PrintPackage extends PrintLabel, Sealed {}
export interface SyncDevice { id: string; label: string; seenAt: number }
export interface SyncStatus {
  state: "none" | "active";
  /** The group the server knows, also after it was erased. */
  group: string | null;
  generation: number;
  updatedAt: number | null;
  /** The devices of the group in use. */
  devices: SyncDevice[];
  /** Devices that did not confirm the last erasure yet. */
  erasing: SyncDevice[];
}
export type SyncCheck =
  | { state: "active"; generation: number; print?: PrintPackage }
  /** Erased since this device last looked: it must erase its copy, then confirm. */
  | { state: "erased"; generation: number }
  /** No longer shared, but not erased: the copy stays on the device. */
  | { state: "stopped" };

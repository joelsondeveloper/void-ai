import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM for a secret kept in the database (the Spotify refresh token). The key comes only from the environment
 * (VOID_SPOTIFY_TOKEN_KEY on the Vercel and in .env): a copy of the database alone does not open it.
 */
const version = "v1";

/** The key as 32 bytes, from base64 or hex; undefined when it is missing or has another size. */
export function boxKey(value: string | undefined): Buffer | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, "hex") : Buffer.from(text, "base64");
  return key.length === 32 ? key : undefined;
}

export function seal(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${version}:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url")}`;
}

/** Undefined for anything that was not sealed with this key (another key, a changed byte, an old format). */
export function unseal(sealed: string, key: Buffer): string | undefined {
  if (!sealed.startsWith(version + ":")) return undefined;
  const raw = Buffer.from(sealed.slice(version.length + 1), "base64url");
  if (raw.length < 29) return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch { return undefined; }
}

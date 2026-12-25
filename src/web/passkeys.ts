import { createHash, randomBytes } from "node:crypto";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { challenges, type Auth, type Session, type SqlAuthStore, type Visitor } from "./auth.js";

/**
 * Passkeys (WebAuthn): signing in with the fingerprint or Windows Hello (docs/research/passkeys.md). The biometry never
 * leaves the device: what arrives here is a signature over a challenge given out moments before.
 */
export interface PasskeySettings {
  /** The domain the passkeys belong to. Another domain means registering every device again. */
  host: string;
  /** Where the page that signs may be: exact origins. */
  origins: readonly string[];
}

export const passkeyLimits = { most: 20, nameLength: 60, challengeBytes: 32 } as const;
/** ES256 and RS256 (Windows Hello): fixed, so that what this server accepts does not change with Node's version. */
const algorithms = [-7, -257];
const namePattern = /^[\p{L}\p{N} ._()'-]+$/u;
/** What to wait after asking for too many challenges: by then the oldest ones no longer count. */
export const challengeWaitMs = challenges.windowMs;
const knownTransports = ["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"];

/**
 * The VOID's Android app: the certificate that signs its APK, as in web/public/.well-known/assetlinks.json, which lets
 * the app use this domain's passkeys. Not a secret: every APK carries it. Another signing key means changing both.
 */
export const androidCertificate = "EA:60:51:57:FF:A6:0C:1D:06:D1:85:37:DD:62:51:F2:A1:91:B7:EF:3C:81:D6:4D:12:01:02:E9:FF:8A:44:22";
/** Where the page is when it runs inside the app: Android signs with the app's identity, not the site's address. */
export const androidOrigin = "android:apk-key-hash:" + Buffer.from(androidCertificate.replaceAll(":", ""), "hex").toString("base64url");

/**
 * VOID_PASSKEY_HOST: the host the VOID is opened at, "void.example" ("localhost" on this computer, where passkeys do
 * not work at 127.0.0.1). Absent: no passkeys, only the password.
 */
export function passkeySettings(env: NodeJS.ProcessEnv, hosted: boolean, port: number): PasskeySettings | undefined {
  const host = env.VOID_PASSKEY_HOST?.trim().toLowerCase();
  if (!host) return;
  const valid = hosted ? /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$/.test(host) : host === "localhost";
  if (!valid) {
    console.warn("VOID: VOID_PASSKEY_HOST inválida; as passkeys ficam desligadas e o login segue só com a senha.");
    return;
  }
  return { host, origins: hosted ? ["https://" + host, androidOrigin] : [`http://localhost:${port}`] };
}

export type Refusal = { wait: number } | { wrong: true };
type Purpose = "login" | "register";

const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The challenge the device says it signed. It only counts if it is one given out and not used yet. */
function signedChallenge(response: unknown): string | undefined {
  if (!isRecord(response) || typeof response.id !== "string" || !isRecord(response.response)) return;
  const { clientDataJSON } = response.response;
  if (typeof clientDataJSON !== "string") return;
  try {
    const data: unknown = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString("utf8"));
    return isRecord(data) && typeof data.challenge === "string" && data.challenge ? data.challenge : undefined;
  } catch { return; }
}

// Loaded when a passkey is used, not with every start of the server.
const library = () => import("@simplewebauthn/server");

export function createPasskeys(settings: PasskeySettings, auth: Auth, store: SqlAuthStore) {
  const { host: rpID } = settings;
  const origins = [...settings.origins];

  async function challenge(purpose: Purpose, sessionId: string | null, visitor: Visitor): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const bytes = new Uint8Array(randomBytes(passkeyLimits.challengeBytes));
    const kept = await store.addChallenge(digest(Buffer.from(bytes).toString("base64url")), purpose, sessionId, visitor.address);
    return kept ? bytes : undefined;
  }

  return {
    /** Whether a page at this host can use them: a preview deployment, for one, has another address. */
    serves: (host: string) => host.split(":")[0] === rpID,

    /** What the page needs to ask the device for a signature. Says nothing about which passkeys exist. */
    async loginOptions(visitor: Visitor) {
      const bytes = await challenge("login", null, visitor);
      if (!bytes) return;
      const { generateAuthenticationOptions } = await library();
      return generateAuthenticationOptions({ rpID, challenge: bytes, userVerification: "required", allowCredentials: [] });
    },

    async login(response: unknown, visitor: Visitor): Promise<{ cookie: string } | Refusal> {
      // Apart from the password's count: failing at one does not close the other.
      const bucket = "passkey:" + visitor.address;
      const wait = await store.reserveAttempt(bucket);
      if (wait) return { wait };
      const refuse = async (): Promise<Refusal> => { await auth.refused(visitor, "passkey", bucket); return { wrong: true }; };
      const signed = signedChallenge(response);
      if (!signed || !await store.takeChallenge(digest(signed), "login", null)) return refuse();
      const given = response as AuthenticationResponseJSON;
      const passkey = (await store.passkeys(auth.tag)).find(({ id }) => id === given.id);
      if (!passkey) return refuse();
      const { verifyAuthenticationResponse } = await library();
      const checked = await verifyAuthenticationResponse({
        response: given, expectedChallenge: signed, expectedOrigin: origins, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: passkey.id, publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")), counter: passkey.counter },
      }).catch(() => undefined);
      if (!checked?.verified) return refuse();
      const { newCounter, credentialBackedUp } = checked.authenticationInfo;
      const { session, cookie } = auth.mint("passkey", visitor.device);
      if (!await store.usePasskey(passkey, { counter: newCounter, synced: credentialBackedUp }, session, auth.tag)) return refuse();
      await store.forgetAttempts(bucket);
      await auth.log("signed_in", visitor, "passkey", passkey.name);
      return { cookie };
    },

    /** The first step of registering this device. Asks for the password again: an open session is not enough. */
    async registerOptions(password: string, current: Session, visitor: Visitor) {
      const failed = await auth.checkPassword(password, visitor);
      if (failed) return failed;
      const bytes = await challenge("register", current.id, visitor);
      if (!bytes) return { wait: challengeWaitMs };
      const { generateRegistrationOptions } = await library();
      return { options: await generateRegistrationOptions({
        rpName: "VOID", rpID, userName: "void", userDisplayName: "VOID", challenge: bytes, attestationType: "none",
        // One user, always the same id: a device never keeps two entries for this VOID.
        userID: new Uint8Array(createHash("sha256").update("void-owner:" + rpID).digest()),
        excludeCredentials: (await store.passkeys(auth.tag)).map(({ id, transports }) => ({ id, transports })),
        authenticatorSelection: { residentKey: "required", userVerification: "required", authenticatorAttachment: "platform" },
        supportedAlgorithmIDs: algorithms,
      }) };
    },

    /** The second step, only from the session that gave the password. */
    async register(response: unknown, name: string, current: Session, visitor: Visitor): Promise<{ id: string } | { refused: "invalid" | "exists" }> {
      const signed = signedChallenge(response);
      if (!signed || !await store.takeChallenge(digest(signed), "register", current.id)) return { refused: "invalid" };
      const { verifyRegistrationResponse } = await library();
      const checked = await verifyRegistrationResponse({
        response: response as RegistrationResponseJSON, expectedChallenge: signed, expectedOrigin: origins, expectedRPID: rpID,
        requireUserVerification: true, supportedAlgorithmIDs: algorithms,
      }).catch(() => undefined);
      if (!checked?.verified) return { refused: "invalid" };
      const { credential, credentialBackedUp } = checked.registrationInfo;
      const added = await store.addPasskey({ id: credential.id, publicKey: Buffer.from(credential.publicKey).toString("base64url"),
        counter: credential.counter, transports: (credential.transports ?? []).filter((item) => knownTransports.includes(item)),
        name, synced: credentialBackedUp }, auth.tag, passkeyLimits.most);
      if (!added) return { refused: "exists" };
      await auth.log("passkey_added", visitor, "passkey", name);
      return { id: credential.id };
    },

    async list() {
      return (await store.passkeys(auth.tag)).map(({ id, name, synced, createdAt, lastUsedAt }) => ({ id, name, synced, createdAt, lastUsedAt }));
    },

    /** Removes it and ends the sessions it opened, at once. */
    async remove(id: string, visitor: Visitor): Promise<boolean> {
      const name = await store.removePasskey(id);
      if (name === undefined) return false;
      await auth.log("passkey_removed", visitor, "passkey", name);
      return true;
    },
  };
}

/** The name the owner gives the device, or nothing when it is not acceptable. */
export function passkeyName(value: unknown): string | undefined {
  const name = typeof value === "string" ? value.normalize("NFC").trim() : "";
  return name && name.length <= passkeyLimits.nameLength && namePattern.test(name) ? name : undefined;
}

/**
 * Passkeys in the page (docs/auth.md): the fingerprint on the phone, Windows Hello on the PC. The device does the
 * checking and only a signature comes out. The system's window opens after a click, never by itself: the PC app can be
 * hidden in the tray when the session ends. Never `mediation: "conditional"`: creating that way kills WebView2.
 */
import { api } from "./session";

export type PasskeyKind = "hello" | "fingerprint" | "other";
type Parsers = { parseCreationOptionsFromJSON?: (options: unknown) => PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?: (options: unknown) => PublicKeyCredentialRequestOptions;
  signalUnknownCredential?: (credential: { rpId: string; credentialId: string }) => Promise<void> };

const usedKey = "void:passkey";
const post = (body: object) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const parsers = () => typeof PublicKeyCredential === "undefined" ? undefined : PublicKeyCredential as unknown as Parsers;

/**
 * Inside the Android app, only when the app says it turned passkeys on: "VoidApp/0.4.50 passkeys" in the user agent
 * (VoidPage.kt). A WebView can declare what it does not have, and asking for it can kill the page.
 */
const allowedHere = () => !/ VoidApp\//.test(navigator.userAgent) || / VoidApp\/\S+ passkeys\b/.test(navigator.userAgent);

/** Whether this browser can sign in with a passkey, its own or, in some browsers, the one of a phone beside it. */
export const passkeySupported = () => allowedHere() && !!parsers()?.parseRequestOptionsFromJSON && !!parsers()?.parseCreationOptionsFromJSON;

/** Whether this device can keep one: it has a fingerprint, a face or a PIN set up. */
export async function passkeyKind(): Promise<PasskeyKind | undefined> {
  if (!passkeySupported()) return;
  if (!await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false)) return;
  return /Android/.test(navigator.userAgent) ? "fingerprint" : /Windows/.test(navigator.userAgent) ? "hello" : "other";
}

/** A passkey was used here before: the login offers it first. Only a preference of this browser. */
export function passkeyUsedHere(): boolean {
  try { return localStorage.getItem(usedKey) === "1"; } catch { return false; }
}
function rememberUse(): void {
  try { localStorage.setItem(usedKey, "1"); } catch { /* Without storage the password just comes first. */ }
}

const unreachable = "Não consegui falar com o servidor.";
async function failure(response: Response): Promise<string> {
  const data = await response.json().catch(() => null) as { error?: { message?: string } } | null;
  return data?.error?.message ?? "O servidor recusou a solicitação.";
}

/** What the browser says when no signature comes out, in plain words. It never tells a cancel from a refusal. */
function explain(error: unknown, startedAt: number): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "InvalidStateError") return "Este aparelho já tem uma passkey do VOID.";
  if (name === "SecurityError") return "As passkeys não funcionam neste endereço. Use a senha.";
  // Nobody cancels this fast: Windows refused by itself.
  if (name === "NotAllowedError" && Date.now() - startedAt < 400 && /Windows/.test(navigator.userAgent)) {
    return "O Windows não deixou usar a passkey. Veja em Configurações → Privacidade e segurança → Acesso a chaves de acesso.";
  }
  if (name === "NotAllowedError" || name === "AbortError") return "Cancelado, ou o tempo acabou. Tente de novo ou use a senha.";
  return "O aparelho não conseguiu usar a passkey. Use a senha.";
}

/** Signs in. Returns what to tell the person, or nothing when it worked. */
export async function enterWithPasskey(): Promise<string | undefined> {
  let startedAt = Date.now();
  try {
    const asked = await fetch("/api/auth/passkey/options", post({}));
    if (!asked.ok) return await failure(asked);
    const { options } = await asked.json() as { options: unknown };
    startedAt = Date.now();
    let signed: PublicKeyCredential;
    try { signed = await navigator.credentials.get({ publicKey: parsers()!.parseRequestOptionsFromJSON!(options) }) as PublicKeyCredential; }
    catch (error) { return explain(error, startedAt); }
    const response = await fetch("/api/auth/passkey/login", post({ response: signed.toJSON() }));
    if (!response.ok) return await failure(response);
    rememberUse();
  } catch { return unreachable; }
}

/** Registers this device. The server asks for the password again. Returns what to tell the person, or nothing when it worked. */
export async function registerPasskey(name: string, password: string): Promise<string | undefined> {
  try {
    const asked = await api("/api/auth/passkeys/options", post({ password }));
    if (!asked.ok) return await failure(asked);
    const { options } = await asked.json() as { options: unknown };
    const startedAt = Date.now();
    let made: PublicKeyCredential;
    try { made = await navigator.credentials.create({ publicKey: parsers()!.parseCreationOptionsFromJSON!(options) }) as PublicKeyCredential; }
    catch (error) { return explain(error, startedAt); }
    const response = await api("/api/auth/passkeys", post({ name, response: made.toJSON() }));
    if (!response.ok) return await failure(response);
    rememberUse();
  } catch { return unreachable; }
}

/** Tells this device's password manager that the VOID no longer takes this passkey. Browsers may ignore it. */
export function forgetPasskey(id: string): void {
  if (allowedHere()) void parsers()?.signalUnknownCredential?.({ rpId: location.hostname, credentialId: id }).catch(() => {});
}

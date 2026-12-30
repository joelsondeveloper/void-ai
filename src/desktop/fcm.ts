import { createSign } from "node:crypto";

/**
 * The wake signal of the Android Void Link, through Firebase Cloud Messaging (HTTP v1, free). The server holds a
 * service account (FIREBASE_SERVICE_ACCOUNT: its JSON, base64 or plain), signs a short JWT with it, trades the JWT for
 * an access token and sends a data-only, high-priority message that carries no content: on it, the app fetches its
 * action from the VOID with its device token, as the PC Link does (docs/research/android-link.md, section 1).
 */
export const fcmScope = "https://www.googleapis.com/auth/firebase.messaging";
const googleToken = "https://oauth2.googleapis.com/token";
/** The registration token an Android app gets from Firebase: long, base64url-ish with a colon. Never logged. */
export const fcmTokenPattern = /^[A-Za-z0-9_:-]{32,4096}$/;

export interface FcmAccount { projectId: string; clientEmail: string; privateKey: string }

/** The service account JSON (plain or base64), or undefined when it is missing or not one. Never prints the value. */
export function parseServiceAccount(value: string | undefined): FcmAccount | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const json = text.startsWith("{") ? text : (() => { try { return Buffer.from(text, "base64").toString("utf8"); } catch { return ""; } })();
  try {
    const data = JSON.parse(json) as Record<string, unknown>;
    const { type, project_id: projectId, client_email: clientEmail, private_key: privateKey, token_uri: tokenUri } = data;
    if (type !== "service_account" || typeof projectId !== "string" || !/^[a-z][a-z0-9-]{4,61}$/.test(projectId) ||
      typeof clientEmail !== "string" || !clientEmail.includes("@") || typeof privateKey !== "string" ||
      !privateKey.includes("PRIVATE KEY") || (tokenUri !== undefined && tokenUri !== googleToken)) return undefined;
    return { projectId, clientEmail, privateKey };
  } catch {
    return undefined;
  }
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** The JWT Google trades for an access token: RS256, one hour, only the FCM scope. */
export function serviceJwt(account: FcmAccount, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({ iss: account.clientEmail, scope: fcmScope, aud: googleToken, iat, exp: iat + 3_600 }));
  const signature = createSign("RSA-SHA256").update(`${header}.${claims}`).sign(account.privateKey, "base64url");
  return `${header}.${claims}.${signature}`;
}

/** sent: FCM took it. gone: the token is dead (app uninstalled or token rotated); forget it. */
export type WakeResult = "sent" | "gone" | "failed" | "unconfigured";

/** `urgent`: there is a new alarm to set, and a sleeping phone must know in time. */
export interface SecretaryWake { urgent: boolean }

export interface Fcm {
  readonly configured: boolean;
  /** Never throws. Without `secretary` it is an action waiting; with it, the coming notices changed. */
  wake(token: string, secretary?: SecretaryWake): Promise<WakeResult>;
}

export function createFcm(value: string | undefined, fetcher: typeof fetch = fetch, now: () => number = Date.now): Fcm {
  let account: FcmAccount | undefined;
  try { account = parseServiceAccount(value); } catch { account = undefined; }
  if (value?.trim() && !account) console.warn("VOID fcm: FIREBASE_SERVICE_ACCOUNT não é uma conta de serviço válida; o celular fica sem push.");
  let access: { token: string; until: number } | undefined;

  async function accessToken(force: boolean): Promise<string | undefined> {
    if (!account) return undefined;
    if (!force && access && access.until > now()) return access.token;
    const response = await fetcher(googleToken, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: serviceJwt(account, now()) }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      console.error(`VOID fcm: o Google recusou a conta de serviço: HTTP ${response.status}`);
      return undefined;
    }
    const data = await response.json() as { access_token?: unknown; expires_in?: unknown };
    if (typeof data.access_token !== "string") return undefined;
    const seconds = typeof data.expires_in === "number" ? data.expires_in : 3_600;
    access = { token: data.access_token, until: now() + Math.max(60, seconds - 60) * 1000 };
    return access.token;
  }

  async function send(token: string, bearer: string, secretary?: SecretaryWake): Promise<Response> {
    // The change of the list shows nothing on the phone, and Google lowers the priority of apps whose urgent messages
    // show nothing, which would also delay the actions. So it is urgent only when the phone has a new alarm to set.
    // https://firebase.google.com/docs/cloud-messaging/android-message-priority
    const message = secretary
      ? { data: { wake: "secretary" }, android: { priority: secretary.urgent ? "HIGH" : "NORMAL", ttl: "86400s", collapse_key: "secretary" } }
      : { data: { wake: "1" }, android: { priority: "HIGH", ttl: "30s" } };
    return fetcher(`https://fcm.googleapis.com/v1/projects/${account!.projectId}/messages:send`, {
      method: "POST",
      headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json" },
      // No notification and no content: only "wake". The action itself never leaves the VOID's API.
      body: JSON.stringify({ message: { token, ...message } }),
      signal: AbortSignal.timeout(5_000),
    });
  }

  return {
    configured: !!account,
    async wake(token, secretary) {
      if (!account) return "unconfigured";
      if (!fcmTokenPattern.test(token)) return "gone";
      try {
        let bearer = await accessToken(false);
        if (!bearer) return "failed";
        let response = await send(token, bearer, secretary);
        if (response.status === 401) {
          bearer = await accessToken(true);
          if (!bearer) return "failed";
          response = await send(token, bearer, secretary);
        }
        if (response.ok) return "sent";
        const code = await errorCode(response);
        // The payload is fixed and tested, so INVALID_ARGUMENT here means the token itself.
        if (response.status === 404 || code === "UNREGISTERED" || code === "INVALID_ARGUMENT") return "gone";
        console.error(`VOID fcm: envio falhou: HTTP ${response.status}${code ? " " + code : ""}`);
        return "failed";
      } catch (error) {
        console.error(`VOID fcm: envio falhou: ${error instanceof Error ? error.name : "erro"}`);
        return "failed";
      }
    },
  };
}

async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const data = await response.json() as { error?: { status?: unknown; details?: { errorCode?: unknown }[] } };
    const detail = data.error?.details?.find((item) => typeof item.errorCode === "string")?.errorCode;
    return typeof detail === "string" ? detail : typeof data.error?.status === "string" ? data.error.status : undefined;
  } catch {
    return undefined;
  }
}

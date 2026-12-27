import { createHmac } from "node:crypto";

/**
 * The wake signal of the Void Link, through Ably (free plan). The server holds the key (ABLY_API_KEY, "appId.keyId:
 * secret"); the Link only ever gets a short-lived JWT, signed here, that may subscribe to its own channel and nothing
 * else. The signal itself carries no content: on it, the Link fetches its actions from the VOID with its device token.
 */
export const ablyHost = "https://main.realtime.ably.net";
/** Six hours: a renewal is one API call that wakes the database; Ably allows up to 24 h. */
export const pushTokenSeconds = 6 * 3_600;

export interface PushKey { name: string; secret: string }

export function parseAblyKey(value: string | undefined): PushKey | undefined {
  const text = value?.trim();
  const match = text && /^([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+):([A-Za-z0-9_+/=-]+)$/.exec(text);
  return match ? { name: match[1]!, secret: match[2]! } : undefined;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** A JWT Ably accepts as a token: HS256 with the key secret, kid = key name, capability as a JSON string. */
export function subscribeToken(key: PushKey, channel: string, clientId: string, nowMs = Date.now(), seconds = pushTokenSeconds) {
  const iat = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ typ: "JWT", alg: "HS256", kid: key.name }));
  const claims = base64url(JSON.stringify({ iat, exp: iat + seconds,
    "x-ably-capability": JSON.stringify({ [channel]: ["subscribe"] }), "x-ably-clientId": clientId }));
  const signature = createHmac("sha256", key.secret).update(`${header}.${claims}`).digest("base64url");
  return { token: `${header}.${claims}.${signature}`, expiresAt: (iat + seconds) * 1000 };
}

export interface Push {
  readonly configured: boolean;
  token(channel: string, clientId: string): { token: string; expiresAt: number } | undefined;
  /** Never throws: a lost signal is covered by the Link's safety fetch. */
  wake(channel: string, about?: "secretary"): Promise<boolean>;
}

export function createPush(value: string | undefined, fetcher: typeof fetch = fetch, now: () => number = Date.now): Push {
  const key = parseAblyKey(value);
  return {
    configured: !!key,
    token: (channel, clientId) => key ? subscribeToken(key, channel, clientId, now()) : undefined,
    async wake(channel, about) {
      if (!key) return false;
      try {
        const response = await fetcher(`${ablyHost}/channels/${encodeURIComponent(channel)}/messages?clientType=server`, {
          method: "POST",
          headers: { Authorization: "Basic " + Buffer.from(`${key.name}:${key.secret}`).toString("base64"), "Content-Type": "application/json" },
          body: JSON.stringify({ name: about ?? "wake" }),
          signal: AbortSignal.timeout(3_000),
        });
        return response.ok;
      } catch {
        return false;
      }
    },
  };
}

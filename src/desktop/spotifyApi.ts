import { createHash, randomBytes } from "node:crypto";
import type { DesktopStore } from "./DesktopStore.js";
import { boxKey, seal, unseal } from "./secretBox.js";

/**
 * Spotify by its Web API, for the owner's personal project only (docs/research/desktop-agent.md, section 3).
 *
 * Only two scopes: control playback and read which devices exist and whether something plays. No library, history or
 * profile. Nothing here reads a title, an artist or a cover: search keeps only the URI of the first match, and the
 * player state only `is_playing` and the device type. The API is called only when the user asks; there is no polling.
 */
export const spotifyScopes = ["user-modify-playback-state", "user-read-playback-state"] as const;
export type SpotifyKind = "track" | "artist" | "album" | "playlist";
export type DeviceKind = "pc" | "celular";

export interface SpotifyConfig { clientId: string; clientSecret: string; key: Buffer }

/** Active only with the three variables; a key of the wrong size turns it off (and says so, without the value). */
export function spotifyConfig(env: NodeJS.ProcessEnv): SpotifyConfig | undefined {
  const clientId = env.SPOTIFY_CLIENT_ID?.trim(), clientSecret = env.SPOTIFY_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return undefined;
  const key = boxKey(env.VOID_SPOTIFY_TOKEN_KEY);
  if (!key) {
    console.warn("VOID spotify: VOID_SPOTIFY_TOKEN_KEY ausente ou sem 32 bytes; o Spotify fica desligado.");
    return undefined;
  }
  return { clientId, clientSecret, key };
}

export type SpotifyFailure = "not_connected" | "revoked" | "rate" | "quota" | "forbidden" | "no_device" | "failed";

export class SpotifyError extends Error {
  constructor(readonly kind: SpotifyFailure, readonly retryAfter?: number) {
    super("spotify:" + kind);
    this.name = "SpotifyError";
  }
}

export interface SpotifyDevice { id: string; type: string; active: boolean; volume: number | null; supportsVolume: boolean }

const settings = { enabled: "spotify.enabled", token: "spotify.token", state: "spotify.state" } as const;
const accounts = "https://accounts.spotify.com";
const api = "https://api.spotify.com/v1";
const stateMs = 10 * 60_000;
const requestMs = 8_000;
/** A 429 that asks for up to this many seconds is waited out, at most `rateRetries` times; a longer one is told. */
const shortWaitS = 3;
const rateRetries = 3;
const uriPattern = /^spotify:(track|artist|album|playlist):[A-Za-z0-9]{22}$/;
const digest = (value: string) => createHash("sha256").update("void-spotify-state:" + value).digest("hex");
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export interface SpotifyOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class SpotifyApi {
  private access: { token: string; until: number } | undefined;
  private readonly fetcher: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly config: SpotifyConfig, private readonly store: DesktopStore, options: SpotifyOptions = {}) {
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
    this.now = options.now ?? Date.now;
  }

  // --- The switch and the account

  /** On by default: only an explicit "off" from Painel → Avançado turns it off. */
  async enabled(): Promise<boolean> { return await this.store.setting(settings.enabled) !== "0"; }

  async setEnabled(on: boolean): Promise<void> {
    await this.store.setSetting(settings.enabled, on ? "1" : "0");
    await this.store.log("spotify_switch", { detail: on ? "on" : "off" });
  }

  async connected(): Promise<boolean> {
    const sealed = await this.store.setting(settings.token);
    return !!sealed && unseal(sealed, this.config.key) !== undefined;
  }

  /** The Spotify page that asks the user for the two scopes. The state is single use and kept only as a digest. */
  async authorizeUrl(redirectUri: string): Promise<string> {
    const state = randomBytes(24).toString("base64url");
    await this.store.setSetting(settings.state, JSON.stringify({ hash: digest(state), until: this.now() + stateMs, redirectUri }));
    const url = new URL(accounts + "/authorize");
    url.search = new URLSearchParams({ client_id: this.config.clientId, response_type: "code", redirect_uri: redirectUri,
      scope: spotifyScopes.join(" "), state }).toString();
    return url.toString();
  }

  /** The end of the OAuth round trip. Never logs the code or a token. */
  async finish(code: string | null, state: string | null): Promise<"connected" | "denied" | "invalid" | "failed"> {
    const stored = record(JSON.parse(await this.store.takeSetting(settings.state) ?? "null"));
    if (!state || typeof stored.hash !== "string" || stored.hash !== digest(state) || typeof stored.until !== "number" ||
        stored.until < this.now() || typeof stored.redirectUri !== "string") return "invalid";
    if (!code) {
      await this.store.log("spotify_denied");
      return "denied";
    }
    const body = await this.tokenRequest({ grant_type: "authorization_code", code, redirect_uri: stored.redirectUri }).catch(() => undefined);
    if (!body || typeof body.refresh_token !== "string" || typeof body.access_token !== "string") {
      await this.store.log("spotify_connect_failed");
      return "failed";
    }
    await this.store.setSetting(settings.token, seal(body.refresh_token, this.config.key));
    this.remember(body);
    await this.store.log("spotify_connected");
    return "connected";
  }

  /** "desconecta o spotify", or the access was cut: the sealed token is deleted. */
  async disconnect(reason = "pedido"): Promise<boolean> {
    const had = await this.store.setting(settings.token) !== undefined;
    await this.store.setSetting(settings.token, undefined);
    this.access = undefined;
    if (had) await this.store.log("spotify_disconnected", { detail: reason });
    return had;
  }

  // --- Tokens

  private remember(body: Record<string, unknown>) {
    const seconds = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3_600;
    this.access = { token: String(body.access_token), until: this.now() + seconds * 1_000 };
  }

  /** POST to the token endpoint with the client secret. Throws a SpotifyError for anything but a token. */
  private async tokenRequest(form: Record<string, string>): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetcher(accounts + "/api/token", { method: "POST", signal: AbortSignal.timeout(requestMs),
        headers: { Authorization: "Basic " + Buffer.from(this.config.clientId + ":" + this.config.clientSecret).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
    } catch { throw new SpotifyError("failed"); }
    const body = record(await response.json().catch(() => ({})));
    if (response.ok) return body;
    if (response.status === 429) throw new SpotifyError("rate", retryAfter(response));
    // Expired (180 days), revoked by the user, or replaced: the stored token is useless from here on.
    if (response.status === 400 && body.error === "invalid_grant") throw new SpotifyError("revoked");
    throw new SpotifyError("failed");
  }

  private async token(force = false): Promise<string> {
    if (!force && this.access && this.access.until > this.now() + 30_000) return this.access.token;
    const sealed = await this.store.setting(settings.token);
    const refresh = sealed ? unseal(sealed, this.config.key) : undefined;
    if (!refresh) throw new SpotifyError("not_connected");
    try {
      const body = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
      if (typeof body.access_token !== "string") throw new SpotifyError("failed");
      // Spotify sometimes sends a new refresh token; the old one stops working then.
      if (typeof body.refresh_token === "string" && body.refresh_token !== refresh) {
        await this.store.setSetting(settings.token, seal(body.refresh_token, this.config.key));
      }
      this.remember(body);
      return String(body.access_token);
    } catch (error) {
      if (error instanceof SpotifyError && error.kind === "revoked") await this.disconnect("acesso cortado ou vencido");
      throw error;
    }
  }

  // --- The Web API

  private async call(method: "GET" | "PUT" | "POST", path: string, query: Record<string, string> = {}, body?: unknown): Promise<unknown> {
    let refreshed = false;
    for (let waited = 0; ;) {
      const url = new URL(api + path);
      url.search = new URLSearchParams(query).toString();
      let response: Response;
      try {
        response = await this.fetcher(url.toString(), { method, signal: AbortSignal.timeout(requestMs),
          headers: { Authorization: "Bearer " + await this.token(refreshed), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      } catch (error) {
        if (error instanceof SpotifyError) throw error;
        throw new SpotifyError("failed");
      }
      if (response.status === 204) return undefined;
      const data = record(await response.json().catch(() => ({})));
      if (response.ok) return data;
      if (response.status === 401 && !refreshed) { refreshed = true; continue; }
      if (response.status === 429) {
        const seconds = retryAfter(response);
        // Quota: do not retry on our own, whatever the header says.
        if (record(data.error).reason === "QUOTA_EXCEEDED" || data.reason === "QUOTA_EXCEEDED") throw new SpotifyError("quota", seconds);
        if (seconds > shortWaitS || ++waited > rateRetries) throw new SpotifyError("rate", seconds);
        await this.sleep(seconds * 1_000);
        continue;
      }
      if (response.status === 403) throw new SpotifyError("forbidden");
      if (response.status === 404 && record(data.error).reason === "NO_ACTIVE_DEVICE") throw new SpotifyError("no_device");
      throw new SpotifyError("failed");
    }
  }

  /** The URI of the best match (best_match when Spotify gives one, else the first item), or undefined. Nothing else is read. */
  async search(query: string, kind?: SpotifyKind): Promise<string | undefined> {
    const types: SpotifyKind[] = kind ? [kind] : ["track", "artist", "album", "playlist"];
    const data = record(await this.call("GET", "/search", { q: query.slice(0, 250), type: types.join(","), limit: "1", best_match: "true" }));
    const uriOf = (items: unknown) => (Array.isArray(items) ? items : []).map((item) => record(item).uri)
      .find((uri): uri is string => typeof uri === "string" && uriPattern.test(uri));
    return uriOf(record(data.best_match).items) ?? types.map((type) => uriOf(record(data[type + "s"]).items)).find(Boolean);
  }

  async devices(): Promise<SpotifyDevice[]> {
    const data = record(await this.call("GET", "/me/player/devices"));
    return (Array.isArray(data.devices) ? data.devices : []).map(record)
      .filter((device) => typeof device.id === "string" && device.id && device.is_restricted !== true)
      .map((device) => ({ id: String(device.id), type: String(device.type ?? ""), active: device.is_active === true,
        volume: typeof device.volume_percent === "number" ? device.volume_percent : null, supportsVolume: device.supports_volume !== false }));
  }

  /** Whether something plays, and on which kind of device. The track itself is never read. */
  async playing(): Promise<{ playing: boolean; device: string } | undefined> {
    const data = await this.call("GET", "/me/player");
    if (data === undefined) return undefined;
    const state = record(data);
    return { playing: state.is_playing === true, device: String(record(state.device).type ?? "") };
  }

  async play(uri: string, deviceId?: string): Promise<void> {
    if (!uriPattern.test(uri)) throw new SpotifyError("failed");
    await this.call("PUT", "/me/player/play", deviceId ? { device_id: deviceId } : {},
      uri.startsWith("spotify:track:") ? await this.withNext(uri) : { context_uri: uri });
  }

  /**
   * A track alone leaves nothing to skip to: "próxima" ends the playback and the player goes away. So it plays inside
   * its album or, for a single, before other tracks of the artist. What is read goes only back to Spotify.
   */
  private async withNext(uri: string): Promise<Record<string, unknown>> {
    const alone = { uris: [uri] };
    try {
      const track = record(await this.call("GET", "/tracks/" + uri.split(":")[2]!));
      const album = record(track.album);
      if (typeof album.uri === "string" && uriPattern.test(album.uri) && Number(album.total_tracks) > 1) {
        // The last track of the album would end there too.
        const last = Number(track.track_number) >= Number(album.total_tracks) && !(Number(track.disc_number) > 1);
        if (!last) return { context_uri: album.uri, offset: { uri } };
      }
      const artist = record(Array.isArray(track.artists) ? track.artists[0] : undefined).name;
      if (typeof artist !== "string" || !artist) return alone;
      const found = record(record(await this.call("GET", "/search", { q: `artist:"${artist.replace(/"/g, "")}"`.slice(0, 250), type: "track", limit: "10" })).tracks).items;
      const more = (Array.isArray(found) ? found : []).map((item) => record(item).uri)
        .filter((item): item is string => typeof item === "string" && item !== uri && uriPattern.test(item) && item.startsWith("spotify:track:"));
      return { uris: [uri, ...new Set(more)] };
    } catch { return alone; }
  }

  async pause(): Promise<void> { await this.call("PUT", "/me/player/pause"); }
  async resume(): Promise<void> { await this.call("PUT", "/me/player/play"); }
  async next(): Promise<void> { await this.call("POST", "/me/player/next"); }
  async previous(): Promise<void> { await this.call("POST", "/me/player/previous"); }

  async volume(level: number, deviceId?: string): Promise<void> {
    await this.call("PUT", "/me/player/volume", { volume_percent: String(Math.round(Math.min(100, Math.max(0, level)))),
      ...(deviceId ? { device_id: deviceId } : {}) });
  }

  async transfer(deviceId: string): Promise<void> { await this.call("PUT", "/me/player", {}, { device_ids: [deviceId], play: true }); }
}

function retryAfter(response: Response): number {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 1;
}

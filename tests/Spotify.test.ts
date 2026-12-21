/**
 * Spotify by the Web API (personal use): a fake accounts.spotify.com and api.spotify.com, never the real ones. Checks
 * the two scopes, the sealed refresh token, 429, a cut access, the server's own sentences (no title reaches the model,
 * the history or the log) and that a saved link still goes to the Void Link.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { MainMessage } from "../src/agents/MainAgent.js";
import { DesktopStore } from "../src/desktop/DesktopStore.js";
import { boxKey, seal, unseal } from "../src/desktop/secretBox.js";
import { SpotifyApi, spotifyConfig, SpotifyError, spotifyScopes } from "../src/desktop/spotifyApi.js";
import { failureText, forSpotify, runSpotify, spotifyCommand, spotifyText, spotifyTool } from "../src/desktop/spotifyControl.js";

/** The fixed sentence of a Spotify answer (the narrated fact is tested in tests/Narration.test.ts). */
const spokenText = async (...args: Parameters<typeof runSpotify>) => (await runSpotify(...args)).text;
import type { ModelProvider } from "../src/types/model.js";
import { createWebHandler } from "../src/web/api.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const key = randomBytes(32);
const config = { clientId: "client-id-teste", clientSecret: "client-secret-teste", key };
const track = "spotify:track:4u7EnebtmKWzUH433cf5Qv";
const playlist = "spotify:playlist:37i9dQZF1DXcBWIGoYBM5M";
/** What Spotify returns besides the URI: none of it may reach a reply, a model, the history or the log. */
const secretTitle = "Título Que Não Pode Vazar";

interface Call { method: string; url: URL; body: string; auth: string }

function fakeSpotify() {
  const calls: Call[] = [];
  const state = { refreshGrant: "ok" as "ok" | "revoked" | "rotate", devices: [] as Record<string, unknown>[], playing: undefined as boolean | undefined,
    next: [] as Response[], afterOpen: [] as Record<string, unknown>[] };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = String(init?.body ?? "");
    calls.push({ method: init?.method ?? "GET", url, body, auth: new Headers(init?.headers).get("authorization") ?? "" });
    if (url.origin === "https://accounts.spotify.com") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        return form.get("code") === "codigo-bom" ? Response.json({ access_token: "acesso-1", refresh_token: "refresh-1", expires_in: 3600 })
          : Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      if (state.refreshGrant === "revoked") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "acesso-2", expires_in: 3600, ...(state.refreshGrant === "rotate" ? { refresh_token: "refresh-2" } : {}) });
    }
    const queued = state.next.shift();
    if (queued) return queued;
    if (url.pathname === "/v1/search") {
      return Response.json({ best_match: { items: [{ uri: track, name: secretTitle, artists: [{ name: secretTitle }] }] },
        tracks: { items: [{ uri: track, name: secretTitle }] }, playlists: { items: [null, { uri: playlist, name: secretTitle }] } });
    }
    if (url.pathname === "/v1/me/player/devices") return Response.json({ devices: state.devices });
    if (url.pathname === "/v1/me/player" && (init?.method ?? "GET") === "GET") {
      return state.playing === undefined ? new Response(null, { status: 204 })
        : Response.json({ is_playing: state.playing, device: { type: "Computer", name: "PC-DO-JOELSON" }, item: { name: secretTitle } });
    }
    return new Response(null, { status: 204 });
  };
  const api = (path: string) => calls.filter(({ url }) => url.origin === "https://api.spotify.com" && url.pathname === path);
  return { calls, state, fetcher, api };
}

const pc = { id: "aparelho-pc", type: "Computer", is_active: false, volume_percent: 40, supports_volume: true, name: "PC-DO-JOELSON" };
const phone = { id: "aparelho-celular", type: "Smartphone", is_active: true, volume_percent: 70, supports_volume: true, name: "Celular" };

async function connected(t: TestContext, fake = fakeSpotify(), now = () => 1_800_000_000_000) {
  const store = new DesktopStore(join(tempDirectory("void-spotify-"), "d.sqlite"), now);
  t.after(() => store.close());
  const slept: number[] = [];
  const api = new SpotifyApi(config, store, { fetch: fake.fetcher, now, sleep: async (ms) => { slept.push(ms); } });
  const url = new URL(await api.authorizeUrl("https://void.example/api/spotify/callback"));
  assert.equal(await api.finish("codigo-bom", url.searchParams.get("state")), "connected");
  return { store, api, fake, slept, run: { api, sleep: async () => {} } };
}

test("the commands: play by kind and device, controls, volume, transfer, liked songs and the account", () => {
  const cases: [string, unknown][] = [
    ["toca bohemian rhapsody", { kind: "play", query: "bohemian rhapsody" }],
    ["Void, toca a música Garota de Ipanema no Spotify", { kind: "play", query: "garota de ipanema", type: "track" }],
    ["toca o artista Djavan no celular", { kind: "play", query: "djavan", type: "artist", device: "celular" }],
    ["toca o álbum Clube da Esquina", { kind: "play", query: "clube da esquina", type: "album" }],
    ["coloca a playlist lofi no spotify", { kind: "play", query: "lofi", type: "playlist" }],
    ["toca no PC", { kind: "transfer", device: "pc" }],
    ["passa pro celular", { kind: "transfer", device: "celular" }],
    ["passa a música para o computador", { kind: "transfer", device: "pc" }],
    ["toca minhas curtidas", { kind: "liked" }],
    ["volume do spotify em 30", { kind: "volume", level: 30 }],
    ["abaixa o volume do spotify", { kind: "volume", step: -1 }],
    ["pausa o spotify", { kind: "pause", explicit: true }],
    ["pausa", { kind: "pause", explicit: false }],
    ["continua", { kind: "resume", explicit: false }],
    ["próxima música no spotify", { kind: "next", explicit: true }],
    ["música anterior", { kind: "previous", explicit: false }],
    ["desconecta o spotify", { kind: "disconnect" }],
    ["conecta o spotify", { kind: "connect" }],
  ];
  for (const [message, expected] of cases) assert.deepEqual(spotifyCommand(message), expected, message);
  for (const message of ["coloca a janela na esquerda", "volume 30", "toca o que?", "abre o spotify", "salva a playlist foco com o link x", "toca spotify"]) {
    assert.equal(spotifyCommand(message), undefined, message);
  }
});

test("the refresh token is sealed with AES-256-GCM: another key or a changed byte opens nothing", () => {
  const sealed = seal("refresh-secreto", key);
  assert.ok(!sealed.includes("refresh-secreto"));
  assert.equal(unseal(sealed, key), "refresh-secreto");
  assert.equal(unseal(sealed, randomBytes(32)), undefined);
  assert.equal(unseal(sealed.slice(0, -2) + (sealed.endsWith("A") ? "BB" : "AA"), key), undefined);
  assert.equal(boxKey(key.toString("base64"))?.length, 32);
  assert.equal(boxKey(key.toString("hex"))?.length, 32);
  assert.equal(boxKey("curta"), undefined);
  assert.equal(spotifyConfig({ SPOTIFY_CLIENT_ID: "a", SPOTIFY_CLIENT_SECRET: "b" }), undefined, "no key: off");
  assert.equal(spotifyConfig({ SPOTIFY_CLIENT_ID: "a", VOID_SPOTIFY_TOKEN_KEY: key.toString("base64") }), undefined);
  assert.ok(spotifyConfig({ SPOTIFY_CLIENT_ID: "a", SPOTIFY_CLIENT_SECRET: "b", VOID_SPOTIFY_TOKEN_KEY: key.toString("base64") }));
});

test("connecting asks only the two scopes; the state is single use; the token is stored sealed and never logged", async (t) => {
  const fake = fakeSpotify();
  const store = new DesktopStore(join(tempDirectory("void-spotify-"), "d.sqlite"));
  t.after(() => store.close());
  const api = new SpotifyApi(config, store, { fetch: fake.fetcher });
  const url = new URL(await api.authorizeUrl("https://void.example/api/spotify/callback"));
  assert.equal(url.origin + url.pathname, "https://accounts.spotify.com/authorize");
  assert.equal(url.searchParams.get("scope"), "user-modify-playback-state user-read-playback-state");
  assert.deepEqual([...spotifyScopes], ["user-modify-playback-state", "user-read-playback-state"]);
  assert.equal(url.searchParams.get("redirect_uri"), "https://void.example/api/spotify/callback");
  const state = url.searchParams.get("state")!;
  assert.equal(await api.finish("codigo-bom", "estado-errado"), "invalid");
  assert.equal(await api.finish("codigo-bom", state), "invalid", "a wrong state burns the open one");
  const again = new URL(await api.authorizeUrl("https://void.example/api/spotify/callback")).searchParams.get("state")!;
  assert.equal(await api.finish("codigo-bom", again), "connected");
  assert.equal(await api.finish("codigo-bom", again), "invalid", "single use");
  assert.equal(await api.connected(), true);
  const sealed = await store.setting("spotify.token");
  assert.ok(sealed && !sealed.includes("refresh-1") && unseal(sealed, key) === "refresh-1");
  const exchange = fake.calls.find(({ body }) => body.includes("authorization_code"))!;
  assert.equal(exchange.auth, "Basic " + Buffer.from("client-id-teste:client-secret-teste").toString("base64"));
  assert.match(exchange.body, /redirect_uri=https%3A%2F%2Fvoid\.example%2Fapi%2Fspotify%2Fcallback/);
  const log = JSON.stringify(await store.recentLog());
  for (const secret of ["refresh-1", "acesso-1", "codigo-bom", "client-secret-teste", state]) assert.ok(!log.includes(secret), secret);
  // A user who says no at Spotify's page.
  const denied = new URL(await api.authorizeUrl("https://void.example/api/spotify/callback")).searchParams.get("state")!;
  assert.equal(await api.finish(null, denied), "denied");
});

test("play: the best match's URI only; with no device open, the Link opens Spotify on the PC and it tries again", async (t) => {
  const { api, fake, run } = await connected(t);
  let opened = 0;
  fake.state.devices = [];
  const reply = await spokenText({ ...run, openOnPc: async () => { opened++; fake.state.devices = [pc]; return true; } },
    { kind: "play", query: "bohemian rhapsody" });
  assert.equal(reply, "Tocando agora no PC.");
  assert.equal(opened, 1);
  const search = fake.api("/v1/search")[0]!.url.searchParams;
  assert.equal(search.get("best_match"), "true");
  assert.equal(search.get("limit"), "1");
  assert.equal(search.get("q"), "bohemian rhapsody");
  const play = fake.api("/v1/me/player/play")[0]!;
  assert.equal(play.method, "PUT");
  assert.equal(play.url.searchParams.get("device_id"), "aparelho-pc");
  assert.deepEqual(JSON.parse(play.body), { uris: [track] });
  // An album or playlist is a context.
  fake.state.devices = [phone];
  fake.state.next.push(Response.json({ playlists: { items: [null, { uri: playlist, name: secretTitle }] } }));
  assert.equal(await spokenText(run, { kind: "play", query: "lofi", type: "playlist" }), "Tocando agora no celular.");
  assert.deepEqual(JSON.parse(fake.api("/v1/me/player/play").at(-1)!.body), { context_uri: playlist });
  // Nothing found; no device and no PC paired.
  fake.state.next.push(Response.json({ tracks: { items: [] } }));
  assert.equal(await spokenText(run, { kind: "play", query: "xyzzy", type: "track" }), spotifyText.notFound);
  fake.state.devices = [];
  assert.equal(await spokenText(run, { kind: "play", query: "jazz" }), spotifyText.noDevice);
  assert.ok(await api.connected());
});

test("pause, resume, next, previous, volume and transfer answer with the server's sentence", async (t) => {
  const { fake, run } = await connected(t);
  fake.state.devices = [pc, phone];
  assert.equal(await spokenText(run, { kind: "pause", explicit: true }), "Pausei o Spotify.");
  assert.equal(await spokenText(run, { kind: "resume", explicit: true }), "Continuei a música no Spotify.");
  assert.equal(await spokenText(run, { kind: "next", explicit: true }), "Próxima faixa.");
  assert.equal(await spokenText(run, { kind: "previous", explicit: true }), "Voltei uma faixa.");
  assert.equal(await spokenText(run, { kind: "volume", level: 30 }), "Volume do Spotify em 30%.");
  assert.equal(fake.api("/v1/me/player/volume").at(-1)!.url.searchParams.get("device_id"), "aparelho-celular");
  assert.equal(await spokenText(run, { kind: "volume", step: -1 }), "Volume do Spotify em 60%.", "the active device was at 70");
  assert.equal(await spokenText(run, { kind: "transfer", device: "pc" }), "Passei o Spotify para o PC.");
  assert.deepEqual(JSON.parse(fake.api("/v1/me/player").at(-1)!.body), { device_ids: ["aparelho-pc"], play: true });
  fake.state.devices = [pc];
  assert.match(await spokenText(run, { kind: "transfer", device: "celular" }), /Não achei o celular/);
  assert.equal(await spokenText(run, { kind: "liked" }), spotifyText.liked);
  assert.equal(fake.api("/v1/me/tracks").length, 0, "the library is never read");
});

test("429: a short Retry-After is waited out a few times; a long one and an exhausted quota are told, not retried", async (t) => {
  const { fake, run, slept } = await connected(t);
  const limited = (seconds: number, body: object = {}) => Response.json(body, { status: 429, headers: { "Retry-After": String(seconds) } });
  fake.state.next.push(limited(2));
  assert.equal(await spokenText(run, { kind: "pause", explicit: true }), "Pausei o Spotify.");
  assert.deepEqual(slept, [2000]);
  fake.state.next.push(limited(30));
  assert.equal(await spokenText(run, { kind: "pause", explicit: true }), "O Spotify pediu para esperar 30 s. Tente de novo depois.");
  fake.state.next.push(limited(2, { error: { status: 429, reason: "QUOTA_EXCEEDED" } }));
  assert.match(await spokenText(run, { kind: "next", explicit: true }), /cota do app no Spotify acabou/);
  assert.deepEqual(slept, [2000], "neither was waited out");
  for (let index = 0; index < 4; index++) fake.state.next.push(limited(1));
  assert.match(await spokenText(run, { kind: "next", explicit: true }), /esperar 1 s/, "at most three retries");
  fake.state.next.push(Response.json({ error: { status: 403, reason: "PREMIUM_REQUIRED" } }, { status: 403 }));
  assert.match(await spokenText(run, { kind: "next", explicit: true }), /exige Premium/);
});

test("an expired access is refreshed once; a new refresh token replaces the old; a cut access deletes it and says so", async (t) => {
  let now = 1_800_000_000_000;
  const { store, api, fake, run } = await connected(t, fakeSpotify(), () => now);
  now += 2 * 3_600_000;
  fake.state.refreshGrant = "rotate";
  assert.equal(await spokenText(run, { kind: "next", explicit: true }), "Próxima faixa.");
  assert.equal(unseal((await store.setting("spotify.token"))!, key), "refresh-2");
  // A 401 in the middle: one refresh, then the call again.
  fake.state.refreshGrant = "ok";
  fake.state.next.push(new Response(null, { status: 401 }));
  assert.equal(await spokenText(run, { kind: "previous", explicit: true }), "Voltei uma faixa.");
  assert.equal(fake.calls.filter(({ body }) => body.includes("refresh_token=refresh-2")).length, 1);
  now += 2 * 3_600_000;
  fake.state.refreshGrant = "revoked";
  assert.equal(await spokenText(run, { kind: "pause", explicit: true }), failureText(new SpotifyError("revoked")));
  assert.equal(await store.setting("spotify.token"), undefined, "deleted");
  assert.equal(await api.connected(), false);
  assert.equal(await spokenText(run, { kind: "pause", explicit: true }), spotifyText.notConnected);
});

test("a bare \"pausa\" or \"próxima\" is Spotify's only while its player says so", async (t) => {
  const { api, fake } = await connected(t);
  fake.state.playing = true;
  assert.equal(await forSpotify(api, { kind: "pause", explicit: false }), true);
  assert.equal(await forSpotify(api, { kind: "resume", explicit: false }), false);
  fake.state.playing = false;
  assert.equal(await forSpotify(api, { kind: "next", explicit: false }), false);
  assert.equal(await forSpotify(api, { kind: "resume", explicit: false }), true);
  fake.state.playing = undefined;
  assert.equal(await forSpotify(api, { kind: "pause", explicit: false }), false, "nothing on Spotify: the media keys get it");
  assert.equal(await forSpotify(api, { kind: "pause", explicit: true }), true);
});

test("the model's tool: only the user's words are searched, never from outside content, and the answer is the server's fact", async (t) => {
  const { fake, run } = await connected(t);
  fake.state.devices = [pc];
  const message = "bota pra tocar aquela do Queen, bohemian rhapsody";
  const tool = spotifyTool(run, message, () => false);
  // The model gets only the structured fact: no track, artist or device name, not even the words it searched.
  const answer = await tool.run({ action: "tocar", query: "Bohemian Rhapsody", kind: "musica" }, new AbortController().signal);
  assert.deepEqual(JSON.parse(answer), { action: "tocar no Spotify o que o usuário pediu", target: "PC", status: "feito" });
  assert.doesNotMatch(answer, /bohemian|queen|aparelho-pc/i);
  assert.match(await tool.run({ action: "tocar", query: "never gonna give you up" }, new AbortController().signal), /suas palavras/);
  assert.equal(fake.api("/v1/search").length, 1);
  const tainted = spotifyTool(run, message, () => true);
  assert.match(await tainted.run({ action: "tocar", query: "queen" }, new AbortController().signal), /conteúdo de pesquisa/);
  await assert.rejects(tool.run({ action: "voar" }, new AbortController().signal));
});

// --- Through the VOID: the switch, the routes, the history

const site = "void.example";

function host(t: TestContext, fake = fakeSpotify()) {
  const asked: string[] = [];
  const mock: ModelProvider = { id: "spotify-mock", async generate({ model, messages }) {
    asked.push(messages.map(({ content }) => content).join("\n"));
    return { model, content: JSON.stringify({ mode: "direct", response: "Certo." }) };
  } };
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-spotify-web-"), "web.sqlite"), mock, periodicPurge: false,
    push: { configured: false, token: () => undefined, async wake() { return false; } }, spotify: { config, fetch: fake.fetcher, sleep: async () => {} },
    desktopOptions: { waitMs: 60, pollMs: 5 } });
  t.after(() => runtime.close());
  const handler = createWebHandler(runtime, { hosted: true });
  const send = (path: string, method = "GET", payload?: object) => handler(new Request("https://" + site + path, {
    method, redirect: "manual", headers: { host: site, ...(method === "GET" ? {} : { origin: "https://" + site }), ...(payload ? { "content-type": "application/json" } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}) }));
  const say = async (message: string) => {
    const messages: MainMessage[] = [];
    await runtime.main.run({ sessionId: "s", message, context: { executionId: "e-" + Math.random(), signal: new AbortController().signal,
      permissions: runtime.permissions, budgetLimit: 0, metadata: {} } }, (m) => { messages.push(m); });
    return messages.find(({ type }) => type === "final")?.text;
  };
  return { runtime, send, say, asked, fake };
}

test("routes: connect redirects to Spotify, the callback checks the state, the switch is kept on the server", async (t) => {
  const { runtime, send, fake, say } = host(t);
  assert.deepEqual(await (await send("/api/spotify")).json(), { enabled: true, connected: false });
  const connect = await send("/api/spotify/connect");
  assert.equal(connect.status, 302);
  const authorize = new URL(connect.headers.get("location")!);
  assert.equal(authorize.searchParams.get("redirect_uri"), "https://void.example/api/spotify/callback");
  const bad = await send("/api/spotify/callback?code=codigo-bom&state=outro");
  assert.equal(bad.headers.get("location"), "/?spotify=invalid");
  const again = new URL((await send("/api/spotify/connect")).headers.get("location")!).searchParams.get("state")!;
  const good = await send(`/api/spotify/callback?code=codigo-bom&state=${again}`);
  assert.equal(good.headers.get("location"), "/?spotify=connected");
  assert.equal(good.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await (await send("/api/spotify")).json(), { enabled: true, connected: true });
  // Off: the commands are not Spotify's anymore, and connect is refused.
  assert.deepEqual(await (await send("/api/spotify", "POST", { enabled: false })).json(), { enabled: false, connected: true });
  assert.equal((await send("/api/spotify/connect")).status, 409);
  fake.state.devices = [pc];
  const before = fake.calls.length;
  assert.notEqual(await say("toca bohemian rhapsody no spotify"), "Tocando agora no PC.");
  assert.equal(fake.calls.length, before, "off: no call to Spotify");
  await send("/api/spotify", "POST", { enabled: true });
  assert.equal(await say("toca bohemian rhapsody no spotify"), "Tocando agora no PC.");
  // "desconecta o spotify" deletes the sealed token.
  assert.match((await say("desconecta o spotify"))!, /Desconectei o Spotify/);
  assert.equal(await runtime.desktop.store.setting("spotify.token"), undefined);
  assert.equal(await say("toca bohemian rhapsody no spotify"), spotifyText.notConnected);
  assert.equal((await send("/api/spotify", "POST", { enabled: "sim" })).status, 400);
});

test("without the variables the routes do not exist and the commands are the Link's, as before", async (t) => {
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-spotify-off-"), "web.sqlite"), mockDelay: 0, periodicPurge: false, spotify: null });
  t.after(() => runtime.close());
  const handler = createWebHandler(runtime, { hosted: true });
  for (const path of ["/api/spotify", "/api/spotify/connect", "/api/spotify/callback?code=x&state=y"]) {
    assert.equal((await handler(new Request("https://" + site + path, { headers: { host: site } }))).status, 404, path);
  }
  assert.equal(runtime.desktop.spotify, undefined);
});

test("no title reaches the model, the history or the log; a saved link still goes to the Void Link", async (t) => {
  const { runtime, send, say, asked, fake } = host(t);
  const state = new URL((await send("/api/spotify/connect")).headers.get("location")!).searchParams.get("state")!;
  await send(`/api/spotify/callback?code=codigo-bom&state=${state}`);
  fake.state.devices = [pc];
  assert.equal(await say("toca o artista Djavan"), "Tocando agora no PC.");
  assert.equal(asked.length, 0, "a plain command never reaches the model");
  const history = JSON.stringify(await runtime.conversations.history("s", 5));
  assert.ok(history.includes("Tocando agora no PC.") && !history.includes(secretTitle));
  assert.ok(!JSON.stringify(await runtime.desktop.store.recentLog()).includes(secretTitle));
  // "toca foco" with a saved link: the Link opens it, Spotify's API is not called.
  assert.match((await say("salva a playlist foco com o link https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"))!, /Salvei "foco"/);
  const { code } = await runtime.desktop.store.createPairingCode();
  assert.ok("device" in await runtime.desktop.store.pair({ code, name: "PC", platform: "windows", capabilities: ["apps", "web", "media"] }));
  const calls = fake.calls.length;
  assert.match(await say("toca foco") ?? "", /não respondeu/, "queued for the Link, which is off in this test");
  assert.equal(fake.calls.length, calls, "Spotify's API is not called");
});

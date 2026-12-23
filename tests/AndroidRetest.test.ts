/**
 * What failed when 0.4.19 was tried on a real phone, one test per failure: finding the phone in other words, Spotify
 * closed, "próxima" ending the playback, the phone's volume, status and copy by phrases the host did not read, and the
 * same phone paired twice. The phone, Firebase and Spotify are simulated; nothing real is touched.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { actionSpec, digits, groundedIn } from "../src/desktop/catalog.js";
import { DesktopStore } from "../src/desktop/DesktopStore.js";
import type { WakeResult } from "../src/desktop/fcm.js";
import { failureOf } from "../src/desktop/narration.js";
import { SpotifyApi } from "../src/desktop/spotifyApi.js";
import { runSpotify, spotifyCommand, type SpotifyRun } from "../src/desktop/spotifyControl.js";
import { createWebHandler } from "../src/web/api.js";
import { createWebRuntime } from "../src/web/runtime.js";
import { tempDirectory } from "./support/sqliteTemp.js";

const site = "void.example";
const fcm = (letter: string) => "fcm-token-" + letter.repeat(60);
const all = ["apps", "web", "media", "system", "text"];

function host(t: TestContext) {
  const ran: { device: string; name: string; params: Record<string, unknown> }[] = [];
  /** Installed apps by Firebase token: what Firebase would reach. */
  const apps = new Map<string, string>();
  const runtime = createWebRuntime({ filename: join(tempDirectory("void-retest-"), "web.sqlite"), mockDelay: 0, periodicPurge: false,
    push: { configured: false, token: () => undefined, async wake() { return false; } }, spotify: null, desktopOptions: { waitMs: 1_500, pollMs: 10, settleMs: 0 },
    fcm: { configured: true, async wake(token): Promise<WakeResult> {
      const device = apps.get(token);
      if (!device) return "gone";
      setTimeout(() => void (async () => {
        const { action } = await (await link("next", device, { mode: "push" })).json() as { action?: { id: string; name: string; params: Record<string, unknown> } | null };
        if (!action) return;
        ran.push({ device, name: action.name, params: action.params });
        await link("result", device, { actionId: action.id, ok: true, detail: `Feito: ${action.name}.` });
      })(), 5);
      return "sent";
    } } });
  const handler = createWebHandler(runtime, { hosted: true });
  t.after(() => runtime.close());
  const send = (path: string, method: string, payload?: object) => handler(new Request("https://" + site + path, { method,
    headers: { host: site, origin: "https://" + site, "content-type": "application/json" }, ...(payload ? { body: JSON.stringify(payload) } : {}) }));
  const link = (op: string, token: string | undefined, payload: object) => handler(new Request(`https://${site}/api/desktop/link/${op}`, {
    method: "POST", headers: { host: site, "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(payload) }));
  const pair = async (fcmToken: string, name = "SM-S911B") => {
    const shown = await (await send("/api/desktop/pairing", "POST", { qr: true })).json() as { link: string };
    const code = new URL(shown.link).searchParams.get("code")!;
    const paired = await (await link("pair", undefined, { code, name, platform: "android", capabilities: all, fcmToken })).json() as { token: string; deviceId: string };
    apps.set(fcmToken, paired.token);
    return paired;
  };
  const pairPc = async () => {
    const { code } = await (await send("/api/desktop/pairing", "POST", {})).json() as { code: string };
    await link("pair", undefined, { code, name: "PC", platform: "windows", capabilities: [...all, "windows", "files"] });
  };
  const say = (message: string, from: "phone" | "computer" = "phone") => runtime.desktop.spokenCommand({ sessionId: "s", message, from });
  return { store: runtime.desktop.store, runtime, link, pair, pairPc, say, ran, apps };
}

test("1. finding the phone: every common way of asking rings it, and the model's tool accepts it too", async (t) => {
  const { pair, pairPc, say, ran } = host(t);
  await pair(fcm("a"));
  await pairPc();
  const phrases = ["cadê meu celular", "toca meu celular", "Toca o meu celular.", "faz meu celular tocar", "faz o celular tocar alto", "onde está meu celular?",
    "onde tá o meu telefone", "onde eu deixei meu celular?", "acha meu celular", "me ajuda a achar meu celular", "perdi meu celular", "não acho meu celular",
    "meu celular sumiu", "bota meu celular pra tocar", "void, procura meu celular"];
  // A device takes at most 20 actions a minute: the phrases are split between where the user speaks from.
  for (const [from, list] of [["phone", phrases.slice(0, 8)], ["computer", phrases.slice(8)]] as const) {
    for (const phrase of list) {
      const before = ran.length;
      assert.equal((await say(phrase, from))?.fact?.action, "tocar o celular", `${from}: ${phrase}`);
      assert.equal(ran.at(-1)?.name, "phone.ring", phrase);
      assert.equal(ran.length, before + 1, phrase);
      assert.equal(groundedIn(actionSpec("phone.ring")!, {}, phrase), true, `tool: ${phrase}`);
      assert.equal(spotifyCommand(phrase), undefined, `not a music: ${phrase}`);
    }
  }
  for (const phrase of phrases) assert.equal(groundedIn(actionSpec("phone.ring")!, {}, phrase), true, `tool: ${phrase}`);
  assert.deepEqual(spotifyCommand("toca djavan no celular"), { kind: "play", query: "djavan", device: "celular" }, "music still goes to Spotify");
});

test("4, 5 and 6. volume, status and copy with the phone in the middle of the phrase", async (t) => {
  const { pair, pairPc, say, ran } = host(t);
  await pair(fcm("a"));
  await pairPc();
  const cases: [string, string, Record<string, unknown>][] = [
    ["volume do celular em 30", "volume.set", { level: 30 }], ["coloca o volume do meu celular em trinta e cinco", "volume.set", { level: 35 }],
    ["volume em 40 no celular", "volume.set", { level: 40 }], ["aumenta o volume do celular", "volume.up", {}],
    ["estado do celular", "system.status", {}], ["qual o estado do meu celular?", "system.status", {}], ["bateria do celular", "system.status", {}],
    ["copia no celular Olá, Mundo", "clipboard.write", { text: "Olá, Mundo" }], ["copia Olá, Mundo no celular", "clipboard.write", { text: "Olá, Mundo" }],
  ];
  // From the PC: the named phone does it, never the PC.
  for (const [phrase, name, params] of cases) {
    assert.equal((await say(phrase, "computer"))?.fact?.target, "celular", phrase);
    assert.deepEqual({ name: ran.at(-1)?.name, params: ran.at(-1)?.params }, { name, params }, phrase);
  }
  assert.equal(await say("copia isso no celular"), undefined, "\"isso\" is not the text: the conversation reads it");
  assert.equal(await say("copia o link no celular"), undefined);
  assert.equal(groundedIn(actionSpec("system.status")!, {}, "me fala o estado do celular"), true, "the model's call is not refused");
  assert.equal(groundedIn(actionSpec("volume.set")!, { level: 30 }, "deixa o som do celular em trinta"), true);
  assert.equal(digits("vinte e um, cem e dez"), "21, 100 e 10");
  // Why a copy failed is told in the app's fixed words; anything else, which could be the text itself, is not.
  assert.match(failureOf("clipboard.write", "o Android não deixou copiar com o app fechado. Ligue \"Exibir sobre outros apps\" no app Void Link"), /não deixou copiar/);
  assert.equal(failureOf("clipboard.write", "não copiei senha-do-banco"), "erro desconhecido");
});

test("7. the same phone paired again replaces its old record; another phone of the same model stays", async (t) => {
  const { store, link, pair, say, ran, apps } = host(t);
  const names = async () => (await store.devices()).map(({ id }) => id);
  const first = await pair(fcm("a"));
  // Disconnected in the app and paired again: same installation, same Firebase token.
  const second = await pair(fcm("a"));
  assert.deepEqual(await names(), [second.deviceId]);
  assert.equal((await link("next", first.token, {})).status, 401, "the old token is dead");
  assert.equal((await say("liga a lanterna"))?.fact?.status, "feito");
  assert.equal(ran.at(-1)?.device, second.token);
  // The app reinstalled: a new Firebase token, and the old one is gone at Firebase.
  apps.delete(fcm("a"));
  const third = await pair(fcm("b"));
  assert.deepEqual(await names(), [third.deviceId]);
  // Somebody else's phone of the same model answers Firebase: both stay.
  const other = await pair(fcm("c"));
  assert.deepEqual(await names(), [third.deviceId, other.deviceId]);
  // "Esquecer" in the app withdraws the device at the server too.
  assert.equal((await link("forget", other.token, {})).status, 200);
  assert.deepEqual(await names(), [third.deviceId]);
  // Duplicates left by 0.4.19 go away when the app opens (hello).
  const { code } = await store.createPairingCode("qr");
  const stale = await store.pair({ code, name: "SM-S911B", platform: "android", capabilities: all });
  assert.ok("device" in stale);
  await store.setFcmToken(stale.device.id, fcm("b"));
  assert.equal((await names()).length, 2);
  assert.equal((await link("hello", third.token, { mode: "push", capabilities: all })).status, 200);
  assert.deepEqual(await names(), [third.deviceId]);
});

// --- Spotify

const track = "spotify:track:4u7EnebtmKWzUH433cf5Qv";
const album = "spotify:album:6i6folBtxKV28WX3msQ4FE";
const pcPlayer = { id: "p", type: "Computer", is_active: false, supports_volume: true };
const phonePlayer = { id: "c", type: "Smartphone", is_active: false, supports_volume: false };

async function spotify(t: TestContext, info: object = {}) {
  const state = { devices: [] as object[], info: info as object, refusals: 0 };
  const plays: { device: string | null; body: unknown }[] = [];
  const store = new DesktopStore(join(tempDirectory("void-retest-"), "d.sqlite"));
  t.after(() => store.close());
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === "https://accounts.spotify.com") return Response.json({ access_token: "a", refresh_token: "r", expires_in: 3600 });
    if (url.pathname === "/v1/search") {
      return Response.json({ tracks: { items: url.searchParams.get("q")!.startsWith("artist:") ? [{ uri: track }, { uri: "spotify:track:1111111111111111111111" }] : [{ uri: track }] } });
    }
    if (url.pathname.startsWith("/v1/tracks/")) return Response.json(state.info);
    if (url.pathname === "/v1/me/player/devices") return Response.json({ devices: state.devices });
    if (url.pathname === "/v1/me/player/play") {
      if (state.refusals-- > 0) return Response.json({ error: { status: 404, message: "Device not found" } }, { status: 404 });
      plays.push({ device: url.searchParams.get("device_id"), body: JSON.parse(String(init?.body)) });
    }
    return new Response(null, { status: 204 });
  };
  const api = new SpotifyApi({ clientId: "i", clientSecret: "s", key: randomBytes(32) }, store, { fetch: fetcher });
  await api.finish("codigo", new URL(await api.authorizeUrl("https://void.example/cb")).searchParams.get("state"));
  return { api, state, plays };
}
const song = { kind: "play", query: "bohemian rhapsody" } as const;

test("2. Spotify closed: the Void Link opens it where the user is, waits for it and plays there", async (t) => {
  const { api, state, plays } = await spotify(t);
  for (const [home, player, words] of [["celular", phonePlayer, "Tocando agora no celular."], ["pc", pcPlayer, "Tocando agora no PC."]] as const) {
    state.devices = home === "celular" ? [pcPlayer] : [];
    let reads = 0;
    const opened: string[] = [];
    // The player shows up only at the third read, and refuses the first order.
    const run: SpotifyRun = { api, home: async () => home, openOnPc: async () => { opened.push("pc"); return true; }, openOnPhone: async () => { opened.push("celular"); return true; },
      sleep: async () => { if (++reads === 3) { state.devices = [player]; state.refusals = 1; } } };
    assert.equal((await runSpotify(run, song)).text, words);
    assert.deepEqual(opened, [home], "only the user's own device is opened");
    assert.equal(plays.at(-1)?.device, player.id);
  }
  // It never shows up, or could not be opened: said as it is, and nothing plays elsewhere.
  state.devices = [pcPlayer];
  const played = plays.length;
  for (const open of [true, false]) {
    const answer = await runSpotify({ api, home: async () => "celular", openOnPhone: async () => open, sleep: async () => {} }, song);
    assert.match(answer.text, /Tentei abrir o Spotify no celular/);
    assert.equal(answer.fact?.status, "falhou");
  }
  assert.equal(plays.length, played);
  // Something already active wins.
  state.devices = [{ ...pcPlayer, is_active: true }];
  assert.equal((await runSpotify({ api, home: async () => "celular", openOnPhone: async () => { throw new Error("not opened"); }, sleep: async () => {} }, song)).text, "Tocando agora no PC.");
});

test("2. on the phone, opening Spotify is app.open through the Void Link, even with a PC paired", async (t) => {
  const { runtime, pair, pairPc, ran } = host(t);
  await pair(fcm("a"));
  await pairPc();
  const run = (from: "phone" | "computer") => (runtime.desktop as unknown as { spotifyRun(api: SpotifyApi, turn: object): SpotifyRun })
    .spotifyRun({} as SpotifyApi, { sessionId: "s", message: "toca bohemian rhapsody", from });
  assert.equal(await run("phone").home!(), "celular");
  assert.equal(await run("computer").home!(), "pc");
  assert.equal(await run("phone").openOnPhone!(), true);
  assert.deepEqual({ name: ran.at(-1)?.name, params: ran.at(-1)?.params }, { name: "app.open", params: { name: "spotify" } });
});

test("3. a song leaves something to skip to: \"próxima\" does not end the playback and close the player", async (t) => {
  const { api, state, plays } = await spotify(t);
  const run: SpotifyRun = { api, sleep: async () => {} };
  state.devices = [{ ...phonePlayer, is_active: true }];
  state.info = { track_number: 11, disc_number: 1, album: { uri: album, total_tracks: 12 }, artists: [{ name: "Queen" }] };
  await runSpotify(run, song);
  assert.deepEqual(plays.at(-1)?.body, { context_uri: album, offset: { uri: track } });
  for (const info of [{ track_number: 1, album: { uri: album, total_tracks: 1 }, artists: [{ name: "Queen" }] },
    { track_number: 12, disc_number: 1, album: { uri: album, total_tracks: 12 }, artists: [{ name: "Queen" }] }]) {
    state.info = info;
    await runSpotify(run, song);
    assert.deepEqual(plays.at(-1)?.body, { uris: [track, "spotify:track:1111111111111111111111"] }, "a single, or the album's last track");
  }
});

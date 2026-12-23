import { ToolInputError, type LoopTool } from "../conversation/toolLoop.js";
import { words } from "./aliases.js";
import { clean } from "./intents.js";
import { factJson, type NarratedFact, type NarratedTarget, type Spoken } from "./narration.js";
import { type DeviceKind, type SpotifyApi, type SpotifyDevice, SpotifyError, type SpotifyKind } from "./spotifyApi.js";

/**
 * What the user says to Spotify, and the sentence the VOID answers. The sentence is built here, never by a model, and
 * names no track, artist or album: only where it plays ("Tocando agora no PC"). The model, when it is the one asking
 * (the spotify_control tool), sends only the intent: the words to search, the kind, the action and the device.
 */
export type SpotifyCommand =
  | { kind: "play"; query: string; type?: SpotifyKind; device?: DeviceKind }
  | { kind: "liked" }
  | { kind: "pause" | "resume" | "next" | "previous"; explicit: boolean }
  | { kind: "volume"; level?: number; step?: 1 | -1 }
  | { kind: "transfer"; device: DeviceKind }
  | { kind: "connect" } | { kind: "disconnect" };

const devicePart = "(pc|computador|notebook|celular|telefone|smartphone)";
const deviceOf = (word: string): DeviceKind => /^(?:pc|computador|notebook)$/.test(word) ? "pc" : "celular";
const kindOf: Record<string, SpotifyKind> = { musica: "track", cancao: "track", faixa: "track", artista: "artist", banda: "artist",
  album: "album", disco: "album", playlist: "playlist" };
const spotify = "(?:\\s+no\\s+spotify)";

const patterns: readonly [RegExp, (match: RegExpExecArray) => SpotifyCommand | undefined][] = [
  [/^(?:desconecta|desconectar|desconecte|desvincula|desvincular)\s+(?:o\s+|do\s+)?spotify$/, () => ({ kind: "disconnect" })],
  [/^(?:conecta|conectar|conecte|vincula|vincular)\s+(?:o\s+)?spotify$/, () => ({ kind: "connect" })],
  [new RegExp(`^(?:toca|tocar|toque|continua|passa|passar|joga|manda|muda|transfere|transferir|leva)\\s+(?:(?:o\\s+spotify|a\\s+musica|o\\s+som)\\s+)?` +
    `(?:no|na|pro|pra|para o|para a|pro meu|no meu|pra o|para)\\s+(?:meu\\s+|o\\s+)?${devicePart}$`), (m) => ({ kind: "transfer", device: deviceOf(m[1]!) })],
  [/^(?:toca|tocar|toque|bota|poe|coloca|ouvir)\s+(?:as\s+)?(?:minhas\s+)?(?:musicas\s+)?(?:curtidas|que eu curti)(?:\s+no\s+spotify)?$/, () => ({ kind: "liked" })],
  [/^(?:(?:coloca|poe|deixa|bota|muda|ajusta)\s+)?(?:o\s+)?volume\s+do\s+spotify\s+(?:em|no|para|pra|a)?\s*(\d{1,3})\s*(?:%|por cento)?$/,
    (m) => Number(m[1]) <= 100 ? { kind: "volume", level: Number(m[1]) } : undefined],
  [/^(aumenta|sobe|aumentar|subir|abaixa|diminui|baixa|abaixar|diminuir)\s+(?:o\s+)?volume\s+do\s+spotify$/,
    (m) => ({ kind: "volume", step: /^(?:aumenta|sobe)/.test(m[1]!) ? 1 : -1 })],
  [new RegExp(`^(?:pausa|pause|pausar|para)\\s+(?:o\\s+spotify|a\\s+musica${spotify})$`), () => ({ kind: "pause", explicit: true })],
  [/^(?:pausa|pause|pausar)(?:\s+a\s+musica)?$/, () => ({ kind: "pause", explicit: false })],
  [/^(?:continua|retoma|despausa|solta|volta)\s+(?:o\s+)?spotify$/, () => ({ kind: "resume", explicit: true })],
  [/^(?:continua|retoma|despausa|play|toca)(?:\s+a\s+musica)?$/, () => ({ kind: "resume", explicit: false })],
  [new RegExp(`^(?:proxima|pula|pular|passa)(?:\\s+(?:a\\s+)?(?:musica|faixa))?${spotify}$`), () => ({ kind: "next", explicit: true })],
  [/^(?:proxima|pula|pular|passa)(?:\s+(?:a\s+)?(?:musica|faixa))?$/, () => ({ kind: "next", explicit: false })],
  [new RegExp(`^(?:(?:musica|faixa) anterior|volta (?:a|uma) (?:musica|faixa))${spotify}$`), () => ({ kind: "previous", explicit: true })],
  [/^(?:(?:musica|faixa) anterior|volta (?:a|uma) (?:musica|faixa)|anterior)$/, () => ({ kind: "previous", explicit: false })],
  [new RegExp(`^(toca|tocar|toque|ouvir|bota|poe|coloca)\\s+(?:(?:a|o|as|os|uma|um)\\s+)?(?:(musica|cancao|faixa|artista|banda|album|disco|playlist)\\s+)?` +
    `(?:(?:de|do|da|dos|das)\\s+)?(.+?)(${spotify})?(?:\\s+(?:no|na)\\s+(?:meu\\s+|o\\s+)?${devicePart})?$`), (m) => {
    const [, verb, noun, rawQuery, named, device] = m;
    const query = rawQuery!.trim();
    // "coloca a janela…" is not music: those verbs count only with a kind of item or "no spotify".
    if (!/^(?:toca|tocar|toque|ouvir)$/.test(verb!) && !noun && !named) return undefined;
    if (!query || query.length > 100 || /^(?:spotify|musica|som|algo|alguma coisa)$/.test(query)) return undefined;
    // "toca meu celular" rings the phone.
    if (/^(?:(?:o\s+)?meu\s+)?(?:celular|telefone|smartphone|cel)(?:\s+(?:bem\s+)?alto)?$/.test(query)) return undefined;
    return { kind: "play", query, ...(noun ? { type: kindOf[noun]! } : {}), ...(device ? { device: deviceOf(device) } : {}) };
  }],
];

export function spotifyCommand(message: string): SpotifyCommand | undefined {
  if (message.length > 160) return undefined;
  const text = clean(message);
  if (!text || text.includes("?")) return undefined;
  for (const [pattern, read] of patterns) {
    const match = pattern.exec(text);
    if (match) return read(match);
  }
  return undefined;
}

// --- The sentences

export const spotifyText = {
  connectHelp: "Para conectar o Spotify, abra Painel de controle → Avançado → Spotify e clique em Conectar.",
  notConnected: "O Spotify não está conectado. Conecte em Painel de controle → Avançado → Spotify.",
  liked: "Não consigo tocar as suas curtidas: para isso eu teria que ler a sua biblioteca do Spotify, e o VOID não tem essa permissão. Peça uma playlist, um álbum ou um artista.",
  notFound: "Não achei isso no Spotify.",
  noDevice: "Não há nenhum aparelho com o Spotify aberto. Abra o Spotify no PC ou no celular e peça de novo.",
  nothingPlaying: "Nada está tocando no Spotify agora.",
} as const;

export function failureText(error: unknown): string {
  if (!(error instanceof SpotifyError)) return "O Spotify não respondeu agora. Tente de novo.";
  switch (error.kind) {
    case "not_connected": return spotifyText.notConnected;
    case "revoked": return "O acesso ao Spotify foi cortado ou venceu. Reconecte em Painel de controle → Avançado → Spotify; o resto do VOID segue normal.";
    case "rate": return `O Spotify pediu para esperar ${error.retryAfter ?? 1} s. Tente de novo depois.`;
    case "quota": return "A cota do app no Spotify acabou por agora. Tente mais tarde; o resto do VOID segue normal.";
    case "forbidden": return "O Spotify recusou o pedido: o controle exige Premium, e a conta precisa estar na lista de usuários do app.";
    case "no_device": return spotifyText.noDevice;
    case "failed": return "O Spotify não respondeu agora. Tente de novo.";
  }
}

const placeOf = (type: string) => ({ computer: "no PC", smartphone: "no celular", tablet: "no tablet", speaker: "na caixa de som",
  tv: "na TV", castvideo: "na TV", castaudio: "na caixa de som", automobile: "no carro" } as Record<string, string>)[type.toLowerCase()] ?? "no aparelho";
const typeFor = (device: DeviceKind) => device === "pc" ? "computer" : "smartphone";

export interface SpotifyRun {
  api: SpotifyApi;
  /** Where to play when nothing is active and the user named no device: the one the user speaks from. */
  home?: () => Promise<DeviceKind | undefined>;
  /** Opens Spotify on the paired device through the Void Link; false when there is none to ask or it did not open. */
  openOnPc?: () => Promise<boolean>;
  openOnPhone?: () => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  /** Waits between device reads after opening Spotify. */
  settleMs?: number;
}

/** Reads of the device list after opening Spotify: a phone takes some seconds to show up in the Web API. */
const openReads = 8;

/**
 * The device to play on: the one asked for, else the active one, else the one the user speaks from. When Spotify is
 * closed there, the Void Link opens it and this waits for it to show up. `opened`: which kind was asked to open.
 */
async function pick(run: SpotifyRun, asked?: DeviceKind): Promise<{ device?: SpotifyDevice; opened?: DeviceKind }> {
  const devices = await run.api.devices();
  const of = (list: SpotifyDevice[], kind: DeviceKind) => list.find(({ type }) => type.toLowerCase() === typeFor(kind));
  const active = asked ? undefined : devices.find((device) => device.active);
  if (active) return { device: active };
  const kind = asked ?? await run.home?.() ?? (run.openOnPc ? "pc" : undefined);
  const found = kind ? of(devices, kind) : devices[0];
  if (found) return { device: found };
  const open = kind === "pc" ? run.openOnPc : kind === "celular" ? run.openOnPhone : undefined;
  if (!kind || !open) return {};
  if (await open()) {
    for (let attempt = 0; attempt < openReads; attempt++) {
      await run.sleep(run.settleMs ?? 1_500);
      const device = of(await run.api.devices(), kind);
      if (device) return { device, opened: kind };
    }
  }
  return { opened: kind };
}

/** A device that has just opened may refuse the first order: once more after a wait. */
async function order(run: SpotifyRun, opened: DeviceKind | undefined, give: () => Promise<void>): Promise<void> {
  try { await give(); } catch (error) {
    if (!opened || !(error instanceof SpotifyError) || (error.kind !== "failed" && error.kind !== "no_device")) throw error;
    await run.sleep(run.settleMs ?? 1_500);
    await give();
  }
}

/** Spotify's device by its kind only: its name never reaches a model. */
const narratedTarget = (type: string): NarratedTarget =>
  type.toLowerCase() === "computer" ? "PC" : type.toLowerCase() === "smartphone" ? "celular" : "outro aparelho";

/** Plain reasons of the failures a model may say. The ones that send the user to the panel keep their fixed sentence. */
function failureReason(error: unknown): string | undefined {
  if (!(error instanceof SpotifyError)) return "o Spotify não respondeu agora";
  switch (error.kind) {
    case "rate": return `o Spotify pediu para esperar ${error.retryAfter ?? 1} segundos`;
    case "quota": return "a cota do app no Spotify acabou por agora; o resto do VOID segue normal";
    case "no_device": return "nenhum aparelho está com o Spotify aberto; é preciso abrir o Spotify no PC ou no celular";
    case "failed": return "o Spotify não respondeu agora";
    default: return undefined;
  }
}

const spotifyAction: Record<string, string> = { play: "tocar no Spotify o que o usuário pediu", transfer: "passar o Spotify para outro aparelho",
  pause: "pausar o Spotify", resume: "continuar a música no Spotify", next: "pular para a próxima faixa no Spotify",
  previous: "voltar uma faixa no Spotify", volume: "mudar o volume do Spotify" };

/**
 * Runs one command and answers with a sentence of the server, and the fact a model may say instead: never a title,
 * an artist or a device name of Spotify. Never throws: Spotify failing touches nothing else.
 */
export async function runSpotify(run: SpotifyRun, command: SpotifyCommand): Promise<Spoken> {
  const action = spotifyAction[command.kind];
  const done = (text: string, extra: Partial<NarratedFact> = {}): Spoken => ({ text, ...(action ? { fact: { action, status: "feito", ...extra } } : {}) });
  const failed = (text: string, reason: string, extra: Partial<NarratedFact> = {}): Spoken =>
    ({ text, ...(action ? { fact: { action, status: "falhou", reason, ...extra } } : {}) });
  const fixed = (text: string): Spoken => ({ text });
  try {
    return await spotifyAnswer(run, command, { done, failed, fixed });
  } catch (error) {
    const reason = failureReason(error);
    return reason ? failed(failureText(error), reason) : fixed(failureText(error));
  }
}

async function spotifyAnswer(run: SpotifyRun, command: SpotifyCommand, say: {
  done: (text: string, extra?: Partial<NarratedFact>) => Spoken;
  failed: (text: string, reason: string, extra?: Partial<NarratedFact>) => Spoken;
  fixed: (text: string) => Spoken;
}): Promise<Spoken> {
  const { api } = run;
  const { done, failed, fixed } = say;
  {
    switch (command.kind) {
      case "liked": return fixed(spotifyText.liked);
      case "connect": return fixed(await api.connected() ? "O Spotify já está conectado." : spotifyText.connectHelp);
      case "disconnect": return fixed(await api.disconnect()
        ? "Desconectei o Spotify e apaguei o acesso guardado. Para voltar, conecte em Painel de controle → Avançado → Spotify."
        : "O Spotify já estava desconectado.");
      default: break;
    }
    if (!await api.connected()) return fixed(spotifyText.notConnected);
    const noPhone = "Não achei o celular com o Spotify aberto. Abra o app nele e peça de novo.";
    const phoneReason = "o celular não está com o Spotify aberto; é preciso abrir o app nele";
    const notReady = (kind: DeviceKind) => {
      const where = kind === "pc" ? "PC" : "celular";
      return failed(`Tentei abrir o Spotify no ${where}, mas ele não ficou disponível. Abra o app nele e peça de novo.`,
        `tentei abrir o Spotify no ${where}, mas ele não ficou disponível; é preciso abrir o app nele`, { target: where });
    };
    switch (command.kind) {
      case "play": {
        const uri = await api.search(command.query, command.type);
        if (!uri) return failed(spotifyText.notFound, "não achei isso no Spotify");
        const { device, opened } = await pick(run, command.device);
        if (!device) return opened ? notReady(opened) : command.device === "celular" ? failed(noPhone, phoneReason, { target: "celular" })
          : failed(spotifyText.noDevice, failureReason(new SpotifyError("no_device"))!);
        await order(run, opened, () => api.play(uri, device.id));
        return done(`Tocando agora ${placeOf(device.type)}.`, { target: narratedTarget(device.type) });
      }
      case "transfer": {
        const { device, opened } = await pick(run, command.device);
        if (!device) return opened ? notReady(opened)
          : command.device === "pc" ? failed(spotifyText.noDevice, failureReason(new SpotifyError("no_device"))!, { target: "PC" })
          : failed(noPhone, phoneReason, { target: "celular" });
        await order(run, opened, () => api.transfer(device.id));
        return done(`Passei o Spotify para ${command.device === "pc" ? "o PC" : "o celular"}.`, { target: command.device === "pc" ? "PC" : "celular" });
      }
      case "pause": await api.pause(); return done("Pausei o Spotify.");
      case "resume": await api.resume(); return done("Continuei a música no Spotify.");
      case "next": await api.next(); return done("Próxima faixa.");
      case "previous": await api.previous(); return done("Voltei uma faixa.");
      case "volume": {
        const devices = await api.devices();
        const device = devices.find(({ active }) => active);
        if (!device) return failed(spotifyText.nothingPlaying, "nada está tocando no Spotify agora");
        if (!device.supportsVolume) {
          return failed(`O volume do Spotify não pode ser mudado ${placeOf(device.type)}.`, "esse aparelho não deixa mudar o volume pelo Spotify",
            { target: narratedTarget(device.type) });
        }
        const level = command.level ?? Math.min(100, Math.max(0, (device.volume ?? 50) + (command.step ?? 1) * 10));
        await api.volume(level, device.id);
        return done(`Volume do Spotify em ${level}%.`, { target: narratedTarget(device.type), note: `volume em ${level} por cento` });
      }
    }
  }
}

/**
 * Whether a bare "pausa", "próxima" or "continua" is for Spotify: only when Spotify is connected and its player says so
 * (playing, or paused for "continua"). Otherwise the Void Link's media keys get it, as before.
 */
export async function forSpotify(api: SpotifyApi, command: SpotifyCommand): Promise<boolean> {
  if (!("explicit" in command) || command.explicit) return true;
  try {
    if (!await api.connected()) return false;
    const state = await api.playing();
    return !!state && (command.kind === "resume" ? !state.playing : state.playing);
  } catch { return false; }
}

const actions = ["tocar", "pausar", "continuar", "proxima", "anterior", "volume", "transferir"] as const;
const kinds: Record<string, SpotifyKind | undefined> = { musica: "track", artista: "artist", album: "album", playlist: "playlist", qualquer: undefined };

/**
 * The same commands as one tool of the conversation model, for phrasings the host does not read alone. The words to
 * search must be the user's own words of this turn; the answer is the server's sentence.
 */
export function spotifyTool(run: SpotifyRun, message: string, untrusted: () => boolean): LoopTool {
  return {
    label: "Spotify", status: "Falando com o Spotify…",
    spec: {
      name: "spotify_control",
      description: "Controla o Spotify do usuário (uso pessoal): tocar uma música, artista, álbum ou playlist que ele pediu, pausar, continuar, " +
        "próxima, anterior, volume do Spotify e passar para o PC ou o celular. Envie só a intenção, com as palavras do usuário. " +
        "A resposta é o resultado, às vezes em JSON (action, target, status, reason, note): diga-o ao usuário em uma ou duas frases. Não toca as curtidas. Use só quando o usuário pedir isso neste turno.",
      parameters: { type: "object", additionalProperties: false, required: ["action"], properties: {
        action: { type: "string", enum: [...actions] },
        query: { type: "string", description: "Para tocar: o que buscar, nas palavras do usuário." },
        kind: { type: "string", enum: Object.keys(kinds) },
        device: { type: "string", enum: ["pc", "celular"] },
        level: { type: "integer", minimum: 0, maximum: 100 },
      } },
    },
    run: async (args) => {
      const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
      const action = actions.find((item) => item === input.action);
      if (!action) throw new ToolInputError("Informe action.");
      if (untrusted()) return "Não controlo o Spotify a partir de conteúdo de pesquisa, de páginas ou da área de transferência. Peça diretamente.";
      const device = input.device === "pc" || input.device === "celular" ? input.device : undefined;
      let command: SpotifyCommand;
      if (action === "tocar") {
        const query = typeof input.query === "string" ? input.query.trim() : "";
        if (!query || query.length > 100) throw new ToolInputError("Informe query.");
        // Every word searched was said by the user in this turn.
        const said = new Set(words(message));
        if (words(query).some((word) => !said.has(word))) return "Só toco no Spotify o que você pediu com as suas palavras. Diga o que quer ouvir.";
        const type = typeof input.kind === "string" ? kinds[input.kind] : undefined;
        command = { kind: "play", query, ...(type ? { type } : {}), ...(device ? { device } : {}) };
      } else if (action === "transferir") {
        if (!device) throw new ToolInputError("Informe device.");
        command = { kind: "transfer", device };
      } else if (action === "volume") {
        const level = Number(input.level);
        if (!Number.isInteger(level) || level < 0 || level > 100) throw new ToolInputError("Informe level de 0 a 100.");
        command = { kind: "volume", level };
      } else {
        command = { kind: ({ pausar: "pause", continuar: "resume", proxima: "next", anterior: "previous" } as const)[action], explicit: true };
      }
      const spoken = await runSpotify(run, command);
      return spoken.fact ? factJson(spoken.fact) : spoken.text;
    },
  };
}

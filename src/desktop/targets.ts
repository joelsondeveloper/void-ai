/**
 * Which device runs an action (docs/research/android-link.md, section 2). The device the user is speaking from wins,
 * unless the message names one ("no PC", "no celular", "no notebook do quarto"). A kind with no paired device that
 * runs the action leaves the other kind as before; a device of the wanted kind that is paused or unreachable is
 * reported, with the other offered, and nothing runs on the other by itself.
 */
import { fold } from "./aliases.js";
import { type ActionSpec, androidActions, runsOn } from "./catalog.js";
import type { Device } from "./DesktopStore.js";

export type Place = "phone" | "computer";

export const placeOf = (device: Pick<Device, "platform">): Place => device.platform === "android" ? "phone" : "computer";
export const placeWord = (place: Place) => place === "phone" ? "celular" : "PC";

const words: Record<string, Place> = { pc: "computer", computador: "computer", notebook: "computer", desktop: "computer",
  celular: "phone", telefone: "phone", android: "phone", smartphone: "phone", cel: "phone", fone: "phone" };
const tail = /\s+(?:no|na|do|da|pelo|pela|pro|pra|para o|para a)\s+(?:meu\s+|minha\s+|o\s+|a\s+)?([^\s,.!?][^,.!?]{0,59}?)\s*[.!]*$/i;
const head = /^((?:ei\s+|ok\s+)?void[,!.]?\s+)?(?:no|pelo)\s+(?:meu\s+|o\s+)?(pc|computador|notebook|celular|telefone)[,:]?\s+/i;

/** "volume do celular em 30", "copia no celular olá": the device in the middle, only after the words that take one. */
const middle = /^(.*?\b(?:volume|som|bateria|estado|status|copia|copie|copiar))\s+(?:do|da|no|na|pro|para o)\s+(?:meu\s+|o\s+)?(pc|computador|notebook|celular|telefone)\b(?:[,:]?\s+(.+?))?\s*([?]?)[.!]*$/is;

export interface Said {
  /** The message without the words that named the device. */
  message: string;
  place?: Place;
  /** A device the user named by its own name. */
  deviceId?: string;
}

/** "abre o youtube no celular" → place phone, message "abre o youtube". The start, the end, or right after "volume", "estado" or "copia". */
export function saidPlace(message: string, devices: readonly Device[] = []): Said {
  const start = head.exec(message);
  if (start) return { message: (start[1] ?? "") + message.slice(start[0].length), place: words[fold(start[2]!)]! };
  const inside = middle.exec(message);
  if (inside) return { message: `${inside[1]}${inside[3] ? " " + inside[3] : ""}${inside[4]}`, place: words[fold(inside[2]!)]! };
  const end = tail.exec(message);
  if (!end) return { message };
  const named = fold(end[1]!);
  const rest = message.slice(0, end.index);
  if (named in words) return { message: rest, place: words[named]! };
  const device = devices.find((item) => fold(item.name) === named);
  return device ? { message: rest, place: placeOf(device), deviceId: device.id } : { message };
}

export type Choice =
  | { device: Device; /** The other kind's device that could run it, offered when this one cannot. */ other?: Device }
  | { reply: string };

const pairPhone = "Para parear o celular, abra o Painel de controle → Avançado → Parear celular e leia o QR com o app Void Link.";
export const noPc = "Nenhum PC pareado. Diga \"pareia o PC\" para gerar um código.";

const byRecent = (a: Device, b: Device) => (b.lastSeenAt ?? b.createdAt) - (a.lastSeenAt ?? a.createdAt);
const names = (devices: readonly Device[]) => devices.map(({ name }) => `"${name}"`).join(" e ");

/**
 * `can`: one action, or (for a routine) whether a device runs any of its steps.
 */
export function chooseDevice(can: ActionSpec | ((device: Device) => boolean), devices: readonly Device[], asked: { place?: Place | undefined;
  deviceId?: string | undefined; from?: Place | undefined }): Choice {
  const runs = typeof can === "function" ? can : (device: Device) => runsOn(can, device);
  const able = devices.filter(runs);
  if (asked.deviceId) {
    const named = devices.find((device) => device.id === asked.deviceId);
    if (!named) return { reply: noPc };
    if (!runs(named)) return { reply: `O ${named.name} não faz isso pelo Void Link.` };
    return { device: named, ...other(able, placeOf(named)) };
  }
  const explicit = asked.place;
  const want = explicit ?? asked.from ?? "computer";
  const wanted = able.filter((device) => placeOf(device) === want);
  if (!wanted.length) {
    if (explicit === "phone") {
      const phone = devices.find((device) => device.platform === "android");
      return { reply: phone ? `O ${phone.name} ainda não faz isso pelo Void Link.` : `Nenhum celular pareado. ${pairPhone}` };
    }
    if (explicit === "computer") return { reply: noPc };
    // Nothing of the kind the user speaks from: the other kind, as before Android existed.
    const rest = able.filter((device) => placeOf(device) !== want).sort(byRecent);
    if (!rest.length) {
      // A phone whose app is older than the action (it did not declare the capability yet).
      const phone = devices.find((device) => device.platform === "android");
      if (phone && typeof can !== "function" && androidActions.has(can.name)) return { reply: `O ${phone.name} ainda não faz isso pelo Void Link. Atualize o app Void Link no celular.` };
      return { reply: want === "phone" && !devices.length ? `Nenhum aparelho pareado. ${pairPhone}` : noPc };
    }
    const phones = rest.filter((device) => device.platform === "android");
    return phones.length > 1 && phones.length === rest.length ? many(phones) : { device: rest[0]! };
  }
  if (wanted.length > 1 && want === "phone") return many(wanted);
  // Several PCs: the one seen most recently, as before.
  return { device: wanted.sort(byRecent)[0]!, ...other(able, want) };
}

function many(devices: readonly Device[]): Choice {
  return { reply: `Há mais de um celular pareado: ${names(devices)}. Diga no fim do pedido em qual, por exemplo "no ${devices[0]!.name}".` };
}

function other(able: readonly Device[], place: Place): { other?: Device } {
  const found = able.filter((device) => placeOf(device) !== place).sort(byRecent)[0];
  return found ? { other: found } : {};
}

/** " Para fazer no PC, peça de novo dizendo \"no PC\"." */
export function offer(device: Device | undefined): string {
  if (!device) return "";
  const word = placeWord(placeOf(device));
  return ` Se quiser no ${word}, peça de novo terminando com "no ${word}".`;
}

/**
 * Spotify without its API: the user's own links, saved under a name, opened on the PC by the Void Link
 * (docs/research/desktop-agent.md, section 3). Spotify's Developer Policy forbids an assistant that controls it by
 * voice and feeding its content to a model, so nothing here reads from Spotify and no link reaches a model.
 */
const kinds = "playlist|album|track|artist|show|episode";
const linkPattern = new RegExp(
  `https?://open\\.spotify\\.com/(?:intl-[a-z]{2}(?:-[a-z]{2})?/)?(?:embed/)?(${kinds})/([A-Za-z0-9]{22})(?![A-Za-z0-9])[^\\s"'<>]*|\\bspotify:(${kinds}):([A-Za-z0-9]{22})(?![A-Za-z0-9])`, "i");
/** Any link to Spotify's catalog, also one this file cannot save (short links). News and help pages are not one. */
const anyLink = /(?:https?:\/\/)?(?:(?:open|play)\.spotify\.com|spotify\.link)(?:\/[^\s"'<>]*)?|\bspotify:[a-z]+:[^\s"'<>]+/gi;

/** "https://open.spotify.com/playlist/ID?si=…" or "spotify:playlist:ID" → "spotify:playlist:ID". */
export function spotifyUri(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 400) return;
  const found = linkPattern.exec(value.trim());
  if (!found || found.index !== 0 || found[0].length !== value.trim().length) return;
  return `spotify:${(found[1] ?? found[3])!.toLowerCase()}:${found[2] ?? found[4]}`;
}

/** The first Spotify link of a message and the message with "§" in its place. */
export function takeSpotifyLink(message: string): { uri: string; rest: string } | undefined {
  const found = linkPattern.exec(message);
  const uri = found ? spotifyUri(found[0].replace(/[.,;!)]+$/, "")) : undefined;
  return found && uri ? { uri, rest: message.replace(found[0], " § ") } : undefined;
}

export const mentionsSpotifyLink = (message: string) => message.search(anyLink) >= 0;

/** What a model sees instead of a Spotify link: that there was one. */
export const withoutSpotifyLinks = (text: string) => text.replace(anyLink, "(link do Spotify)");

const nouns: Record<string, string> = { playlist: "a playlist", album: "o álbum", track: "a música", artist: "o artista", show: "o podcast", episode: "o episódio" };
/** "spotify:album:…" → "o álbum". */
export const spotifyNoun = (uri: string) => nouns[uri.split(":")[1] ?? ""] ?? "o link";

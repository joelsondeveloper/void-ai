/**
 * The tone of a reply, chosen by the model in the same call as the reply (no extra model call). The model opens the
 * reply with a marker, "[tom:calmo]"; the host removes it before anything is shown, stored or spoken, and sends the
 * tone to the client with the turn, where the interface uses it (rhythm and intensity of the particles).
 */
export const tones = ["neutro", "calmo", "animado", "serio"] as const;
export type Tone = (typeof tones)[number];

export const isTone = (value: unknown): value is Tone => typeof value === "string" && (tones as readonly string[]).includes(value);

// "[tom: sério]", "[Tom:Animado]", "[tom=calmo]". Accented "sério" maps to "serio".
const marker = /\[\s*tom\s*[:=]\s*(neutro|calmo|animado|s[ée]rio)\s*\]/giu;

/** The reply without any tone marker, and the first tone it named. An unknown or missing tone is undefined. */
export function extractTone(text: string): { text: string; tone?: Tone } {
  let tone: Tone | undefined;
  const cleaned = text.replace(marker, (_whole, name: string) => {
    const value = name.toLowerCase().replace("é", "e");
    if (!tone && isTone(value)) tone = value;
    return "";
  });
  const result = cleaned.replace(/^[ \t]*\n+/, "").replace(/[ \t]{2,}/g, " ").trim();
  return tone ? { text: result, tone } : { text: result };
}

// While the reply streams, the marker arrives piece by piece: "[", "[to", "[tom:ca". Nothing of it may flash on
// screen or reach the voice, so a reply that is still only the start of a marker shows as empty.
const partial = /^\s*\[(?:\s*t(?:o(?:m(?:\s*[:=]\s*[\p{L}]{0,8}\s*)?)?)?)?$/iu;

/** The streaming draft without the marker, complete or still arriving. */
export function draftWithoutTone(text: string): string {
  if (partial.test(text)) return "";
  return extractTone(text).text;
}

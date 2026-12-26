// The owner's voice as a filter (voice plan, Phase 4, second switch): which words of a sentence were said by the owner.
// The audio is judged in pieces of up to 2 s by CAM++; the recognizer gives words without times, so each word gets the
// time it first showed up. A word said in a piece of someone else's voice is dropped; in doubt, it stays. Pure.

export const ownerFilter = {
  /** At or above: the owner. The owner's sentences scored 0.48 to 0.83; a shorter piece scores lower. */
  mine: 0.5,
  /** Below: someone else (the TV and another person scored 0.15 to 0.29). Between the two nothing is dropped. */
  other: 0.4,
  pieceMs: 2_000,
  /** Less speech than this says nothing about who spoke: the owner's own 0.7 s fragments scored 0.2. */
  minVoicedMs: 1_000,
  /** Silence that ends a piece, and a stretch of someone else's voice. */
  gapMs: 700,
  /** The longest a message waits for its last piece. */
  waitMs: 1_500,
  /** How long after it was said a word shows up: from the quickest to the slowest expected. */
  lagMs: [300, 1_200] as const,
  /** A word outside every judged piece follows the closest one up to this far. */
  nearMs: 1_000,
  /** Speech too weak to judge between two pieces of someone else's voice, this close together, is theirs too. */
  bridgeMs: 4_000,
  /** This many pieces of someone else's voice, and none that may be the owner's: the whole sentence is theirs. */
  allOthers: 2,
};

/** One judged piece of audio (performance.now() times). `mine` is undefined in doubt, or with too little speech. */
export type Piece = { from: number; to: number; mine: boolean | undefined };

export const pieceVerdict = (score: number) => score >= ownerFilter.mine ? true : score < ownerFilter.other ? false : undefined;

function verdictAt(at: number, pieces: readonly Piece[]): boolean | undefined {
  let best: Piece | undefined;
  let distance = ownerFilter.nearMs;
  for (const piece of pieces) {
    const away = Math.max(piece.from - at, at - piece.to, 0);
    // A piece in doubt that covers the word keeps it: the neighbours do not decide for it.
    if (!away && piece.mine === undefined) return undefined;
    if (piece.mine !== undefined && (away < distance || !best && away <= distance)) { best = piece; distance = away; }
  }
  if (best) return best.mine;
  let before: Piece | undefined, after: Piece | undefined;
  for (const piece of pieces) {
    if (piece.to < at && (!before || piece.to > before.to)) before = piece;
    if (piece.from > at && (!after || piece.from < after.from)) after = piece;
  }
  return before?.mine === false && after?.mine === false && after.from - before.to <= ownerFilter.bridgeMs ? false : undefined;
}

/** Whether a word that showed up at `heard` is dropped: someone else's voice, and never the owner's within the lag. */
export function dropsWord(heard: number, pieces: readonly Piece[]): boolean {
  const verdicts = ownerFilter.lagMs.map((lag) => verdictAt(heard - lag, pieces));
  return verdicts.includes(false) && !verdicts.includes(true) && !verdicts.includes(undefined);
}

export const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);

/** The words of the owner in `texts`, with when each word showed up, and how many were dropped. */
export function keepOwner(texts: readonly string[], times: readonly (readonly number[])[], pieces: readonly Piece[]) {
  let dropped = 0;
  const heard = times.flat();
  const first = Math.min(...heard) - ownerFilter.lagMs[1];
  const last = Math.max(...heard);
  // Only the pieces of these words: the ones judged in an earlier sentence say nothing about this one.
  const during = pieces.filter(({ from, to }) => to >= first && from <= last);
  if (during.length >= ownerFilter.allOthers && during.every(({ mine }) => mine === false)) {
    return { texts: [], dropped: texts.reduce((sum, text) => sum + wordsOf(text).length, 0) };
  }
  const kept = texts.map((text, at) => {
    const words = wordsOf(text);
    const mine = words.filter((_, k) => { const heard = times[at]?.[k]; return heard === undefined || !dropsWord(heard, pieces); });
    dropped += words.length - mine.length;
    return mine.length === words.length ? text : mine.join(" ");
  }).filter(Boolean);
  return { texts: kept, dropped };
}

/**
 * When each word of a recognizer session first showed up. The results still open are one sequence (the browser's service
 * moves words from one open result to the one before), so a word keeps its time when it moves or is corrected.
 */
export class WordClock {
  private times: number[] = [];
  private base = 0;
  private counts: readonly number[] = [];

  /** The words of every result of the session, from the first. */
  hear(counts: readonly number[], now: number) {
    this.counts = counts;
    const total = this.before(counts.length);
    while (this.times.length < total) this.times.push(now);
  }

  private before(index: number) {
    let sum = 0;
    for (let i = this.base; i < index; i++) sum += this.counts[i] ?? 0;
    return sum;
  }

  of(index: number, now: number): number[] {
    const count = this.counts[index] ?? 0;
    if (index < this.base) return Array.from({ length: count }, () => now);
    const start = this.before(index);
    return this.times.slice(start, start + count);
  }

  /** Every result before `index` is final: only the open ones are followed from here on. */
  settle(index: number) {
    if (index <= this.base) return;
    const open = this.before(this.counts.length);
    this.times = this.times.slice(this.before(index), open);
    this.base = index;
  }
}

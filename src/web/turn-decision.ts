// Voice plan, Phase 3: when an utterance ends with Smart Turn on (flag fimDeTurno). The addendum's rule: close only when
// the model hears that the person finished ("terminou"), or after a silence ceiling of ~3 s; never on a short pause
// alone. Pure, so the timing is tested on numbers.

export interface TurnOptions {
  /** Silence after the last speech before the model is asked (it hears the pause itself, so a little is needed). */
  askAfterMs: number;
  /** The model's probability at or above which the turn is complete. */
  threshold: number;
  /** Silence after which the turn closes whatever the model said. */
  ceilingMs: number;
}

export const turnDefaults: TurnOptions = { askAfterMs: 250, threshold: 0.5, ceilingMs: 3_000 };

export type TurnStep =
  | { action: "esperar" }
  /** Run the model on the turn's audio now. */
  | { action: "perguntar" }
  | { action: "fechar"; por: "modelo" | "silencio" };

/**
 * The next step, given the silence since the last speech, whether the model is running, and its last answer for this
 * stretch of silence (undefined when not asked since the speech last stopped).
 */
export function turnStep(silenceMs: number, state: { running: boolean; answer: number | undefined }, options: TurnOptions = turnDefaults): TurnStep {
  if (silenceMs >= options.ceilingMs) return { action: "fechar", por: "silencio" };
  if (state.answer !== undefined) return state.answer >= options.threshold ? { action: "fechar", por: "modelo" } : { action: "esperar" };
  if (!state.running && silenceMs >= options.askAfterMs) return { action: "perguntar" };
  return { action: "esperar" };
}

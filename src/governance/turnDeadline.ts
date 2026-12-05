import { AsyncLocalStorage } from "node:async_hooks";

/**
 * When the turn being answered has to be over, on a host that cuts long requests (a serverless function). Long work
 * inside the turn, such as a web research, reads what is left and finishes early instead of being cut.
 */
const deadline = new AsyncLocalStorage<number>();

export function withTurnDeadline<T>(at: number, run: () => T): T {
  return deadline.run(at, run);
}

/** Milliseconds left for the current turn, or undefined when nothing limits it. */
export function turnTimeLeft(now = Date.now()): number | undefined {
  const at = deadline.getStore();
  return at === undefined ? undefined : Math.max(0, at - now);
}

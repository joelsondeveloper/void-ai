// A voice model in a worker that gives its memory back. Smart Turn takes about 105 MB and the owner's voice 150 MB, and
// the PC app stays open all day, asleep most of it. Without a question for `idleMs` the worker ends; the next question,
// or warm() when someone starts to speak, brings it back in about half a second from the browser's cache.

export const modelIdleMs = 120_000;

/** The model answered before and could not be brought back now (no network and no cache): worth trying again later. */
export class ModelAwayError extends Error { override name = "ModelAwayError"; }

type Answer = { type: string; id?: number; ms?: number; motivo?: string };

export class ModelWorker<Result extends Answer> {
  private thread: Worker | undefined;
  private opening: Promise<number> | undefined;
  private readonly waiting = new Map<number, { resolve(value: Result): void; reject(error: Error): void }>();
  private next = 0;
  private known = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly create: () => Worker, private readonly idleMs = modelIdleMs) {}

  get loaded(): boolean { return this.thread !== undefined; }

  /** Loads the model if it is not in memory: the ms it took. Every worker answers { type: "carregar" } with "pronto". */
  load(): Promise<number> {
    this.rest();
    return this.opening ??= new Promise<number>((resolve, reject) => {
      const thread = this.thread = this.create();
      const fail = (error: Error) => {
        if (this.thread !== thread) return;
        this.end();
        reject(this.known ? new ModelAwayError(error.message) : error);
        for (const question of this.waiting.values()) question.reject(error);
        this.waiting.clear();
      };
      thread.onmessage = ({ data }: MessageEvent<Result>) => {
        if (data.type === "pronto") { this.known = true; resolve(data.ms ?? 0); return; }
        const question = data.id ? this.waiting.get(data.id) : undefined;
        if (data.id) this.waiting.delete(data.id);
        if (data.type === "resultado") question?.resolve(data);
        else if (data.type === "erro") {
          const error = new Error(data.motivo ?? "erro no modelo");
          if (data.id) question?.reject(error); else fail(error);
        }
        this.rest();
      };
      thread.onerror = (event) => { event.preventDefault(); fail(new Error("worker: " + (event.message || "falhou"))); };
      thread.postMessage({ type: "carregar" });
    });
  }

  async ask(message: Record<string, unknown>, audio: Float32Array): Promise<Result> {
    await this.load();
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.thread!.postMessage({ ...message, id, audio }, [audio.buffer]);
    });
  }

  /** Starts the countdown again; a question on its way keeps the model. */
  private rest() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (this.waiting.size) this.rest(); else this.end(); }, this.idleMs);
  }

  private end() {
    clearTimeout(this.timer);
    this.thread?.terminate();
    this.thread = this.opening = undefined;
  }
}

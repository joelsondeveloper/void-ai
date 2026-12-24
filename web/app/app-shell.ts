/**
 * The page inside the VOID's Android app (android-link/, VoidActivity.kt). A WebView lacks parts of a browser: speech
 * recognition, the system voice, the clipboard and the microphone's permission state. The app gives them through
 * `window.voidNative`, a message port that exists only for the VOID's own origin and main frame, and this module puts
 * them back under their usual names, so the rest of the page is the same as in a browser (docs/parity.md).
 * The recognizer is the phone's own: only text crosses this port, never audio.
 */
type Port = { postMessage(message: string): void; onmessage: ((event: { data: string }) => void) | null };
type NativeMessage = { t: string; id?: number; value?: unknown; e?: string; text?: string; error?: string };

export const appShell = () => (globalThis as { voidNative?: Port }).voidNative;

type Heard = { isFinal: boolean; length: number; 0: { transcript: string; confidence: number } };
type Handler<Event = void> = ((event: Event) => void) | null;

let lastId = 0;
const waiting = new Map<number, (value: unknown) => void>();
const sessions = new Map<number, AppSpeech>();
const speaking = new Map<number, AppUtterance>();
const send = (t: string, data: Record<string, unknown> = {}) => appShell()?.postMessage(JSON.stringify({ t, ...data }));
const ask = (t: string, data: Record<string, unknown> = {}) => new Promise<unknown>((resolve) => {
  const id = ++lastId;
  waiting.set(id, resolve);
  send(t, { ...data, id });
});

/** SpeechRecognition over Android's on-device recognizer. One session hears one sentence. */
export class AppSpeech {
  lang = "pt-BR"; continuous = false; interimResults = true; maxAlternatives = 1; processLocally = true;
  onresult: Handler<{ resultIndex: number; results: ArrayLike<Heard> }> = null;
  onerror: Handler<{ error: string }> = null;
  onstart: Handler = null; onend: Handler = null; onaudiostart: Handler = null; onaudioend: Handler = null;
  onsoundstart: Handler = null; onspeechstart: Handler = null; onspeechend: Handler = null;
  private id = 0;

  static available() { return ask("speech.pack") as Promise<"available" | "downloadable" | "downloading" | "unavailable">; }
  static install() { return ask("speech.install").then((state) => state === "available"); }

  start() {
    if (this.id) throw new DOMException("recognition has already started", "InvalidStateError");
    this.id = ++lastId;
    sessions.set(this.id, this);
    send("speech.start", { id: this.id });
  }
  stop() { if (this.id) send("speech.stop", { id: this.id }); }
  abort() {
    if (!this.id) return;
    send("speech.abort", { id: this.id });
    this.close();
  }
  private close() { sessions.delete(this.id); this.id = 0; }

  receive({ e, text = "", error = "" }: NativeMessage) {
    const result = (isFinal: boolean) => this.onresult?.({ resultIndex: 0, results: [{ isFinal, length: 1, 0: { transcript: text, confidence: 1 } }] });
    if (e === "ready") { this.onstart?.(); this.onaudiostart?.(); }
    else if (e === "speech") { this.onsoundstart?.(); this.onspeechstart?.(); }
    else if (e === "silence") this.onspeechend?.();
    else if (e === "partial") { if (this.interimResults) result(false); }
    else {
      this.close();
      this.onaudioend?.();
      if (e === "final") result(true); else this.onerror?.({ error: error || "aborted" });
      this.onend?.();
    }
  }
}

/** SpeechSynthesisUtterance and speechSynthesis over Android's text to speech, with the voices that work offline. */
export class AppUtterance extends EventTarget {
  lang = "pt-BR"; voice: { voiceURI: string } | null = null; volume = 1; rate = 1; pitch = 1;
  onstart: Handler<Event> = null; onend: Handler<Event> = null; onboundary: Handler<Event> = null;
  onerror: Handler<Event & { error: string }> = null;
  constructor(public text = "") { super(); }

  receive({ e, error = "" }: NativeMessage) {
    const event = Object.assign(new Event(String(e)), { error });
    if (e === "start") this.onstart?.(event);
    else if (e === "boundary") this.onboundary?.(event);
    else if (e === "end") this.onend?.(event);
    else if (e === "error") this.onerror?.(event);
    this.dispatchEvent(event);
  }
}

type Voice = { voiceURI: string; name: string; lang: string; localService: true; default: boolean };
export class AppVoice extends EventTarget {
  private voices: Voice[] = [];
  speaking = false; pending = false; paused = false;
  constructor() {
    super();
    void ask("tts.voices").then((voices) => {
      if (Array.isArray(voices)) this.voices = voices as Voice[];
      this.dispatchEvent(new Event("voiceschanged"));
    });
  }
  getVoices() { return this.voices; }
  speak(utterance: AppUtterance) {
    const id = ++lastId;
    speaking.set(id, utterance);
    this.speaking = true;
    send("tts.speak", { id, text: utterance.text, voice: utterance.voice?.voiceURI ?? "", volume: utterance.volume, rate: utterance.rate });
  }
  cancel() {
    const cut = [...speaking.values()];
    speaking.clear();
    this.speaking = false;
    send("tts.cancel");
    for (const utterance of cut) utterance.receive({ t: "tts", e: "error", error: "canceled" });
  }
  pause() {}
  resume() {}
  receive(message: NativeMessage) {
    const utterance = speaking.get(message.id ?? 0);
    if (message.e === "end" || message.e === "error") { speaking.delete(message.id ?? 0); this.speaking = speaking.size > 0; }
    utterance?.receive(message);
  }
}

/** Android's back gesture closes what is open over the core (a panel, the command) before leaving. True when it did. */
function back() {
  if (!document.querySelector('[role="dialog"], .command-overlay')) return false;
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  return true;
}

function install(port: Port) {
  const voice = new AppVoice();
  port.onmessage = ({ data }) => {
    const message = JSON.parse(data) as NativeMessage;
    const id = message.id ?? 0;
    if (message.t === "reply") { waiting.get(id)?.(message.value); waiting.delete(id); }
    else if (message.t === "speech") sessions.get(id)?.receive(message);
    else if (message.t === "tts") voice.receive(message);
  };
  const define = (target: object, name: string, value: unknown) => Object.defineProperty(target, name, { value, configurable: true });
  define(window, "voidSpeech", AppSpeech);
  define(window, "speechSynthesis", voice);
  define(window, "SpeechSynthesisUtterance", AppUtterance);
  define(window, "voidBack", back);
  if (navigator.clipboard) {
    define(navigator.clipboard, "writeText", async (text: string) => {
      if (!await ask("copy", { text })) throw new DOMException("copy refused", "NotAllowedError");
    });
  }
  const query = navigator.permissions?.query.bind(navigator.permissions);
  if (query) {
    define(navigator.permissions, "query", async (what: PermissionDescriptor) =>
      (what.name as string) === "microphone" ? { state: await ask("microphone") } as PermissionStatus : query(what));
  }
}

const port = typeof window === "undefined" ? undefined : appShell();
if (port) install(port);

import type { ApiError, Snapshot, VoiceAvailability } from "../../src/web/contracts.js";
import { finalReply, sentenceChunks, spokenReply, speakableText, voiceParts } from "../../src/web/voice-text.ts";
import { detach as detachLevel, meterElement, speechBoundary } from "./audio-level.ts";
import { api } from "./session.ts";
export { finalReply, speakableText, spokenReply } from "../../src/web/voice-text.ts";

type SpeechEngine = Pick<SpeechSynthesis, "getVoices" | "addEventListener" | "removeEventListener" | "speak" | "cancel">;
type VoiceProvider = "elevenlabs" | "local";
type RemotePlayback = {
  audio: Pick<HTMLAudioElement, "volume" | "playbackRate" | "onplaying" | "onended" | "onerror" | "play">;
  /** How many parts the server will speak for this reply (X-Voice-Parts). */
  parts?: number;
  dispose(): void;
};
/** part: which part of the reply; ahead: the first sentence of a reply still being written; sample: the panel's test. */
/** notice: a secretary's notice; this page's device id, and the job's key is the token of its claim. */
export type RemoteRequest = { part: number; ahead?: boolean; sample?: boolean; notice?: string };
type LoadRemoteVoice = (sessionId: string, turnId: string, signal: AbortSignal, request: RemoteRequest) => Promise<RemotePlayback>;
type VoiceJob = {
  key: string;
  /** The reply as written, for "Reproduzir" when this job cannot be heard. */
  source: string;
  /** The parts to speak, in order. Ahead, only the first sentence until the final reply arrives. */
  parts: string[];
  /** The part playing (or loading). */
  index: number;
  /** Started from the reply still being written; the final reply has not been compared yet. */
  ahead: boolean;
  /** Waiting at the end of the ahead sentence for the final reply. */
  waiting?: boolean;
  /** The ahead sentence failed before playing: the final reply starts over from its first part. */
  restart?: boolean;
  /** Remote parts the server announced. */
  remoteParts?: number;
  sample?: boolean;
  /** A secretary's notice, not a reply: see RemoteRequest. */
  notice?: string | undefined;
  utterance?: SpeechSynthesisUtterance;
  /** Where in the part the system voice is (its word events); undefined when it reports none. */
  spokenAt?: number | undefined;
  abort?: AbortController;
  remote?: RemotePlayback;
  retry?: () => void;
  started?: boolean;
  /** Set once the job falls back to the local voice; it stays there. */
  local?: boolean;
  fallback?: string;
  /** Why the system voice speaks this job when ElevenLabs was the choice (fallback or server off). Shown, even when silent. */
  why?: string;
};
export type VoiceState = {
  enabled: boolean;
  provider: VoiceProvider;
  playingProvider: VoiceProvider | null;
  localSupported: boolean;
  remoteSupported: boolean;
  voices: readonly SpeechSynthesisVoice[];
  voiceURI: string;
  volume: number;
  rate: number;
  playback: "idle" | "pending" | "speaking" | "blocked";
  error: string;
  remoteIssue: string | null;
  /** The last reply that was not heard and why. The interface shows the reason with a Reproduzir button. */
  skipped: { key: string; reason: string } | null;
  /** Which voice spoke the last reply that was heard, and why the system voice did when ElevenLabs was expected. */
  spokenBy: { provider: VoiceProvider; reason: string } | null;
};

const unavailable = "Nenhuma voz local pt-BR disponível neste dispositivo.";
const remoteUnavailable = "Não foi possível reproduzir o áudio da ElevenLabs.";
const blocked = "O navegador bloqueou a leitura automática. Use Reproduzir resposta.";
const reasons = {
  disabled: "Voz desligada nas Configurações.",
  muted: "Volume da voz em zero.",
  empty: "Esta resposta não tem texto para ler em voz alta.",
  interrupted: "A resposta foi interrompida porque o microfone ouviu fala durante a leitura.",
  touched: "A resposta foi interrompida pelo toque na tela.",
};
/** The voice panel's local test. The ElevenLabs test speaks the server's fixed sample. */
export const localSample = "Olá, eu sou o VOID. É assim que eu vou ler as respostas para você.";
/** Barge-in lowers the voice to this share of its volume while it checks for real words (duck). */
const duckGain = 0.3;
/** Characters of the system voice's sentence that may still come back as echo: about 4 s said and 1 s ahead, at 1.5×. */
const spokenBehind = 90;
const spokenAhead = 30;
/** `text` from `from` to `to`, widened so that no word is cut. */
function wholeWords(text: string, from: number, to: number) {
  while (from > 0 && /\S/.test(text[from - 1]!)) from--;
  while (to < text.length && /\S/.test(text[to]!)) to++;
  return text.slice(from, to);
}
const quotaCodes = new Set(["voice_quota", "voice_usage_limit", "voice_cooldown", "voice_rate_limit"]);
export class RemoteVoiceError extends Error {
  constructor(message: string, readonly code = "") { super(message); }
}
// Voice names are only an ordering hint. The API exposes no gender metadata.
const preferredVoice = /\b(?:male|masculin[oa]|daniel|ricardo|felipe|antonio|antônio|thiago)\b/i;
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * Turns the VOID's Android app asks and reads aloud itself (the bubble's panel), told by id before they are sent: this
 * page, open behind the panel in the same app, shows them and stays silent.
 */
const spokenByApp = new Set<string>();
export const appSpeaks = (turnId: unknown) => { if (typeof turnId === "string") spokenByApp.add(turnId); };
if (typeof window !== "undefined") window.addEventListener("void:app-speaks", (event) => appSpeaks((event as CustomEvent<unknown>).detail));

export class VoiceController {
  private state: VoiceState;
  private active: VoiceJob | undefined;
  private sessionId = "";
  private hasSnapshot = false;
  private handled = new Set<string>();
  private expected = new Set<string>();
  private aheadStarted = new Set<string>();
  private preferLocal: boolean;
  /** The quota notice is shown once; later quota fallbacks are silent. */
  private quotaNoticed = false;
  /**
   * The browser refused to play without a gesture (NotAllowedError, "not-allowed"). Set only by a real refusal, never
   * guessed beforehand: until the next click or key (unlock()), replies are not tried again, only offered.
   */
  private autoplayBlocked = false;
  /** Barge-in: the voice is lowered while the microphone checks whether the user is really talking. */
  private ducked = false;
  /** The reply behind state.skipped, for replay(). */
  private skippedSource: { key: string; source: string; notice?: string | undefined } | undefined;
  /** VOID_DEBUG_VOICE=1: one line per decision, in this browser's console. */
  private debug: ((line: string) => void) | undefined;

  constructor(private readonly engine: SpeechEngine | undefined,
    private readonly utterance: (text: string) => SpeechSynthesisUtterance,
    private readonly update: (state: VoiceState) => void,
    private readonly loadRemote?: LoadRemoteVoice,
    private readonly options: { enabled?: boolean; preferLocal?: boolean; waitForServer?: boolean;
      debug?: (line: string) => void } = {}) {
    const remoteSupported = !!loadRemote && !options.waitForServer;
    this.preferLocal = !!options.preferLocal;
    this.debug = options.debug;
    this.state = {
      enabled: options.enabled ?? false, provider: remoteSupported && !this.preferLocal ? "elevenlabs" : "local", playingProvider: null,
      localSupported: !!engine, remoteSupported,
      voices: [], voiceURI: "", volume: 1, rate: 1, playback: "idle", error: "", remoteIssue: null, skipped: null,
      spokenBy: null,
    };
    engine?.addEventListener("voiceschanged", this.refreshVoices);
    this.refreshVoices();
  }

  private set(change: Partial<VoiceState>) {
    this.state = { ...this.state, ...change };
    this.update(this.state);
  }

  private refreshVoices = () => {
    const voices = (this.engine?.getVoices() ?? [])
      .filter((voice) => voice.localService && /^pt[-_]br$/i.test(voice.lang))
      .sort((a, b) => Number(preferredVoice.test(b.name)) - Number(preferredVoice.test(a.name)) ||
        Number(b.default) - Number(a.default));
    const error = !voices.length && this.state.enabled && this.state.provider === "local" ? unavailable :
      this.state.error === unavailable ? "" : this.state.error;
    this.set({ voices, error });
  };

  setRemoteStatus(status: VoiceAvailability) {
    const remoteSupported = status.enabled && !!this.loadRemote;
    const provider = remoteSupported && !this.preferLocal ? "elevenlabs" : "local";
    if (provider !== this.state.provider) this.stop();
    this.set({ remoteSupported, provider, remoteIssue: this.loadRemote ? status.issue : "Áudio da ElevenLabs indisponível neste navegador." });
    this.refreshVoices();
  }

  configure(change: Partial<Pick<VoiceState, "enabled" | "provider" | "voiceURI" | "volume" | "rate">>) {
    if (change.provider) this.preferLocal = change.provider === "local";
    if (change.enabled === false || change.volume === 0 || (change.provider && change.provider !== this.state.provider)) this.stop();
    this.set({ ...change, error: "" });
    if (this.state.enabled) this.refreshVoices();
  }

  selectSession(id: string) {
    if (id === this.sessionId) return;
    this.stop();
    this.sessionId = id;
    this.hasSnapshot = false;
    this.handled.clear();
    this.expected.clear();
    this.aheadStarted.clear();
  }

  expectReply(sessionId: string, turnId: string) {
    if (sessionId === this.sessionId && !this.hasSnapshot) this.expected.add(turnId);
  }

  observe(snapshot: Snapshot) {
    if (snapshot.sessionId !== this.sessionId) return;
    let latest: { id: string; text: string } | undefined;
    for (const turn of snapshot.turns) {
      const text = spokenReply(snapshot, turn);
      if (!text || this.handled.has(turn.id) || spokenByApp.has(turn.id)) continue;
      const expected = this.expected.delete(turn.id);
      this.handled.add(turn.id);
      if (this.hasSnapshot || expected || this.aheadStarted.has(turn.id)) latest = { id: turn.id, text };
    }
    const job = this.active;
    // A reply that started speaking ahead and then failed, was cancelled or turned out to be noise: stop.
    if (job?.ahead && snapshot.active?.turnId !== job.key && !latest) {
      const turn = snapshot.turns.find(({ id }) => id === job.key);
      if (!turn || !finalReply(snapshot, turn)) this.stop();
    }
    const speech = snapshot.active?.speech;
    const turnId = snapshot.active?.turnId;
    const fresh = turnId && (this.expected.has(turnId) || this.hasSnapshot);
    this.hasSnapshot = true;
    if (latest) this.play(latest.id, latest.text);
    else if (speech && turnId && fresh && !this.handled.has(turnId) && !spokenByApp.has(turnId) && !this.aheadStarted.has(turnId)) this.speakAhead(turnId, speech);
    if (!snapshot.active) this.expected.clear();
  }

  setDebug(debug: ((line: string) => void) | undefined) { this.debug = debug; }

  /** The share of the volume while ducked. */
  private get gain() { return this.ducked ? duckGain : 1; }

  /**
   * Barge-in: lowers the voice (on) while the microphone listens for real words over it, or restores it. ElevenLabs
   * audio changes at once; the local voice cannot change a sentence already playing, so the next ones come out lower.
   */
  duck(on: boolean) {
    if (on === this.ducked) return;
    this.ducked = on;
    const remote = this.active?.remote;
    if (remote) remote.audio.volume = this.state.volume * this.gain;
  }

  /** The voice playing can be lowered mid-sentence: ElevenLabs audio can, the system voice (speechSynthesis) cannot. */
  duckable(): boolean { return !!this.active?.remote; }

  /** What VOID is saying now and the part before it: barge-in compares what the microphone hears with them (echo). */
  speaking(): string[] {
    const job = this.active;
    if (!job) return [];
    // The system voice reports each word: only what it said in the last seconds, or is about to say, can come back as
    // echo. Long replies almost always have a "para" somewhere.
    if (job.local && job.spokenAt !== undefined) {
      const text = job.parts[job.index] ?? "";
      const from = job.spokenAt - spokenBehind;
      const last = job.parts[job.index - 1] ?? "";
      const before = from < 0 ? wholeWords(last, Math.max(0, last.length + from), last.length) : "";
      return [before, wholeWords(text, Math.max(0, from), job.spokenAt + spokenAhead)].filter(Boolean);
    }
    return [job.parts[job.index], job.parts[job.index - 1]].filter((part): part is string => !!part);
  }

  /** The voice playing now, for the debug log. */
  source(): { voz: string; motivo?: string } | undefined {
    const spoken = this.state.spokenBy;
    if (!spoken) return undefined;
    return { voz: spoken.provider === "elevenlabs" ? "elevenlabs" : "sistema", ...(spoken.reason ? { motivo: spoken.reason } : {}) };
  }

  private get providerLabel() {
    return this.state.provider === "elevenlabs" && this.loadRemote && this.sessionId ? "elevenlabs" : "local";
  }

  private decide(speak: boolean, reason: string, what = "resposta") {
    this.debug?.(`falar: ${speak ? "sim" : "não"}, provedor: ${this.providerLabel}, motivo: ${reason} (${what})`);
  }

  /** A reply that will not be heard: say why, keep it for Reproduzir. */
  private skip(key: string, source: string, reason: string, notice?: string) {
    this.skippedSource = { key, source, notice };
    this.decide(false, reason);
    this.set({ skipped: { key, reason } });
  }

  /** The first sentence of a reply still being written (see MainAgent firstSpeakable). */
  private speakAhead(key: string, speech: string) {
    const reason = !this.state.enabled ? reasons.disabled : this.state.volume === 0 ? reasons.muted
      : this.active ? "outra resposta ainda está tocando" : this.autoplayBlocked ? blocked : "";
    const text = reason ? "" : speakableText(speech);
    if (reason || !text) {
      this.decide(false, reason || reasons.empty, "primeira frase antecipada");
      // Blocked autoplay will block the final reply too: say it now, while the reply is still being written.
      if (reason === blocked) this.skip(key, speech, blocked);
      return;
    }
    this.aheadStarted.add(key);
    this.decide(true, "primeira frase pronta antes do fim", "primeira frase antecipada");
    this.begin({ key, source: speech, parts: [text], index: 0, ahead: true });
  }

  /** `force`: the user asked to hear it (Reproduzir), so automatic-reading settings and autoplay do not apply. */
  play(key: string, source: string, force = false) {
    const text = speakableText(source);
    if (!text) { this.skip(key, source, reasons.empty); return; }
    if (this.state.volume === 0) { this.skip(key, source, reasons.muted); return; }
    if (!force && !this.state.enabled) { this.skip(key, source, reasons.disabled); return; }
    const current = this.active;
    if (current?.key === key && current.ahead) { current.source = source; this.continueWith(current, text); return; }
    if (!force && this.autoplayBlocked) {
      this.set({ error: blocked });
      this.skip(key, source, blocked);
      return;
    }
    if (current?.key === key) {
      current.retry?.();
      return;
    }
    this.stop();
    this.decide(true, force ? "pedido do usuário" : "resposta final");
    this.begin({ key, source, parts: voiceParts(text), index: 0, ahead: false });
  }

  /** The first click or key on the page: a reply the browser refused to autoplay is played now, inside the gesture. */
  unlock() {
    if (!this.autoplayBlocked) return;
    this.autoplayBlocked = false;
    const job = this.active;
    if (job?.retry && this.state.playback === "blocked") job.retry();
    else if (this.skippedSource && this.state.skipped?.reason === blocked) this.replay();
  }

  /** Playback started: autoplay is allowed, and a notice about this reply no longer applies. */
  private started(job: VoiceJob, provider: VoiceProvider) {
    job.started = true;
    this.autoplayBlocked = false;
    this.set({ playback: "speaking", playingProvider: provider, spokenBy: { provider, reason: provider === "local" ? job.why ?? "" : "" },
      ...(this.state.skipped?.key === job.key ? { skipped: null } : {}) });
  }

  /** "Reproduzir" next to a skipped reply. */
  replay() {
    const skipped = this.skippedSource;
    if (skipped?.notice) this.announce(skipped.key, skipped.notice, skipped.source);
    else if (skipped) this.play(skipped.key, skipped.source, true);
  }

  /** Whether a notice would really be heard now. If not, this page must not take it from a device that can speak. */
  canAnnounce(): boolean {
    const { enabled, volume, provider, voices } = this.state;
    return enabled && volume > 0 && !this.autoplayBlocked && (provider === "elevenlabs" || !!voices.length);
  }

  /** A notice of the secretary, which belongs to no turn. The page asks when nothing else is being said. */
  announce(token: string, device: string, source: string) {
    const text = speakableText(source);
    if (!text) return;
    this.stop();
    this.decide(true, "aviso do secretário", "aviso");
    this.begin({ key: token, source, parts: voiceParts(text), index: 0, ahead: false, notice: device });
  }

  /** "Ouvir exemplo" in the voice panel. */
  preview() {
    if (!this.state.enabled || this.state.volume === 0) return;
    this.stop();
    this.begin({ key: "sample", source: localSample, parts: [speakableText(localSample)], index: 0, ahead: false, sample: true });
  }

  private begin(job: VoiceJob) {
    this.active = job;
    this.ducked = false;
    if (!job.sample) this.skippedSource = undefined;
    this.set({ playback: "pending", playingProvider: null, error: "", ...(job.sample ? {} : { skipped: null }) });
    if (this.state.provider === "elevenlabs" && this.loadRemote && (this.sessionId || job.sample || job.notice)) {
      void this.playRemote(job, this.loadRemote);
    } else {
      // Not a fallback when the system voice was chosen; otherwise the server's or the browser's reason.
      job.why = this.preferLocal ? "" : this.state.remoteIssue ?? "";
      this.playLocal(job);
    }
  }

  /**
   * The final reply arrived while its first sentence is (or was) being spoken ahead. Same start: keep going with the
   * rest. A different start (the reply was corrected): stop and speak the final reply from the beginning.
   */
  private continueWith(job: VoiceJob, text: string) {
    const parts = voiceParts(text);
    if (!parts.length) { this.stop(); return; }
    job.ahead = false;
    if (job.restart || !same(parts[0]!, job.parts[0]!)) {
      this.stop();
      this.decide(true, job.restart ? "a primeira frase não pôde ser sintetizada; fala a final do começo"
        : "a resposta final começa diferente da frase antecipada; recomeça");
      this.begin({ key: job.key, source: job.source, parts, index: 0, ahead: false });
      return;
    }
    job.parts = parts;
    if (job.local) job.parts = [job.parts[0]!, ...sentenceChunks(parts.slice(1).join(" "))];
    if (job.waiting) { job.waiting = false; this.next(job); }
  }

  private finish(job: VoiceJob, error = "") {
    if (this.active !== job) return;
    this.active = undefined;
    job.remote?.dispose();
    this.set({ playback: "idle", playingProvider: null, error });
    // Nothing was heard (or the reply was cut): the reason goes next to a Reproduzir button, not only to the settings.
    if (error && !job.started && !job.sample) this.skip(job.key, job.source, error, job.notice);
  }

  /** The current part ended: the next one, or wait for the final reply, or done. */
  private next(job: VoiceJob) {
    if (this.active !== job) return;
    if (job.ahead) { job.waiting = true; return; }
    const total = job.local ? job.parts.length : Math.min(job.parts.length, job.remoteParts ?? job.parts.length);
    if (job.index + 1 >= total) { this.finish(job, job.fallback ?? ""); return; }
    job.index++;
    if (job.local) this.speakLocal(job);
    else void this.playRemote(job, this.loadRemote!);
  }

  private async playRemote(job: VoiceJob, load: LoadRemoteVoice) {
    const abort = new AbortController();
    job.abort = abort;
    const index = job.index;
    // Captured now: the final reply may arrive (and clear job.ahead) while this request is still loading.
    const ahead = job.ahead;
    const fallback = (reason: string, code = "") => {
      if (this.active !== job || abort.signal.aborted || job.local) return;
      job.remote?.dispose();
      delete job.remote;
      // The sentence spoken ahead could not be synthesized (the turn may already be over): wait for the final reply
      // and speak it from its start, still with ElevenLabs, instead of switching the whole reply to the browser voice.
      if (job.ahead && !job.started) { job.restart = job.waiting = true; return; }
      job.why = reason;
      // A spent quota is announced once; after that the browser's voice takes over without a word.
      const quota = quotaCodes.has(code);
      const notice = quota && this.quotaNoticed ? "" : reason;
      if (quota) this.quotaNoticed = true;
      this.toLocal(job, notice);
    };
    try {
      const playback = await load(this.sessionId, job.key, AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
        { part: index, ...(ahead ? { ahead: true } : {}), ...(job.sample ? { sample: true } : {}), ...(job.notice ? { notice: job.notice } : {}) });
      if (this.active !== job || job.index !== index) { playback.dispose(); return; }
      job.remote?.dispose();
      job.remote = playback;
      // The ahead request only knows its own sentence (1 part): its count never limits the final reply.
      if (playback.parts && !ahead) job.remoteParts = playback.parts;
      const { audio } = playback;
      audio.volume = this.state.volume * this.gain;
      audio.playbackRate = this.state.rate;
      audio.onplaying = () => {
        if (this.active !== job || job.remote !== playback) return;
        this.started(job, "elevenlabs");
      };
      audio.onended = () => { if (job.remote === playback) this.next(job); };
      audio.onerror = () => {
        if (job.remote !== playback) return;
        // Once audio has started, a replay of this part would repeat already spoken text: carry on with the next one.
        if (job.started && index === job.index && audioStarted(audio)) this.next(job);
        else fallback(remoteUnavailable);
      };
      const play = async () => {
        delete job.retry;
        if (!job.started) this.set({ playback: "pending", error: "" });
        try { await audio.play(); }
        catch (error) {
          if (this.active !== job || job.remote !== playback) return;
          if (error instanceof DOMException && error.name === "NotAllowedError") {
            this.autoplayBlocked = true;
            job.retry = () => void play();
            this.set({ playback: "blocked", error: blocked });
            this.skip(job.key, job.source, blocked, job.notice);
          } else fallback(remoteUnavailable);
        }
      };
      await play();
    } catch (error) {
      if (error instanceof RemoteVoiceError) fallback(error.message, error.code);
      else fallback(remoteUnavailable);
    }
  }

  /** From the current part on, the browser's own voice speaks the rest. */
  private toLocal(job: VoiceJob, reason: string) {
    job.local = true;
    job.fallback = reason ? reason + " Usando voz local pt-BR." : "";
    job.parts = sentenceChunks(job.parts.slice(job.index).join(" "));
    job.index = 0;
    if (job.fallback) this.set({ error: job.fallback });
    this.playLocal(job);
  }

  private playLocal(job: VoiceJob) {
    if (!job.local) {
      job.local = true;
      job.parts = job.ahead ? job.parts : sentenceChunks(job.parts.join(" "));
    }
    const { engine } = this;
    const voice = this.state.voices.find((item) => item.voiceURI === this.state.voiceURI) ?? this.state.voices[0];
    if (!engine || !voice) {
      this.finish(job, [job.fallback, unavailable].filter(Boolean).join(" "));
      return;
    }
    this.speakLocal(job);
  }

  private speakLocal(job: VoiceJob) {
    const { engine } = this;
    const { voices, voiceURI, volume, rate } = this.state;
    const voice = voices.find((item) => item.voiceURI === voiceURI) ?? voices[0];
    const text = job.parts[job.index];
    if (!engine || !voice || !text) { this.finish(job, job.fallback ?? ""); return; }
    try {
      const utterance = this.utterance(text);
      job.utterance = utterance;
      job.spokenAt = undefined;
      utterance.voice = voice;
      utterance.lang = "pt-BR";
      utterance.volume = volume * this.gain;
      utterance.rate = rate;
      const current = () => this.active === job && job.utterance === utterance;
      utterance.onstart = () => {
        if (!current()) return;
        this.started(job, "local");
      };
      utterance.onboundary = (event) => { if (current()) job.spokenAt = event.charIndex; };
      utterance.onend = () => { if (current()) this.next(job); };
      utterance.onerror = (event) => {
        if (!current()) return;
        if (event.error === "not-allowed") this.autoplayBlocked = true;
        const reason = event.error === "not-allowed" ? blocked : "O navegador não conseguiu reproduzir esta resposta.";
        this.finish(job, [job.fallback, reason].filter(Boolean).join(" "));
      };
      engine.speak(utterance);
    } catch {
      this.finish(job, [job.fallback, "O navegador não conseguiu reproduzir esta resposta."].filter(Boolean).join(" "));
    }
  }

  /**
   * `turnId`: the user pressed Parar for that turn (not a skipped reply). `reason: "interrupted"`: the microphone heard
   * speech over the reply (barge-in); "touched": the person touched the screen. The reply is offered again with Reproduzir.
   */
  stop(turnId?: string, reason?: "interrupted" | "touched") {
    if (turnId) {
      this.expected.delete(turnId);
      this.handled.add(turnId);
      if (this.skippedSource?.key === turnId || this.active?.key === turnId) {
        this.skippedSource = undefined;
        this.set({ skipped: null });
      }
    }
    this.ducked = false;
    const job = this.active;
    if (!job) return;
    this.active = undefined;
    if (job.ahead) this.handled.add(job.key);
    job.abort?.abort();
    job.remote?.dispose();
    if (job.utterance) this.engine?.cancel();
    this.set({ playback: "idle", playingProvider: null });
    if (reason && !job.sample) this.skip(job.key, job.source, reasons[reason], job.notice);
  }

  dispose() {
    this.engine?.removeEventListener("voiceschanged", this.refreshVoices);
    this.stop();
  }
}

function audioStarted(audio: RemotePlayback["audio"]) {
  return "currentTime" in audio && Number((audio as HTMLAudioElement).currentTime) > 0;
}

export function browserVoice(update: (state: VoiceState) => void, enabled: boolean, preferLocal: boolean) {
  if (typeof window === "undefined") return;
  const engine = window.speechSynthesis;
  const local = typeof window.SpeechSynthesisUtterance === "function" && engine &&
    typeof engine.getVoices === "function" && typeof engine.speak === "function" && typeof engine.cancel === "function";
  const remote = typeof window.Audio === "function" && typeof window.fetch === "function" &&
    typeof URL.createObjectURL === "function" && typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function";
  if (!local && !remote) return;
  // The particle core reacts to the real voice: each word the system voice starts is a level impulse.
  const utterance = (text: string) => {
    const spoken = new window.SpeechSynthesisUtterance(text);
    spoken.addEventListener?.("boundary", speechBoundary);
    spoken.addEventListener?.("end", detachLevel);
    return spoken;
  };
  return new VoiceController(local ? engine : undefined, utterance, update,
    remote ? loadElevenLabs : undefined,
    { enabled, preferLocal, waitForServer: true });
}

async function loadElevenLabs(sessionId: string, turnId: string, signal: AbortSignal, request: RemoteRequest): Promise<RemotePlayback> {
  const path = request.sample ? "/api/voice/sample" : request.notice ? "/api/secretary/speech"
    : "/api/sessions/" + encodeURIComponent(sessionId) + "/messages/" + encodeURIComponent(turnId) + "/voice";
  const body = request.sample ? {} : request.notice ? { token: turnId, device: request.notice, part: request.part } : { ...(request.part ? { part: request.part } : {}), ...(request.ahead ? { ahead: true } : {}) };
  const response = await api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  if (!response.ok) {
    const failure = await response.json().catch(() => null) as ApiError | null;
    throw new RemoteVoiceError(failure?.error?.message ?? "ElevenLabs indisponível.", failure?.error?.code ?? "");
  }
  if (response.headers.get("content-type") !== "audio/mpeg") throw new Error("Áudio indisponível.");
  const parts = Number(response.headers.get("x-voice-parts")) || undefined;
  const audio = new Audio();
  // The particle core reads this element's own stream while it plays (audio-level.ts); playback is untouched.
  audio.addEventListener?.("playing", () => meterElement(audio));
  const streamed = streamInto(audio, response, signal);
  let url: string;
  if (streamed) url = streamed.url;
  else {
    const blob = await response.blob();
    if (!blob.size) throw new Error("Áudio vazio.");
    url = URL.createObjectURL(blob);
    audio.src = url;
  }
  return {
    audio, ...(parts ? { parts } : {}),
    dispose() {
      detachLevel();
      streamed?.cancel();
      audio.onplaying = audio.onended = audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
    },
  };
}

/**
 * Plays the audio while it downloads: MediaSource takes MP3 chunks as they arrive. Where the browser cannot do that,
 * returns undefined and the caller waits for the whole file.
 */
function streamInto(audio: HTMLAudioElement, response: Response, signal: AbortSignal) {
  const Source = (window as Window & { MediaSource?: typeof MediaSource }).MediaSource;
  if (!Source || typeof Source.isTypeSupported !== "function" || !Source.isTypeSupported("audio/mpeg") || !response.body) return;
  const source = new Source();
  const url = URL.createObjectURL(source);
  const reader = response.body.getReader();
  let cancelled = false;
  source.addEventListener("sourceopen", () => {
    void (async () => {
      try {
        const buffer = source.addSourceBuffer("audio/mpeg");
        for (;;) {
          const { done, value } = await reader.read();
          if (done || cancelled || signal.aborted) break;
          await new Promise<void>((resolve, reject) => {
            buffer.addEventListener("updateend", () => resolve(), { once: true });
            buffer.addEventListener("error", () => reject(new Error("append")), { once: true });
            buffer.appendBuffer(value);
          });
        }
        if (!cancelled && source.readyState === "open") source.endOfStream();
      } catch {
        if (!cancelled && source.readyState === "open") source.endOfStream("decode");
      }
    })();
  }, { once: true });
  audio.src = url;
  return { url, cancel() { cancelled = true; void reader.cancel().catch(() => {}); } };
}

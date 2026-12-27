"use client";

import { desktopEvent, desktopShell, followCore, pageAway, RecognizerWatch, serverAnswers } from "./desktop-shell";
import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { efforts, failureText, type ActionName, type ApiError, type Effort, type Execution, type Extension,
  type SendMessage, type Session, type Snapshot, type SystemInfo } from "../../src/web/contracts";
import { applyUiAction, initialLayout, isUiEvent, panelRegistry, type PanelId, type UiAction } from "../../src/web/ui-contracts";
import { DynamicDisplay } from "./runtime-panels";
import type { DisplayAction } from "../../src/web/display-catalog";
import { DecipherText, HudButton, HudDisclosure, HudSegmented, HudSelect, HudSlider, HudStack, HudSwitch, HudTabs, HudWindow, useEdgeMore } from "./hud";
import { Icon } from "./icons";
import { micLabels, restingRunLabels } from "./state-labels";
import { Workspace } from "./workspace";
import { ProviderPanel } from "./provider-panel";
import { MemoryPanel } from "./memory-panel";
import { ResearchPanel } from "./research-panel";
import { SecretaryCard, useSecretary } from "./secretary-card";
import { SecretaryPanel } from "./secretary-panel";
import { SecurityPanel } from "./security-panel";
import { SpotifySwitch } from "./spotify-switch";
import { StrongConversation } from "./strong-conversation";
import { PhonePairing } from "./phone-pairing";
import { browserVoice, spokenReply, type VoiceController, type VoiceState } from "./voice-controller";
import { probeVoice } from "./voice-probe";
import { describeStep, voiceProfile } from "../../src/web/voice-profile";
import { VoiceDebug, voiceDebugRequested, voiceFlagsEvent } from "./voice-debug";
import { loadOwnerPrint, OwnerVoice, watchOwnerPrint } from "./owner-voice";
import { voiceTrace } from "./voice-recorder";
import { listeningSwitches, type VoiceFlags } from "../../src/web/voice-flags.ts";
import { loadCalibration, loadVoiceFlags, saveCalibration, saveVoiceFlags, voiceTelemetry } from "./voice-telemetry";
import { appShell } from "./app-shell";
import { browserVoiceInput, localMissesMessage, touchDevice, voiceEnvironment, type InputState, type VoiceEnvironment, type VoiceInput } from "./voice-input";
import { api } from "./session";
import { outputLevel } from "./audio-level";
import { coreModes, type CoreDim, type CoreMode, type CoreTone } from "./particle-core";
import { audioEngine } from "./audio-engine";
import { useMaterialize } from "./materialize";
import { uiSound, type UiSound } from "./ui-sounds";
import { VoidCore } from "./void-core";
import { actionAlert, alertMs, captionMs, captionText, cleanShortcutLabel, isCleanShortcut, longPressMs, readCleanScreen, revealEdge, revealMs,
  showCaption, writeCleanScreen } from "../../src/web/clean-screen";

/** The page's storage, or nothing where reading it throws (blocked storage): the preference reads as off there. */
function pageStorage() {
  try { return window.localStorage; } catch { return undefined; }
}

const coreDimKey = "void:core-dim";
// Efeitos (Aparência): Completo is the default; Reduzido and Parado write data-effects on <html> (tokens.css).
const effectsKey = "void:effects";
type Effects = "full" | "reduced" | "still";
const effectHints: Record<Effects, string> = {
  full: "O que o VOID mostra surge das partículas do núcleo; brilhos, cascatas e animações ligados.",
  reduced: "O núcleo anda mais devagar e as visualizações aparecem com um esmaecido curto, sem partículas voando.",
  still: "Nada se move. O núcleo fica parado numa forma por estado, que continua mostrando o que o VOID está fazendo.",
};
/** A visible name over a segmented choice (the radiogroup already carries it as its accessible name), and an optional hint. */
function Choice({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="choice">
    <span className="choice-name" aria-hidden="true">{label}</span>
    {children}
    {hint && <p className="hud-text hud-muted">{hint}</p>}
  </div>;
}
function applyEffects(value: Effects) {
  if (value === "full") delete document.documentElement.dataset.effects;
  else document.documentElement.dataset.effects = value;
}
const coreSoundKey = "void:core-sound";
// Sons de interface (phase 5): off unless the person turns them on.
const uiSoundsKey = "void:ui-sounds";
declare global { interface Window { __VOID_SOUND_LOG__?: UiSound[] } }
/** After a reply, the core stays awake (listening) this long, so the answer stays on screen in Focus. */
const awakeAfterReplyMs = 20_000;

const handsFreeKey = "void:voice-hands-free";
const microphoneSetupKey = "void:voice-hands-free-mic";
const browserRecognitionKey = "void:voice-browser-recognition";
const recognitionEngineKey = "void:voice-engine";


function voiceNumber(key: string, fallback: number, min: number, max: number) {
  const raw = voicePreference(key);
  const value = Number(raw);
  return raw && value >= min && value <= max ? value : fallback;
}

const prompts = [
  { label: "Resposta direta", text: "Explique a diferença entre concorrência e paralelismo em programação." },
  { label: "Trabalho em equipe", text: "Analise a função TypeScript const first = (items: string[]) => items[0] e compare duas formas de tratar listas vazias." },
];
function voicePreference(key: string, value?: string) {
  try {
    if (value !== undefined) localStorage.setItem(key, value);
    else return localStorage.getItem(key);
  } catch { /* The current page can still use voice if storage is unavailable. */ }
}

const sessionPath = (id: string) => "/api/sessions/" + encodeURIComponent(id);

/** Plain text with its http(s) links clickable (the research sources). Nothing else becomes markup. */
function Linked({ text }: { text: string }) {
  return <>{text.split(/(https?:\/\/[^\s<>"'`)\]]+)/).map((part, index) => {
    if (index % 2 === 0) return part;
    const url = part.replace(/[.,;:!?…]+$/, "");
    const rest = part.slice(url.length);
    return <span key={index}><a href={url} target="_blank" rel="noopener noreferrer nofollow">{url}</a>{rest}</span>;
  })}</>;
}

/** "Fontes: N · pesquisa de dd/mm/aaaa. …", the last line the host writes under a reply that rests on a stored research. */
const sourcesLine = /\n\n(Fontes: \d+ · pesquisa de \d{2}\/\d{2}\/\d{4}\.[^\n]*)$/u;

/** A direct reply; when it ends with the sources line and the turn has a note, the line opens that note. */
function DirectReply({ text, note, openNote }: { text: string; note?: string | undefined; openNote: (id: string) => void }) {
  const match = note ? sourcesLine.exec(text) : null;
  if (!match || !note) return <p className="prewrap"><Linked text={text}/></p>;
  const body = text.slice(0, match.index);
  return <>
    <p className="prewrap"><Linked text={body}/></p>
    <button type="button" className="sources-chip" onClick={() => openNote(note)}
      aria-label={match[1] + " Abrir a pesquisa no painel Pesquisas."}>{match[1]}</button>
  </>;
}

function DelegatedReply({ text }: { text: string }) {
  return text.split(/(\x60{3}[^\n]*\n[\s\S]*?\x60{3})/).map((part, index) => {
    if (part.startsWith("\x60\x60\x60") && part.endsWith("\x60\x60\x60")) {
      return <pre className="prewrap" key={index}><code>{part.slice(part.indexOf("\n") + 1, -3)}</code></pre>;
    }
    return part.trim().split(/\n{2,}/).filter(Boolean).map((block, blockIndex) => {
      const key = index + ":" + blockIndex;
      if (/^#{1,3} [^\n]+$/.test(block)) return <h3 key={key}>{block.replace(/^#+ /, "")}</h3>;
      return <p className="prewrap" key={key}><Linked text={block}/></p>;
    });
  });
}

const wakeEvent = "void:wake";

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await api(path, body ? { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body) } : { cache: "no-store" });
  const data = await response.json() as T | ApiError;
  if (!response.ok) {
    const failure = data as ApiError;
    throw new Error(failure.error?.message ?? "O servidor recusou a solicitação.");
  }
  // Something changed: an event stream the host closed for being idle is opened again.
  if (body) window.dispatchEvent(new Event(wakeEvent));
  return data as T;
}

function report(error: unknown) {
  return error instanceof Error && error.name !== "TypeError"
    ? error.message : "Não foi possível conectar ao servidor local. Tente novamente.";
}

/** Where the last request stands (the run, not the voice): the Workspace state label and the tests read it as data-run. */
type RunState = "idle" | "processing" | "delegating" | "approval" | "completed" | "failed";
function runState(snapshot: Snapshot | null): RunState {
  if (!snapshot?.turns.length) return "idle";
  const turn = snapshot.turns.at(-1);
  const run = snapshot.executions.find((item) => item.id === turn?.executionId);
  if (snapshot.active) return snapshot.active.executionId ? "delegating" : "processing";
  if (run?.status === "paused" || run?.status === "awaiting_approval") return "approval";
  if (turn?.failure || run?.status === "failed" || run?.status === "cancelled") return "failed";
  return turn?.response ? "completed" : "idle";
}

/** The Control Panel's tabs and the panel id each one belongs to (ui-contracts' panelRegistry stays the contract). */
type ControlTab = "voz" | "secretario" | "aparencia" | "respostas" | "uso" | "memoria" | "pesquisas" | "seguranca" | "avancado";
type ControlPanelId = "settings" | "usage" | "memory" | "research";
const panelTabs: Record<ControlPanelId, ControlTab> = { settings: "voz", usage: "uso", memory: "memoria", research: "pesquisas" };
const tabPanels: Record<ControlTab, ControlPanelId> = { voz: "settings", secretario: "settings", aparencia: "settings", respostas: "settings", seguranca: "settings", avancado: "settings",
  uso: "usage", memoria: "memory", pesquisas: "research" };
const effortLabels: Record<Effort, string> = { auto: "Automática", low: "Curta", medium: "Média", high: "Profunda", max: "Máxima" };
const effortHints: Record<Effort, string> = {
  auto: "O VOID decide pelo pedido: rápido no simples, mais cuidadoso no difícil.",
  low: "Respostas rápidas e diretas.",
  medium: "Um pouco mais de cuidado, ainda rápido.",
  high: "Pensa mais antes de responder. Mais lento.",
  max: "O máximo de cuidado. O mais lento.",
};

export function Console({ onSignOut }: { onSignOut?: (() => Promise<void>) | undefined }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [connection, setConnection] = useState<"connecting" | "online" | "reconnecting">("connecting");
  const [effort, setEffort] = useState<Effort>("auto");
  const [layout, setLayout] = useState(initialLayout);
  const { mode, panel } = layout;
  const [settingsTab, setSettingsTab] = useState<ControlTab>("voz");
  const [commandOpen, setCommandOpen] = useState(false);
  // Tela limpa (docs/clean-screen.md): only the core in Focus, controls revealed for a moment by the top edge, Esc or a long press.
  const [cleanScreen, setCleanScreen] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const revealTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [cleanAlert, setCleanAlert] = useState("");
  const [cleanCaption, setCleanCaption] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const settingsOpen = panel === "settings";
  // A phone: a window is an opaque sheet over the whole screen, so the core can rest under it (VoidCore covered).
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = typeof matchMedia === "function" ? matchMedia("(max-width: 640px)") : undefined;
    if (!query) return;
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  // Boot (phase 5): at login or reload, and each time VOID wakes, the wordmark deciphers once and the controls come in
  // a short cascade (styles.css, [data-boot]) while the dust condenses into the ring. Efeitos Reduzido or Parado skip it.
  const [boot, setBoot] = useState(1);
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState("");
  const [optimistic, setOptimistic] = useState<{ sessionId: string; id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [booting, setBooting] = useState(true);
  const [reload, setReload] = useState(0);
  const [voiceState, setVoiceState] = useState<VoiceState>();
  const [inputState, setInputState] = useState<InputState>();
  const [handsFree, setHandsFree] = useState(true);
  const [microphoneSetup, setMicrophoneSetup] = useState(false);
  const [browserRecognition, setBrowserRecognition] = useState(false);
  const [preferBrowserEngine, setPreferBrowserEngine] = useState(false);
  const [voiceDebug, setVoiceDebug] = useState(voiceDebugRequested);
  /** One of its tests has the microphone: the panel stays until it ends. */
  const [voiceTestRunning, setVoiceTestRunning] = useState(false);
  const voiceTesting = useRef(false);
  // The voice plan's flags as the panels show them (saved in localStorage by voice-telemetry.ts).
  const [voiceFlags, setVoiceFlags] = useState(loadVoiceFlags);
  const [environment, setEnvironment] = useState<VoiceEnvironment>();
  const [pageReturn, setPageReturn] = useState(0);
  const [voicePause, setVoicePause] = useState(2);
  const [barOpen, setBarOpen] = useState(false);
  const [barDraft, setBarDraft] = useState("");
  const [coreDim, setCoreDim] = useState<CoreDim>("2d");
  const [coreSound, setCoreSound] = useState(true);
  const [uiSounds, setUiSounds] = useState(false);
  const [effects, setEffects] = useState<Effects>("full");
  /** A reply that just arrived stays on the screen for a while (the caption only: the core follows the voice state). */
  const [replyUntil, setReplyUntil] = useState(0);
  const bar = useRef<HTMLInputElement>(null);
  const [voiceIdle, setVoiceIdle] = useState(5);
  const pendingUi = useRef<{ sessionId: string; turnId: string } | null>(null);
  const voice = useRef<VoiceController>(undefined);
  const input = useRef<VoiceInput>(undefined);
  const dispatching = useRef(false);
  const retry = useRef<(SendMessage & { sessionId: string; source: "text" | "voice" }) | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const focusTrigger = useRef<HTMLButtonElement>(null);
  const previewFrame = useRef<HTMLIFrameElement>(null);
  // A generated component materializes as its window's rectangle: the host draws the shape over the frame, and the
  // frame shows when it closes. Nothing crosses the sandbox (phase 5).
  const previewKey = layout.panel === "generated" && layout.generated?.component
    ? layout.generated.component.id + ":" + layout.generated.component.version : null;
  useMaterialize(previewFrame, previewKey, { box: true });
  const scrollRegion = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const current = snapshot?.sessionId === sessionId ? snapshot : null;
  const activeTurnId = current?.active?.turnId;
  const turns = current?.turns ?? [];
  const chatTurns = turns.filter((turn) => !turn.ui);
  const execution = current?.executions.find((item) => item.id === selected) ?? current?.executions.at(-1);
  const suggestion = current?.executions.slice().reverse().find((item) => item.status === "paused" || item.status === "awaiting_approval");
  const optimisticTurn = optimistic?.sessionId === sessionId && !turns.some((turn) => turn.id === optimistic.id) ? optimistic : null;
  const runNow = optimisticTurn ? "processing" : runState(current);
  const speaking = voiceState?.playback === "speaking";
  const playing = speaking || voiceState?.playback === "pending";
  const audioBlocked = voiceState?.playback === "blocked";
  const waiting = connection === "reconnecting" && !!sessionId;
  const hasConversation = !!(chatTurns.length || optimisticTurn || sessionId && current === null);
  const textBlocked = busy || booting || !!activeTurnId || !!optimisticTurn || waiting;
  const micBlocked = textBlocked || !system;

  const micMode = inputState?.mode;
  const micPhase = inputState?.phase ?? "off";
  const localReady = inputState?.status === "available";
  const captureIssue = inputState?.captureIssue;
  // A phone: the session starts from a touch, so the button says so.
  const touchOnly = typeof window !== "undefined" && touchDevice();
  // One recognizer session per turn (voice-input.ts): the touch wakes VOID, and the microphone off is VOID asleep.
  const touchTalk = touchOnly && handsFree && (preferBrowserEngine || !localReady || !!appShell());
  const micReady = !!inputState && !captureIssue && inputState.status !== "checking" &&
    (localReady || ((browserRecognition || preferBrowserEngine) && inputState.browserSupported));
  const packLabel = inputState?.status === "checking" || !inputState ? "Verificando reconhecimento local…"
    : inputState.status === "downloadable" || inputState.status === "downloading"
      ? "Pacote de voz pt-BR pendente" : "Reconhecimento local pt-BR indisponível";
  const firstSetup = !microphoneSetup && !inputState?.error;
  // Read only where it is shown: Settings and the ?debug=voz panel.
  const capabilities = inputState && (voiceDebug || panel === "settings")
    ? probeVoice(inputState, { cloud: false, browserAllowed: browserRecognition, browserPreferred: preferBrowserEngine }) : undefined;
  const profile = capabilities && voiceProfile(capabilities);
  // The voice state machine (src/web/voice-state.ts): the status text and the core come from it, never from the microphone.
  const voiceNow = inputState?.voice ?? "desligado";
  const voiceNotice = inputState?.notice ?? "";
  const micStatus = voiceNow === "desligado" ? inputState?.error || captureIssue || (!micReady ? packLabel
    : touchTalk ? "Microfone desligado · toque para falar"
      : handsFree && firstSetup ? "Mãos livres · permita o microfone para começar" : micLabels.off)
    : touchTalk && micMode && playing ? "Toque na tela para interromper"
      : voiceNow === "dormindo" ? (micPhase === "starting" ? micLabels.starting
        : inputState?.engine === "browser" ? "Serviço do navegador · diga “VOID”" : micLabels.wake)
        : voiceNow === "acordado" ? (micPhase === "starting" || micPhase === "transcribing" ? micLabels[micPhase] : micLabels.listening)
          : micMode ? micLabels[micPhase === "barge" ? "barge" : "paused"] : micLabels.off;
  const engineStatus = voiceNow !== "dormindo" && inputState?.engine === "browser" ? "Serviço do navegador" : "";
  const engineInUse = inputState?.engine ?? (preferBrowserEngine && inputState?.browserSupported ? "browser"
    : localReady ? "local" : browserRecognition && inputState?.browserSupported ? "browser" : null);
  const audioStatus = speaking ? "Falando" : playing ? "Preparando áudio"
    : audioBlocked ? "Reproduza a resposta para ouvir" : "";
  const voiceIssue = inputState?.error || voiceState?.error;
  // Awake after "void": everything said is sent, without the wake word, until the countdown ends.
  const awakeSeconds = micMode === "hands-free" ? Math.ceil((inputState?.awakeMs ?? 0) / 1000) : 0;
  const awakeLabel = awakeSeconds > 0 ? "Ouvindo · " + Math.floor(awakeSeconds / 60) + ":" + String(awakeSeconds % 60).padStart(2, "0") : "";
  const micIdle = !micBlocked && !playing && (!sessionId || !!current);
  const canListen = micReady && micIdle;
  const canRequestMic = !!inputState?.browserSupported && !captureIssue && inputState.status !== "checking";
  const startAction = !touchTalk && handsFree && !micMode && canRequestMic && (!microphoneSetup || (micReady && !!inputState?.error));

  // ---------- the particle core (Part D): its state follows the real state of VOID ----------
  const latestTurn = chatTurns.at(-1);
  const latestReply = latestTurn && current ? spokenReply(current, latestTurn) : undefined;
  const activeDraft = current?.active?.draft ?? "";
  // Researching only from a real event: a research specialist step running in the active execution (never a guess
  // from the words of the draft).
  const activeRun = current?.active?.executionId ? current.executions.find((run) => run.id === current.active?.executionId) : undefined;
  const researching = !!activeRun?.steps.some((step) => step.status === "running" && step.agentId.startsWith("research"));
  const [clock, setClock] = useState(0);
  // A notice waits while VOID thinks, speaks or hears a sentence being said.
  const secretary = useSecretary({ voice, busy: !!activeTurnId || !!optimisticTurn || busy || playing || !!inputState?.partial,
    turn: activeTurnId ? "" : latestTurn?.id ?? "", voiceReady: !!system && !!voice.current?.canAnnounce() });
  const notice = secretary.card;
  // The Workspace top links scroll sideways on a phone; the edge with links past it fades (as the tabs do).
  const [topLinks, setTopLinks] = useState<HTMLDivElement | null>(null);
  const topMore = useEdgeMore(topLinks);
  // One state, by priority: error > speaking > listening > execution (thinking, researching) > sleeping or off. The
  // voice and the run are combined, so a request typed with the microphone off still shows the core thinking.
  const coreMode: CoreMode = waiting || (!system && !booting && !!error) ? "error"
    : voiceNow === "falando" ? "speak"
      : voiceNow === "acordado" ? "listen"
        : voiceNow === "pensando" || current?.active ? (researching ? "research" : "think")
          : voiceNow === "dormindo" ? "sleep" : "off";
  // The Workspace's state label: the core's state in words; a run waiting for the user says so while the core rests.
  const resting = coreMode === "sleep" || coreMode === "off";
  const wasResting = useRef(true);
  const [booted, setBooted] = useState(true);
  useEffect(() => {
    if (wasResting.current && !resting) { setBoot((value) => value + 1); setBooted(true); }
    wasResting.current = resting;
  }, [resting]);
  useEffect(() => {
    if (!booted) return;
    const timer = setTimeout(() => setBooted(false), 1400);
    return () => clearTimeout(timer);
  }, [booted, boot]);
  const wordmark = <DecipherText key={"brand-" + boot} text="VOID"/>;
  // One interface sound per change of state (never on hover, never two in a row: ui-sounds.ts).
  const ring = useEffectEvent((kind: UiSound) => {
    if (!uiSounds) return;
    window.__VOID_SOUND_LOG__?.push(kind);
    uiSound(audioEngine.running, kind);
  });
  const lastPanel = useRef(panel);
  useEffect(() => {
    if (panel && panel !== lastPanel.current) ring("open");
    lastPanel.current = panel;
  }, [panel]);
  const alarm = coreMode === "error" || runNow === "failed" ? "error" : runNow === "approval" ? "decision" : null;
  const lastAlarm = useRef(alarm);
  useEffect(() => {
    if (alarm && alarm !== lastAlarm.current) ring(alarm);
    lastAlarm.current = alarm;
  }, [alarm]);
  const stateLabel = resting && (runNow === "approval" || runNow === "failed") ? restingRunLabels[runNow] : coreModes[coreMode].label;
  const coreTone: CoreTone = latestTurn?.tone ?? "neutro";
  const coreLevel = useEffectEvent(() => coreMode === "listen" || coreMode === "sleep" ? input.current?.level() ?? 0
    : coreMode === "speak" ? outputLevel() : 0);
  // In the PC app: the mini-VOID follows this state, with the window closed too.
  const [miniSeen, setMiniSeen] = useState(false);
  const [bubble, setBubble] = useState<boolean>();
  const [unseen, setUnseen] = useState(false);
  useEffect(() => setBubble(desktopShell()?.bubble), []);
  useEffect(() => {
    const shell = desktopShell();
    if (shell?.mini === undefined) return;
    const seen = () => { setMiniSeen(!!shell.mini); setUnseen(shell.seen === false); };
    seen();
    window.addEventListener(desktopEvent, seen);
    return () => window.removeEventListener(desktopEvent, seen);
  }, []);
  useEffect(() => followCore(desktopShell(), coreMode, () => coreLevel()), [coreMode, miniSeen]);
  useEffect(() => {
    setCoreDim(voicePreference(coreDimKey) === "3d" ? "3d" : "2d");
    setCoreSound(voicePreference(coreSoundKey) !== "off");
    setUiSounds(voicePreference(uiSoundsKey) === "on");
    const saved = voicePreference(effectsKey);
    // Reduzido is the default when the system asks for less motion; a saved choice always wins.
    const lessMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const stored: Effects = saved === "reduced" || saved === "still" || saved === "full" ? saved : lessMotion ? "reduced" : "full";
    setEffects(stored);
    applyEffects(stored);
  }, []);
  // A reply that just arrived (or just finished speaking) keeps the core awake for a while.
  useEffect(() => {
    if (activeTurnId || speaking || !latestReply) return;
    const until = Date.now() + awakeAfterReplyMs;
    setReplyUntil(until);
    setClock(Date.now());
    const timer = setTimeout(() => setClock(Date.now()), awakeAfterReplyMs + 50);
    return () => clearTimeout(timer);
  }, [activeTurnId, speaking, latestTurn?.id, latestReply]);
  const focusCaption = coreMode === "error" ? coreModes.error.caption
    : coreMode === "think" || coreMode === "research" ? (activeDraft.trim() ? activeDraft.slice(-240) : coreModes[coreMode].caption)
      : coreMode === "speak" ? (notice && !activeTurnId ? "" : latestReply ?? activeDraft).slice(-280)
        : coreMode === "listen" ? (inputState?.partial ? "“" + inputState.partial + "”" : latestReply ? latestReply.slice(-280) : coreModes.listen.caption)
          : latestReply && replyUntil > clock ? latestReply.slice(-280)
            : coreMode === "sleep" ? coreModes.sleep.caption : touchTalk ? "Toque para falar." : coreModes.off.caption;
  const openBar = (initial: string) => { setBarDraft(initial); setBarOpen(true); };
  const closeBar = () => { setBarOpen(false); setBarDraft(""); };
  // Typing with the tab in focus, or the space bar, opens the text bar under the core (Focus only).
  const focusTyping = useEffectEvent((event: KeyboardEvent) => {
    if (mode !== "focus" || barOpen || commandOpen || event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
    if (event.key === " " || event.code === "Space") {
      if (target?.closest("button, a")) return;
      event.preventDefault();
      openBar("");
    } else if (event.key.length === 1) {
      event.preventDefault();
      openBar(event.key);
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => focusTyping(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  useEffect(() => { if (barOpen) bar.current?.focus(); }, [barOpen]);
  useEffect(() => { if (mode !== "focus") closeBar(); }, [mode]);

  // The microphone button follows the machine: off → acordado, dormindo → acordado, anything else → off.
  const toggleTalk = () => {
    if (voiceNow === "dormindo") input.current?.wakeByClick();
    else if (micMode) input.current?.turnOff();
    else input.current?.start(touchTalk || handsFree ? "hands-free" : "manual");
  };
  const talkLabel = touchTalk ? (micMode ? "Encerrar escuta" : inputState?.error ? "Tocar para tentar de novo" : "Tocar para falar")
    : !micMode || voiceNow === "dormindo" ? "Clique para falar" : "Desligar microfone";
  const talkDisabled = !micMode && !canListen;

  // ---------- Tela limpa: only in Focus; the voice state machine is untouched ----------
  const clean = cleanScreen && mode === "focus";
  const setClean = (on: boolean) => { setCleanScreen(on); writeCleanScreen(pageStorage(), on); if (!on) setRevealed(false); };
  const reveal = () => {
    setRevealed(true);
    clearTimeout(revealTimer.current);
    revealTimer.current = setTimeout(() => setRevealed(false), revealMs);
  };
  useEffect(() => { setCleanScreen(readCleanScreen(pageStorage())); return () => clearTimeout(revealTimer.current); }, []);
  const revealAtTop = useEffectEvent((event: MouseEvent) => { if (clean && event.clientY <= revealEdge) reveal(); });
  useEffect(() => {
    const move = (event: MouseEvent) => revealAtTop(event);
    window.addEventListener("mousemove", move);
    return () => window.removeEventListener("mousemove", move);
  }, []);
  useEffect(() => {
    const changed = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  const canFullscreen = typeof document !== "undefined" && !!document.fullscreenEnabled;
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  };
  // A tap on the core is "Clique para falar"; over a reply, it interrupts it.
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout>; fired: boolean } | null>(null);
  const tapCore = () => {
    if (longPress.current?.fired) return;
    if (playing) { input.current?.interrupt(); voice.current?.stop(undefined, "touched"); }
    else if (voiceNow === "dormindo") input.current?.wakeByClick();
    else if (!micMode && canListen) input.current?.start(touchTalk || handsFree ? "hands-free" : "manual");
  };
  // Only errors the user has to act on get a line, and it fades; the rest is the particles.
  const lastFailure = latestTurn?.failure ? { category: latestTurn.failure, text: failureText(latestTurn.failure, latestTurn.failureDetail) } : undefined;
  const alertText = actionAlert({ micDenied: inputState?.permission === "denied" && !!inputState.error, micError: inputState?.error ?? "",
    offline: waiting || (!system && !booting && !!error), failure: lastFailure });
  useEffect(() => {
    setCleanAlert(alertText);
    if (!alertText) return;
    const timer = setTimeout(() => setCleanAlert(""), alertMs);
    return () => clearTimeout(timer);
  }, [alertText]);
  // The reply as a caption only when it is not heard: the voice off, or the reply skipped, blocked or failed.
  const notHeard = !!voiceState && (voiceState.playback === "blocked" || (!!latestTurn && voiceState.skipped?.key === latestTurn.id) || !!voiceState.error);
  const captionWanted = !!latestReply && !activeTurnId && showCaption({ voiceEnabled: !!voiceState?.enabled, notHeard });
  useEffect(() => {
    if (!captionWanted || !latestReply) { if (!captionWanted) setCleanCaption(""); return; }
    setCleanCaption(captionText(latestReply));
    const timer = setTimeout(() => setCleanCaption(""), captionMs);
    return () => clearTimeout(timer);
  }, [captionWanted, latestReply, latestTurn?.id]);
  // A phone does not listen while VOID speaks: a touch on the screen (not on a control, not a scroll) stops the voice.
  const canTouchInterrupt = useEffectEvent(() => touchOnly && playing);
  const touchInterrupts = useEffectEvent(() => {
    input.current?.interrupt();
    voice.current?.stop(undefined, "touched");
  });
  useEffect(() => {
    let down: { x: number; y: number; at: number } | null = null;
    const pressed = (event: PointerEvent) => {
      const control = (event.target as Element | null)?.closest?.("button, a, input, textarea, select, label, summary, iframe, [role=dialog], .voice-debug");
      // Decided when the finger goes down: the same touch may start a reply the browser had blocked.
      down = event.isPrimary && !control && canTouchInterrupt() ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
    };
    const released = (event: PointerEvent) => {
      const from = down;
      down = null;
      if (from && event.isPrimary && Math.hypot(event.clientX - from.x, event.clientY - from.y) < 12 && event.timeStamp - from.at < 600) touchInterrupts();
    };
    window.addEventListener("pointerdown", pressed);
    window.addEventListener("pointerup", released);
    return () => { window.removeEventListener("pointerdown", pressed); window.removeEventListener("pointerup", released); };
  }, []);

  const submitSpeech = useEffectEvent((text: string) => { void sendMessage(text, "voice"); });
  const resumeHandsFree = useEffectEvent(() => {
    if (handsFree && microphoneSetup && canListen && !settingsOpen && !inputState?.error && !voiceTesting.current) {
      void input.current?.startAutomatically();
    }
  });

  useEffect(() => {
    // The voice plan's flags and its listening totals (Phase 1 telemetry).
    const flags = loadVoiceFlags();
    voiceTrace.enabled = voiceDebug || flags.metricas;
    if (voiceTrace.enabled) voiceTelemetry.start(flags.metricas);
    const controller = browserVoiceInput(setInputState, (text) => submitSpeech(text), () => {
      voicePreference(microphoneSetupKey, "granted");
      setMicrophoneSetup(true);
    }, {
      // Barge-in: lower the voice while checking, stop it only when the user really talks over it.
      duck: (on) => voice.current?.duck(on),
      stop: () => voice.current?.stop(undefined, "interrupted"),
      speaking: () => voice.current?.speaking() ?? [],
      duckable: () => voice.current?.duckable() ?? false,
      source: () => voice.current?.source(),
    });
    input.current = controller;
    controller.configureCalibration(loadCalibration()?.voz, saveCalibration);
    controller.configureFlags(flags);
    // Phase 4: the owner's voiceprint, read from this device only when the flag is on (nothing is downloaded for it).
    if (flags.vozDoDono) void loadOwnerPrint().then((print) => controller.configureOwner(print));
    const pause = voiceNumber("void:voice-pause", 2, 0.5, 4);
    // At least 5 minutes awake after "void": an older, shorter saved value goes back to the default.
    const idle = voiceNumber("void:voice-idle", 5, 5, 30);
    const preference = voicePreference(handsFreeKey);
    setHandsFree(preference !== "off");
    if (preference == null) voicePreference(handsFreeKey, "on");
    setMicrophoneSetup(voicePreference(microphoneSetupKey) === "granted");
    // The browser engine is the default when the local pack is missing; only an explicit "off" turns it off.
    const fallback = voicePreference(browserRecognitionKey) !== "off";
    setBrowserRecognition(fallback);
    controller.configureFallback(fallback);
    const browserEngine = voicePreference(recognitionEngineKey) === "browser";
    setPreferBrowserEngine(browserEngine);
    controller.configureEngine(browserEngine);
    const savedEffort = efforts.find((level) => level === voicePreference("void:effort"));
    if (savedEffort) setEffort(savedEffort);
    setVoicePause(pause); setVoiceIdle(idle);
    controller.configure({ pauseMs: pause * 1_000, idleMs: idle * 60_000 });
    const stop = () => controller.stopActive();
    const returned = () => setPageReturn((value) => value + 1);
    // Inside the PC app: the tray menu turns the listening on and off, and a broken recognizer is reported to it.
    const shell = desktopShell();
    const listen = (on: boolean) => {
      if (!on) { controller.turnOff("app"); return; }
      controller.allow();
      setInputState((state) => state && { ...state, error: "" });
      returned();
    };
    const command = (event: Event) => {
      const on = (event as CustomEvent<{ listening?: unknown }>).detail?.listening;
      if (typeof on === "boolean") listen(on);
    };
    if (shell) {
      controller.watch = new RecognizerWatch({ online: serverAnswers, resume: () => listen(true),
        report: (reason) => shell.report({ type: "recognition-failed", reason }) });
      if (!shell.listening) controller.turnOff("app");
      window.addEventListener(desktopEvent, command);
    }
    const visibility = () => { if (pageAway()) stop(); else returned(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", returned);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", returned);
      window.removeEventListener(desktopEvent, command);
      controller.dispose(); input.current = undefined;
    };
  }, []);

  useEffect(() => { input.current?.setProcessing(micBlocked); }, [micBlocked]);
  // The machine's pensando: VOID working on a turn, typed or spoken.
  const working = !!(activeTurnId || optimisticTurn);
  useEffect(() => { input.current?.setWorking(working); }, [working]);

  useEffect(() => { if (settingsOpen) input.current?.stopActive(); }, [settingsOpen]);
  useEffect(() => { resumeHandsFree(); }, [handsFree, microphoneSetup, canListen, settingsOpen, sessionId, pageReturn]);

  useEffect(() => {
    const controller = browserVoice((next) => {
      input.current?.setPlayback(next.playback === "speaking" || next.playback === "pending", next.playback === "speaking");
      setVoiceState(next);
    }, voicePreference("void:voice-enabled") !== "off",
      voicePreference("void:voice-provider") === "local");
    controller?.configure({
      voiceURI: voicePreference("void:voice-uri") ?? "",
      volume: voiceNumber("void:voice-volume", 1, 0, 1),
      rate: voiceNumber("void:voice-rate", 1, 0.75, 1.5),
    });
    voice.current = controller;
    // A reply the browser refused to autoplay plays on the first click or key anywhere, inside that gesture.
    const unlock = () => voice.current?.unlock();
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
    return () => {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      controller?.dispose(); voice.current = undefined;
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    void request<Session[]>("/api/sessions").then((list) => {
      if (ignore) return;
      setSessions(list);
      const previous = localStorage.getItem("void:session");
      if (previous && list.some(({ id }) => id === previous)) setSessionId(previous);
      setError("");
    }).catch((failure) => { if (!ignore) setError(report(failure)); }).finally(() => { if (!ignore) setBooting(false); });
    return () => { ignore = true; };
  }, [reload]);

  useEffect(() => {
    let ignore = false;
    void request<SystemInfo>("/api/system?effort=" + effort).then((info) => {
      if (!ignore) {
        setSystem(info);
        voice.current?.setRemoteStatus(info.voice);
        if (info.listening) input.current?.configureListening(info.listening);
        // VOID_DEBUG_VOICE=1: every speak decision (yes/no, provider, reason) in this browser's console. Nothing is sent.
        voice.current?.setDebug(info.listening?.debug ? (line) => console.debug("[voz] " + line) : undefined);
      }
    }).catch((failure) => {
      if (!ignore) { setSystem(null); setError(report(failure)); }
    });
    return () => { ignore = true; };
  }, [effort, reload]);

  useEffect(() => {
    if (!sessionId) return;
    voice.current?.selectSession(sessionId);
    localStorage.setItem("void:session", sessionId);
    // A serverless host ends the stream before its function is cut ("bye": reopen at once) and when nothing is running
    // ("idle": reopen when something happens). Every event is the whole snapshot, so nothing is lost in between.
    let events: EventSource | null = null;
    let open = true;
    let lastId = "";
    let wokenAt = 0;
    const connect = () => {
      const source = new EventSource(sessionPath(sessionId) + "/events");
      events = source;
      source.addEventListener("snapshot", (event: MessageEvent<string>) => {
        if (!open) return;
        setConnection("online");
        if (lastId === event.lastEventId) return;
        const next = JSON.parse(event.data) as Snapshot;
        if (next.sessionId !== sessionId) return;
        lastId = event.lastEventId;
        const pending = pendingUi.current;
        if (pending?.sessionId === sessionId && isUiEvent(next.ui) && next.ui.turnId === pending.turnId) {
          pendingUi.current = null;
          receiveUiAction(next.ui.action);
        }
        setSnapshot(next);
        voice.current?.observe(next);
        const first = next.turns.find((turn) => !turn.ui);
        if (first) setSessions((previous) => previous.map((session) => session.id === sessionId
          ? { ...session, title: first.request.replace(/\s+/g, " ").slice(0, 72) } : session));
      });
      source.addEventListener("bye", () => { source.close(); if (open) connect(); });
      source.addEventListener("idle", () => {
        source.close();
        if (events === source) events = null;
        // Something was sent while this stream was already closing.
        if (open && !events && Date.now() - wokenAt < 5_000) connect();
      });
      source.onerror = () => {
        if (!open) return;
        setConnection("reconnecting");
        // An event stream does not say why it was refused: a session that ended shows up here.
        void api("/api/auth/session", { cache: "no-store" }).catch(() => {});
      };
    };
    const wake = () => { wokenAt = Date.now(); if (open && !events && !pageAway()) connect(); };
    const woken = [wakeEvent, "focus", "online"];
    for (const name of woken) window.addEventListener(name, wake);
    document.addEventListener("visibilitychange", wake);
    connect();
    return () => {
      open = false;
      events?.close();
      for (const name of woken) window.removeEventListener(name, wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [sessionId, reload]);

  useEffect(() => {
    if (follow.current && scrollRegion.current) scrollRegion.current.scrollTop = scrollRegion.current.scrollHeight;
  }, [current, optimisticTurn, mode]);

  const receiveUiAction = useEffectEvent((action: UiAction) => {
    // The model ended the conversation: once the farewell is spoken, VOID waits for its name again. Not a layout change.
    if (action.type === "voice_sleep") { input.current?.sleepAfterReply(); return; }
    applyLayout(action);
  });

  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (isCleanShortcut(event) && !event.defaultPrevented) {
      event.preventDefault();
      setClean(!cleanScreen);
    } else if (mode === "focus" && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      setCommandOpen(true);
      composer.current?.focus();
    } else if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) {
      if (commandOpen) {
        setCommandOpen(false);
        focusTrigger.current?.focus();
      } else if (panel) closePanel(panel);
      else if (clean) reveal();
      else return;
      event.preventDefault();
    }
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handlePreviewEscape = useEffectEvent((event: MessageEvent) => {
    if (panel === "generated" && event.origin === "null" && event.source === previewFrame.current?.contentWindow &&
        event.data === "void-preview-escape") closePanel("generated");
  });

  useEffect(() => {
    const receive = (event: MessageEvent) => handlePreviewEscape(event);
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  useEffect(() => {
    if (commandOpen) composer.current?.focus();
  }, [commandOpen]);

  // The docked orb never covers the focus: a control that takes the focus under it scrolls into the clear. (Windows are
  // above the orb, and on a phone the orb sits in the top strip.)
  useEffect(() => {
    if (mode === "focus") return;
    const clear = (event: FocusEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const orb = document.querySelector<HTMLElement>('.void-core[data-docked="true"]');
      if (!target || !orb || orb.contains(target) || target.closest("[role=dialog]")) return;
      const a = target.getBoundingClientRect(), b = orb.getBoundingClientRect();
      if (a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom) target.scrollIntoView({ block: "center" });
    };
    document.addEventListener("focusin", clear);
    return () => document.removeEventListener("focusin", clear);
  }, [mode]);

  function selectSession(id: string, preserveMic = false) {
    if (id === sessionId) {
      applyLayout({ type: "close_panel", panel: "sessions" });
      return;
    }
    if (!preserveMic) input.current?.stopActive();
    voice.current?.selectSession(id);
    setSessionId(id); setSnapshot(null); setSelected(""); setConnection("connecting");
    pendingUi.current = null;
    setLayout((currentLayout) => ({ ...initialLayout, mode: currentLayout.mode }));
    setError(""); setDraft(""); follow.current = true;
  }

  async function createSession(preserveMic = false) {
    const result = await request<Session>("/api/sessions", {});
    setSessions((list) => [result, ...list]); selectSession(result.id, preserveMic);
    return result.id;
  }

  async function newSession() {
    if (dispatching.current) return;
    dispatching.current = true; setBusy(true);
    try { await createSession(); composer.current?.focus(); }
    catch (failure) { setError(report(failure)); }
    finally { dispatching.current = false; setBusy(false); }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    void sendMessage(draft.trim(), "text");
  }

  /** A button or form of a generated display, after a real click (runtime-panels checks the gesture): text goes to VOID as the person's message. */
  function runDisplayAction(action: DisplayAction) {
    if (action.name === "abrir_painel") openPanel(action.panel);
    else void sendMessage(action.text, "text");
  }

  async function signOut() {
    try { await onSignOut?.(); } catch (failure) { setError(report(failure)); }
  }

  async function sendMessage(message: string, source: "text" | "voice") {
    if (!message || dispatching.current || (source === "voice" ? micBlocked : textBlocked)) return;
    input.current?.setProcessing(true);
    dispatching.current = true; setBusy(true); setError("");
    try {
      const target = sessionId || await createSession(source === "voice");
      const prior = retry.current;
      const payload = prior?.sessionId === target && prior.message === message && prior.effort === effort
        ? prior : { sessionId: target, id: crypto.randomUUID(), message, effort, source };
      retry.current = payload;
      pendingUi.current = { sessionId: target, turnId: payload.id };
      voice.current?.expectReply(target, payload.id);
      setOptimistic({ sessionId: target, id: payload.id, text: message });
      follow.current = true;
      // With automatic reading on, the reply is written to be heard (short sentences, no lists).
      const spoken = payload.source === "text" && !!voiceState?.enabled && voiceState.volume > 0;
      await request(sessionPath(target) + "/messages", { id: payload.id, message, effort,
        ...(payload.source === "voice" ? { source: "voice" } : {}), ...(spoken ? { spoken: true } : {}) });
      if (source === "text") {
        setDraft("");
        if (mode === "focus") setCommandOpen(false);
      }
      retry.current = null;
    } catch (failure) {
      setOptimistic(null);
      setDraft((currentDraft) => source === "text" || !currentDraft.trim() ? message : currentDraft);
      setError(report(failure));
      input.current?.setProcessing(false);
    } finally { dispatching.current = false; setBusy(false); }
  }

  async function act(action: ActionName, run: Execution, extension?: Extension) {
    if (dispatching.current || waiting) return;
    if (action === "cancel" && !window.confirm("Encerrar esta execução? A conversa e os resultados disponíveis serão preservados.")) return;
    dispatching.current = true; setBusy(true); setError("");
    try { await request(sessionPath(sessionId) + "/executions/" + run.id + "/action", { action, revision: run.revision, extension }); }
    catch (failure) { setError(report(failure)); }
    finally { dispatching.current = false; setBusy(false); }
  }

  async function stop(turnId?: string) {
    voice.current?.stop(turnId);
    if (!turnId || dispatching.current) return;
    dispatching.current = true; setBusy(true); setError("");
    try { await request(sessionPath(sessionId) + "/messages/" + turnId + "/cancel", {}); }
    catch (failure) { setError(report(failure)); }
    finally { dispatching.current = false; setBusy(false); }
  }

  function applyLayout(action: UiAction) {
    setLayout((previous) => applyUiAction(previous, action));
    if (action.type === "open_panel" || action.type === "update_panel" || action.type === "open_component") {
      setCommandOpen(false);
    }
    if (action.type === "switch_mode" || action.type === "reset_layout") {
      setCommandOpen(false);
    }
  }

  const openPanel = (panel: PanelId) => {
    if (panel === "settings") setSettingsTab("voz");
    applyLayout({ type: "open_panel", panel });
  };
  useEffect(() => {
    if (panel !== "settings") return;
    let current = true;
    void voiceEnvironment().then((value) => { if (current) setEnvironment(value); });
    return () => { current = false; };
  }, [panel, inputState?.permission, inputState?.phase]);
  const [researchFocus, setResearchFocus] = useState<string | null>(null);
  const openNote = (id: string) => { setResearchFocus(id); openPanel("research"); };
  function chooseEngine(browser: boolean) {
    setPreferBrowserEngine(browser);
    voicePreference(recognitionEngineKey, browser ? "browser" : "local");
    input.current?.configureEngine(browser);
  }

  /** Closes a window from inside it (its close button, Esc): the window gives the focus back to whatever opened it. */
  function dismissPanel(panel: PanelId) {
    applyLayout({ type: "close_panel", panel });
  }

  function closePanel(panel: PanelId) {
    applyLayout({ type: "close_panel", panel });
    (focusTrigger.current ?? composer.current)?.focus({ preventScroll: true });
  }

  const sessionList = <>
      <button className="new-session button" onClick={() => void newSession()} disabled={busy || booting}><Icon name="plus"/> Nova sessão</button>
      <div className="session-section"><p className="kicker"><span>Arquivo de sessões</span><span>{String(sessions.length).padStart(2, "0")}</span></p>
        <nav>{sessions.map((item) => <button key={item.id} className="session" aria-current={sessionId === item.id ? "page" : undefined}
          onClick={() => selectSession(item.id)} disabled={busy} title={item.title}><Icon name="message"/><span>{item.title}</span></button>)}</nav>
        {!sessions.length && <p className="muted session-empty">{booting ? "Carregando sessões…" : "Sua próxima conversa começa aqui."}</p>}
      </div>
  </>;

  const operations = <Workspace snapshot={current} execution={execution} select={setSelected}
    system={system} busy={busy || waiting} act={act}/>;

  const engineName = engineInUse === "local" ? "reconhecimento no aparelho" : engineInUse === "browser" ? "serviço do navegador" : "nenhum";
  const packName = inputState?.status === "available" ? "instalado" : inputState?.status === "downloadable" ? "baixável"
    : inputState?.status === "downloading" ? "baixando" : inputState?.status === "checking" ? "verificando" : "indisponível";
  function eraseOwner() {
    const next = { ...loadVoiceFlags(), vozDoDono: false, filtroDono: false };
    saveVoiceFlags(next);
    setVoiceFlags(next);
    input.current?.configureFlags(next);
    window.dispatchEvent(new Event(voiceFlagsEvent));
  }
  // The voiceprint shared between devices: an erasure on another one reaches this copy, whatever the flag says.
  useEffect(() => watchOwnerPrint((print) => input.current?.configureOwner(print), eraseOwner), []);
  // Phase 4: the owner's voice (consent, enrolment, "Apagar minha voz"). Always in sight; the flag stays off until a
  // voice is enrolled here. On a phone in turn mode VOID gets no audio of the speech: only the notice and the account.
  const ownerVoice = <OwnerVoice available={!touchOnly} on={voiceFlags.vozDoDono} ecoTotal={voiceFlags.ecoTotal}
    onBusy={(busy) => {
      voiceTesting.current = busy;
      if (busy) input.current?.stop();
    }}
    onPrint={(print) => {
      if (print && !loadVoiceFlags().vozDoDono) changeFlags({ ...loadVoiceFlags(), vozDoDono: true });
      input.current?.configureOwner(print);
    }}
    filter={voiceFlags.filtroDono} onFilter={(on) => changeFlags({ ...loadVoiceFlags(), ...(on ? { vozDoDono: true } : {}), filtroDono: on })}
    onErased={eraseOwner}/>;
  // The same switches in the ?debug=voz panel and here: each one follows the other.
  const changeFlags = (flags: VoiceFlags) => {
    saveVoiceFlags(flags);
    setVoiceFlags(flags);
    input.current?.configureFlags(flags);
    if (flags.vozDoDono) void loadOwnerPrint().then((print) => input.current?.configureOwner(print));
    voiceTelemetry.start(flags.metricas);
    window.dispatchEvent(new Event(voiceFlagsEvent));
  };
  /** The voice diagnosis, without loading the page again: the conversation stays. The address follows, as the PC app's
   * tray reads it and a reload keeps the panel. */
  function showVoiceDebug(on: boolean) {
    voiceTrace.enabled = on || voiceFlags.metricas;
    if (on) voiceTelemetry.start(voiceFlags.metricas);
    setVoiceDebug(on);
    const url = new URL(window.location.href);
    if (on) url.searchParams.set("debug", "voz"); else url.searchParams.delete("debug");
    window.history.replaceState(window.history.state, "", url);
  }
  // Painel de controle (docs/design/linguagem-visual.md): plain words only. Environment variables, codes and diagnosis
  // live in Avançado, folded.
  const voiceTab = <HudStack gap={5}>
    <HudStack gap={4}>
      <h3 className="hud-label hud-muted">Entrada</h3>
      <HudSwitch label="Mãos livres" checked={handsFree} onChange={(enabled) => {
        setHandsFree(enabled);
        voicePreference(handsFreeKey, enabled ? "on" : "off");
        if (!enabled) input.current?.stop();
      }} description="Diga “VOID” para começar, sozinho ou depois de um cumprimento (“ei, VOID”). Na primeira vez, toque no núcleo e permita o microfone."/>
      {touchTalk && <p className="hud-text hud-muted">Neste aparelho, toque em “Tocar para falar” e fale: o toque já acorda o VOID. A conversa segue sem novo toque enquanto você fala com ele. Enquanto o VOID fala ele não escuta; toque na tela para interromper.</p>}
      <HudSelect label="Como o VOID te escuta" value={preferBrowserEngine ? "browser" : "local"} disabled={!inputState?.browserSupported || !!captureIssue}
        onChange={(value) => chooseEngine(value === "browser")} options={[
          { value: "local", label: "No próprio aparelho (pt-BR)" },
          { value: "browser", label: "Pelo serviço do navegador (envia o áudio)" },
        ]}/>
      <HudSwitch label="Usar o serviço do navegador quando o aparelho não reconhecer" checked={browserRecognition}
        disabled={!inputState?.browserSupported || !!captureIssue} onChange={(enabled) => {
          setBrowserRecognition(enabled);
          voicePreference(browserRecognitionKey, enabled ? "on" : "off");
          input.current?.configureFallback(enabled);
        }} description="Ligado por padrão: celulares e muitos computadores não reconhecem português sozinhos. Nesse modo o áudio vai ao serviço do navegador (Google no Chrome, Apple no Safari), inclusive enquanto ele espera o “VOID”."/>
      <HudSlider label="Silêncio que encerra a frase" min={0.5} max={4} step={0.5} value={voicePause}
        format={(value) => value.toLocaleString("pt-BR") + " s"} onChange={(value) => {
          setVoicePause(value); voicePreference("void:voice-pause", String(value));
          input.current?.configure({ pauseMs: value * 1_000, idleMs: voiceIdle * 60_000 });
        }}/>
      <HudSlider label="Dormir depois de" min={5} max={30} step={1} value={voiceIdle} format={(value) => value + " min"} onChange={(value) => {
        setVoiceIdle(value); voicePreference("void:voice-idle", String(value));
        input.current?.configure({ pauseMs: voicePause * 1_000, idleMs: value * 60_000 });
      }}/>
      <HudDisclosure summary="Ajustes da escuta">
        <HudStack gap={3}>
          {touchTalk && <p className="hud-text hud-muted">Neste celular o reconhecimento de fala fica com o microfone só para ele, então o VOID não recebe o som e estes ajustes não têm efeito.</p>}
          {(Object.keys(listeningSwitches) as (keyof typeof listeningSwitches)[]).map((key) => <HudSwitch key={key} label={listeningSwitches[key][0]}
            description={listeningSwitches[key][1]} checked={voiceFlags[key]} onChange={(on) => changeFlags({ ...loadVoiceFlags(), [key]: on })}/>)}
        </HudStack>
      </HudDisclosure>
      {captureIssue && <p className="hud-text" role="status">{captureIssue}</p>}
      {!localReady && <p className="hud-text hud-muted" role="status">{packLabel}</p>}
      {!localReady && inputState?.status !== "checking" && !captureIssue && <div>
        <HudButton variant="secondary" onClick={() => input.current?.install()}>
          {inputState?.status === "downloadable" ? "Instalar reconhecimento pt-BR" : "Verificar reconhecimento pt-BR"}
        </HudButton></div>}
      {inputState?.packError && <p className="hud-text" role="status">{inputState.packError}</p>}
      {inputState?.error && <p className="hud-text" role="status">{inputState.error}</p>}
      {environment?.advice && <p className="hud-text" role="status">{environment.advice}</p>}
    </HudStack>
    <HudStack gap={4}>
      <h3 className="hud-label hud-muted">Voz do dono</h3>
      {ownerVoice}
    </HudStack>
    <HudStack gap={4}>
      <h3 className="hud-label hud-muted">Saída</h3>
      {voiceState ? <>
        <HudSwitch label="Ativar voz" checked={voiceState.enabled} onChange={(enabled) => {
          voice.current?.configure({ enabled });
          voicePreference("void:voice-enabled", enabled ? "on" : "off");
        }} description="O VOID lê as respostas em voz alta."/>
        {voiceState.enabled && <>
          <HudSelect label="Provedor de voz" value={voiceState.provider} onChange={(value) => {
            const provider = value === "local" ? "local" : "elevenlabs";
            voice.current?.configure({ provider });
            voicePreference("void:voice-provider", provider);
          }} options={[
            { value: "elevenlabs", label: "Voz na nuvem (ElevenLabs, pode consumir créditos)", disabled: !voiceState.remoteSupported },
            { value: "local", label: "Voz do sistema", disabled: !voiceState.localSupported },
          ]}/>
          <HudSelect label="Voz do sistema" value={voiceState.voiceURI} disabled={!voiceState.voices.length} onChange={(voiceURI) => {
            voice.current?.configure({ voiceURI });
            voicePreference("void:voice-uri", voiceURI);
          }} options={[{ value: "", label: "Automática (pt-BR)" }, ...voiceState.voices.map((item) => ({ value: item.voiceURI, label: item.name }))]}/>
          <HudSlider label="Volume" min={0} max={1} step={0.1} value={voiceState.volume} format={(value) => Math.round(value * 100) + "%"}
            onChange={(volume) => { voice.current?.configure({ volume }); voicePreference("void:voice-volume", String(volume)); }}/>
          <HudSlider label="Velocidade" min={0.75} max={1.5} step={0.05} value={voiceState.rate} format={(value) => value.toLocaleString("pt-BR") + "×"}
            onChange={(rate) => { voice.current?.configure({ rate }); voicePreference("void:voice-rate", String(rate)); }}/>
          <div><HudButton variant="secondary" disabled={playing || voiceState.volume === 0 || (voiceState.provider === "local" && !voiceState.voices.length)}
            onClick={() => voice.current?.preview()}>Ouvir exemplo</HudButton></div>
          <p className="hud-text hud-muted">A voz lê versões, datas, valores e siglas por extenso e pode começar pela primeira frase enquanto o resto ainda está sendo escrito.</p>
          {(voiceState.error || voiceState.remoteIssue) && <p className="hud-text" role="status">
            {[voiceState.error, voiceState.remoteIssue].filter(Boolean).join(" ")}
          </p>}
        </>}
      </> : <p className="hud-text hud-muted">Voz indisponível neste navegador.</p>}
    </HudStack>
  </HudStack>;

  const appearanceTab = <HudStack gap={5}>
    {bubble !== undefined && <HudSwitch label="Mostrar bolinha flutuante" checked={bubble} onChange={(on) => {
      setBubble(on); desktopShell()?.report({ type: "bubble", on });
    }} description="O VOID pequeno, por cima das outras janelas, aparece ao abrir o app. Vale só para este PC."/>}
    <HudSwitch label="Tela limpa (só o núcleo)" checked={cleanScreen} onChange={setClean}
      description={`No Foco, só o núcleo fica na tela. Clique ou toque nele para falar; espaço abre a barra de texto. Os controles aparecem por alguns segundos ao levar o mouse ao topo, com Esc ou com um toque longo no núcleo. Atalho: ${cleanShortcutLabel}. Vale só para este aparelho.`}/>
    {canFullscreen && <div><HudButton variant="secondary" onClick={toggleFullscreen}>{fullscreen ? "Sair da tela cheia" : "Tela cheia"}</HudButton></div>}
    <Choice label="Visual do núcleo" hint="2D é o padrão; 3D mostra a poeira em profundidade.">
      <HudSegmented label="Visual do núcleo" value={coreDim} onChange={(value) => { setCoreDim(value); voicePreference(coreDimKey, value); }}
        options={[{ value: "2d", label: "2D" }, { value: "3d", label: "3D" }]}/>
    </Choice>
    <Choice label="Efeitos" hint={effectHints[effects]}>
      <HudSegmented label="Efeitos" value={effects} onChange={(value) => { setEffects(value); applyEffects(value); voicePreference(effectsKey, value); }}
        options={[{ value: "full", label: "Completo" }, { value: "reduced", label: "Reduzido" }, { value: "still", label: "Parado" }]}/>
    </Choice>
    <HudSwitch label="Sons de acordar e dormir" checked={coreSound} onChange={(enabled) => {
      setCoreSound(enabled); voicePreference(coreSoundKey, enabled ? "on" : "off");
    }} description="Um som curto quando o VOID acorda e quando volta a dormir."/>
    <HudSwitch label="Sons de interface" checked={uiSounds} onChange={(enabled) => {
      setUiSounds(enabled); voicePreference(uiSoundsKey, enabled ? "on" : "off");
    }} description="Três sons curtos: ao abrir um painel, quando o VOID precisa de uma decisão sua e quando algo falha. Nunca ao passar o mouse."/>
  </HudStack>;

  const answersTab = <HudStack gap={4}>
    <HudSelect label="Profundidade das respostas" value={effort} hint={effortHints[effort]} onChange={(value) => {
      const next = efforts.find((level) => level === value);
      if (next) { setEffort(next); voicePreference("void:effort", next); }
    }} options={efforts.map((level) => ({ value: level, label: effortLabels[level] }))}/>
  </HudStack>;

  const advancedTab = <HudStack gap={4}>
    <p className="hud-text hud-muted">Detalhes técnicos para quando algo não funciona. Nada aqui precisa ser mudado no uso normal.</p>
    <SpotifySwitch/>
    <StrongConversation/>
    <PhonePairing/>
    <HudDisclosure summary="Diagnóstico da escuta">
      <HudStack gap={3}>
        {inputState && <p className="hud-text">Último estado da permissão do microfone · {({ granted: "permitido", denied: "recusado", prompt: "aguarda confirmação", unknown: "desconhecido" })[inputState.permission]}.
          {inputState.code && <> Diagnóstico · {inputState.code}.</>}</p>}
        {inputState && <dl className="hud-facts" aria-label="Diagnóstico da escuta">
          <div><dt>Estado da escuta</dt><dd>{micLabels[micPhase]}</dd></div>
          <div><dt>Motor em uso</dt><dd>{engineName}</dd></div>
          <div><dt>Interromper o VOID falando</dt><dd>{touchTalk ? "com um toque na tela" : system?.listening?.bargeIn === false ? "desligado (VOID_BARGE_IN=off)" : "ligado no modo mãos livres"}</dd></div>
          <div><dt>Última frase reconhecida</dt><dd>{inputState.heard || "nenhuma ainda"}</dd></div>
          {inputState.failure && inputState.failure !== inputState.error && <div><dt>Último motivo de falha</dt><dd>{inputState.failure}</dd></div>}
          {system?.listening?.debug && <div><dt>Depuração</dt><dd>VOID_DEBUG_VOICE=1 · o console deste navegador mostra o texto reconhecido, as alternativas e a decisão do wake.</dd></div>}
        </dl>}
        <dl className="hud-facts" aria-label="Diagnóstico de voz do navegador">
          <div><dt>Contexto seguro (HTTPS ou localhost)</dt><dd>{environment ? (environment.secure ? "sim" : "não") : "…"}</dd></div>
          <div><dt>Permissão do microfone</dt><dd>{environment ? ({ granted: "permitida", denied: "recusada", prompt: "aguarda confirmação", unknown: "desconhecida" })[environment.permission] : "…"}</dd></div>
          <div><dt>Política da página</dt><dd>microfone {environment?.policy.microphone ?? "…"}; fala no aparelho {environment?.policy.onDeviceSpeech ?? "…"}</dd></div>
          <div><dt>Motor</dt><dd>{engineName}; pacote pt-BR {packName}</dd></div>
          <div><dt>Último erro</dt><dd>{inputState?.code ? inputState.code.split(" · ").pop() : inputState?.failure ? "sem código" : "nenhum"}</dd></div>
          <div><dt>Navegador</dt><dd>{environment ? environment.browser.name + " em " + environment.browser.platform : "…"}{environment?.browser.embedded ? " · EMBUTIDO em " + environment.browser.embedded : ""}</dd></div>
        </dl>
        {profile && <>
          <p className="hud-text">Perfil deste aparelho · {profile.name}. {profile.interaction}; para interromper: {profile.bargeIn}.</p>
          <ol className="hud-text" aria-label="Formas de reconhecer a fala, em ordem">{profile.steps.map((step) => <li key={step.kind}>{describeStep(step, profile.active)}</li>)}</ol>
        </>}
        <p className="hud-text hud-muted">Para ver cada evento do microfone e testar a escuta. Fica só nesta página; nada é enviado.</p>
        <div><HudButton variant="secondary" aria-expanded={voiceDebug} disabled={voiceTestRunning} onClick={() => showVoiceDebug(!voiceDebug)}>
          {voiceDebug ? "Fechar o diagnóstico da voz" : "Abrir o diagnóstico da voz"}</HudButton></div>
      </HudStack>
    </HudDisclosure>
    <HudDisclosure summary="Uso e limites">
      <p className="hud-text">Quando a chave do OpenRouter não informa um limite, o saldo do mês usa o teto de VOID_MONTHLY_CREDIT_USD no servidor.</p>
    </HudDisclosure>
    <HudDisclosure summary="Voz de saída">
      <HudStack gap={2}>
        <p className="hud-text">A ElevenLabs só fala com VOID_ELEVENLABS_TTS=1, ELEVENLABS_API_KEY e ELEVENLABS_VOICE_ID no servidor. Sem isso, a voz do sistema responde.</p>
        <p className="hud-text">O modelo vem de ELEVENLABS_MODEL_ID: flash (padrão, começa mais rápido) ou multilingual (mais natural, mais lento).</p>
      </HudStack>
    </HudDisclosure>
  </HudStack>;

  const feedback = (error || system?.issue || waiting) && <div className="feedback" role={error || system?.issue ? "alert" : "status"}>
    <span>{error || system?.issue || "Conexão interrompida. O servidor pode continuar a execução."}</span>
    {(error || waiting) && <button className="button" onClick={() => { setError(""); setReload((value) => value + 1); }}>Reconectar</button>}
      </div>;
  // A reply that was not heard says why, next to a way to hear it. Never silence without an explanation.
  // Which voice spoke the last reply, discreetly, and why it was the system voice when ElevenLabs was the choice.
  const spokenBy = voiceState?.spokenBy;
  const voiceSource = spokenBy && <span className="voice-source" aria-live="off">
    {spokenBy.provider === "elevenlabs" ? "Voz: ElevenLabs" : "Voz: Sistema" + (spokenBy.reason ? " · " + spokenBy.reason : "")}
  </span>;
  const voiceSkipNotice = voiceState?.skipped && <span className="voice-skip">
    <span role="status">{voiceState.skipped.reason}</span>
    <button type="button" className="button" onClick={() => voice.current?.replay()}>Reproduzir</button>
  </span>;
  const commandForm = <>
    <form className="composer" onSubmit={send}>
      <label htmlFor="composer" className="sr-only">Mensagem para o VOID</label>
      <p id="composer-hint" className="sr-only">Enter envia; Shift e Enter quebram a linha.</p>
      <textarea ref={composer} id="composer" maxLength={16_000} rows={1} value={draft} placeholder="Envie uma instrução ao VOID…"
        aria-describedby="composer-hint"
        onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.currentTarget.form?.requestSubmit();
          }
        }}/>
      <div className="composer-actions">
        {touchTalk ? <button type="button" className="button" disabled={talkDisabled} onClick={toggleTalk}>{talkLabel}</button>
          : <button type="button" className="button" disabled={!micMode && !canListen}
          onClick={() => voiceNow === "dormindo" ? input.current?.wakeByClick() : micMode ? input.current?.turnOff() : input.current?.start("manual")}>
          {micMode === "manual" ? "Cancelar gravação" : micMode && voiceNow !== "dormindo" ? "Desligar microfone" : "Clique para falar"}
        </button>}
        {!touchTalk && voiceNow === "dormindo" && <button type="button" className="button" onClick={() => input.current?.turnOff()}>Desligar microfone</button>}
        {(activeTurnId || playing || audioBlocked) && <button type="button" className="button" disabled={busy && !playing && !audioBlocked}
          onClick={() => void stop(activeTurnId)}>Parar</button>}
        <button className="send" aria-label="Enviar mensagem" disabled={!draft.trim() || textBlocked}><Icon name="arrow" size={21}/></button>
      </div>
    </form>
    <div className="voice-indicator">
      <span role="status">{[micStatus, engineStatus, audioStatus].filter(Boolean).join(" · ")}</span>
      {awakeLabel && <span className="voice-awake" aria-live="off">{awakeLabel}</span>}
      {voiceNotice && voiceNotice !== micStatus && <span className="voice-notice" role="status">{voiceNotice}</span>}
      {inputState?.calibrating && <span className="voice-calibrating">Calibrando</span>}
      {inputState?.partial && (micPhase === "listening" || micPhase === "wake" || micPhase === "transcribing") &&
        <span className="voice-partial" aria-live="off">“{inputState.partial}”</span>}
      {voiceState?.skipped && voiceSkipNotice}
      {voiceSource}
      {inputState?.engine === "browser" && <span className="voice-privacy" aria-live="off">
        <button type="button" className="button" onClick={() => {
          setBrowserRecognition(false); voicePreference(browserRecognitionKey, "off"); input.current?.configureFallback(false);
        }}>Desligar</button>
        {" "}O áudio é reconhecido pelo serviço do navegador.
      </span>}
      {inputState?.suggestBrowser && <>
        <span role="status">{localMissesMessage}</span>
        <button type="button" className="button" onClick={() => chooseEngine(true)}>Usar o serviço do navegador</button>
        <button type="button" className="button" onClick={() => input.current?.dismissSuggestion()}>Agora não</button>
      </>}
      {/* One action under the composer at rest (phase 5): starting the microphone wins over the audio details. A failure
          keeps both, because it needs a way to look into it as much as a way to try again. */}
      {startAction && <button type="button" className="voice-action" disabled={!micIdle} onClick={() => input.current?.start("hands-free")}>
        {touchOnly ? "Tocar para falar" : firstSetup ? "Permitir microfone" : "Retomar escuta"}
      </button>}
      {((voiceIssue && !(startAction && firstSetup)) || (!micReady && !startAction)) && <button type="button" className="voice-action" onClick={() => openPanel("settings")}>
        {voiceIssue || captureIssue ? "Detalhes de áudio" : "Configurar microfone"}
      </button>}
    </div>
  </>;

  const generated = panel === "generated" ? layout.generated : null;
  const component = generated?.component;
  // The Control Panel is one window with nine tabs: each panel id opens its tab (voice intents keep working), and a tab
  // change moves the layout to that panel without remounting the window. Over the Focus it is a side sheet, so the core
  // stays in view beside it.
  const controlPanel = panel !== null && panel in panelTabs;
  const controlTab = panel === "settings" ? settingsTab : panel ? panelTabs[panel as ControlPanelId] : "voz";
  const chooseTab = (tab: string) => {
    const target = tabPanels[tab as ControlTab];
    if (!target) return;
    if (target === "settings") setSettingsTab(tab as ControlTab);
    if (target !== panel) applyLayout({ type: "open_panel", panel: target });
  };
  const windows = panel && (controlPanel
    ? <HudWindow key="control-panel" title="Painel de controle" width={600} sheet={mode === "focus"} onClose={() => dismissPanel(panel)}>
      <HudTabs label="Painel de controle" value={controlTab} onChange={chooseTab} tabs={[
        { id: "voz", label: "Voz", content: voiceTab },
        { id: "secretario", label: "Secretário", content: <SecretaryPanel onChange={() => void secretary.sync()}/> },
        { id: "aparencia", label: "Aparência", content: appearanceTab },
        { id: "respostas", label: "Respostas", content: answersTab },
        { id: "uso", label: "Uso", content: <ProviderPanel/> },
        { id: "memoria", label: "Memória", content: <MemoryPanel/> },
        { id: "pesquisas", label: "Pesquisas", content: <ResearchPanel focus={researchFocus} onResearchAgain={(query) => {
          closePanel("research");
          void sendMessage("pesquisa de novo: " + query, "text");
        }}/> },
        { id: "seguranca", label: "Segurança", content: <SecurityPanel onDevices={() => chooseTab("avancado")}/> },
        { id: "avancado", label: "Avançado", content: advancedTab },
      ]}/>
    </HudWindow>
    : <HudWindow key={panel} title={generated ? generated.title : panelRegistry[panel]} width={panel === "operations" ? 870 : 660}
      onClose={() => dismissPanel(panel)}>
      {panel === "sessions" && <div className="session-panel">{sessionList}</div>}
      {panel === "operations" && operations}
      {panel === "display" && <DynamicDisplay schema={layout.display} onAction={runDisplayAction}/>}
      {generated && component && sessionId && <iframe
        // A new version reloads the frame; bringing the window back does not (it would lose what was typed in it).
        key={component.id + ":" + component.version}
        ref={previewFrame} title={"Prévia · " + generated.title} className="component-preview"
        sandbox="allow-scripts" referrerPolicy="no-referrer"
        src={`/api/sessions/${sessionId}/components/${component.id}/${component.version}`}/>}
    </HudWindow>);

  const core = <>{voiceDebug && <VoiceDebug onClose={() => showVoiceDebug(false)} able={capabilities} idle={!playing} state={voiceNow} owner={ownerVoice}
    calibrations={inputState?.calibrations ?? []} calibrating={!!inputState?.calibrating} onFlags={changeFlags} onTest={(running) => {
    // The test needs the microphone for itself: VOID's own capture goes off and does not come back by itself.
    voiceTesting.current = running;
    setVoiceTestRunning(running);
    if (running) input.current?.stop();
  }}/>}<VoidCore key="void-core" mode={coreMode} tone={coreTone} dim={coreDim} docked={mode !== "focus"} level={coreLevel}
    sound={coreSound} tremor={clean ? inputState?.refusals ?? 0 : 0} effects={effects} covered={narrow && panel !== null} unseen={unseen} boot
    onUndock={() => applyLayout({ type: "switch_mode", mode: "focus" })}/>
    <SecretaryCard card={notice} canListen={!!voiceState?.enabled && voiceState.volume > 0} listen={secretary.listen} answer={secretary.answer}/></>;

  if (mode === "focus") {
    const latest = chatTurns.at(-1);
    const reply = latest && current ? spokenReply(current, latest) : null;
    // Minimal Focus: the core, the current sentence, a discreet hint while sleeping, and the text bar. History,
    // notices and chips live in the Workspace. Two discreet controls keep everything else one step away.
    const textBar = barOpen && <form className="focus-bar" onSubmit={(event) => {
      event.preventDefault();
      const text = barDraft.trim();
      if (!text) { closeBar(); return; }
      closeBar();
      void sendMessage(text, "text");
    }} onBlur={(event) => {
      // On the clean screen the bar goes away by itself when the focus leaves it.
      if (clean && !event.currentTarget.contains(event.relatedTarget as Node | null)) closeBar();
    }}>
      <label htmlFor="focus-bar" className="sr-only">Escreva para o VOID</label>
      <input ref={bar} id="focus-bar" value={barDraft} maxLength={16_000} autoComplete="off" placeholder="Escreva para o VOID…"
        onChange={(event) => setBarDraft(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeBar(); } }}/>
      <button type="submit" className="focus-send" aria-label="Enviar" disabled={textBlocked}><Icon name="arrow" size={18}/></button>
    </form>;
    if (clean) {
      // Tela limpa: the core, nothing else. The controls come back for a moment (top edge, Esc, long press).
      return <>{core}<main className="focus-shell clean-shell" data-clean="true" data-boot={booted || undefined} data-core-mode={coreMode} data-revealed={revealed ? "true" : "false"}>
        <span className="sr-only" aria-label="Estado do sistema">{system?.mode ?? "Inicializando"}</span>
        <span className="sr-only" role="status">{coreModes[coreMode].label} · {micStatus}</span>
        <button type="button" className="clean-core" aria-label={playing ? "Interromper a resposta" : "Clique para falar"}
          onClick={tapCore}
          onPointerDown={(event) => {
            if (event.pointerType === "mouse") return;
            clearTimeout(longPress.current?.timer);
            const press = { fired: false, timer: setTimeout(() => { press.fired = true; reveal(); }, longPressMs) };
            longPress.current = press;
          }}
          onPointerUp={() => { clearTimeout(longPress.current?.timer); setTimeout(() => { longPress.current = null; }, 0); }}
          onPointerCancel={() => { clearTimeout(longPress.current?.timer); longPress.current = null; }}
          onContextMenu={(event) => event.preventDefault()}
          // The space bar keeps opening the text bar, even with the focus on the core.
          onKeyDown={(event) => { if (event.key === " ") { event.preventDefault(); openBar(""); } }}
          onKeyUp={(event) => { if (event.key === " ") event.preventDefault(); }}/>
        {revealed && <header className="focus-top clean-controls" onPointerMove={reveal} onFocus={reveal}>
          <span className="focus-brand" aria-hidden="true">{wordmark}</span>
          <span className="focus-state"><span className="focus-dot" aria-hidden="true"/>{coreModes[coreMode].label}</span>
          <div className="focus-tools">
            {(micMode || canListen) && <button type="button" className="focus-tool" onClick={toggleTalk}>{talkLabel}</button>}
            {voiceNow === "dormindo" && <button type="button" className="focus-tool" onClick={() => input.current?.turnOff()}>Desligar microfone</button>}
            <button type="button" className="focus-tool" onClick={() => openPanel("settings")}>Configurações</button>
            {canFullscreen && <button type="button" className="focus-tool" onClick={toggleFullscreen}>{fullscreen ? "Sair da tela cheia" : "Tela cheia"}</button>}
            <button type="button" className="focus-tool" onClick={() => setClean(false)}>Sair da tela limpa</button>
            <button className="focus-tool focus-enter" type="button" onClick={() => applyLayout({ type: "switch_mode", mode: "workspace" })}>
              <Icon name="workspace"/> <span className="focus-enter-label">Abrir workspace</span>
            </button>
            {onSignOut && <button className="focus-tool focus-exit" type="button" aria-label="Sair" title="Sair" onClick={signOut}><Icon name="exit"/></button>}
          </div>
        </header>}
        {cleanAlert && <p className="clean-alert" role="alert">{cleanAlert}</p>}
        {cleanCaption && !barOpen && <p className="clean-caption" aria-live="polite">{cleanCaption}</p>}
        {textBar}
        {commandOpen && <section className="command-overlay" aria-label="Comando de texto e voz">
          <div className="command-heading">
            <h1>Comando</h1>
            <button className="icon-button" type="button" aria-label="Fechar comando" onClick={() => setCommandOpen(false)}><Icon name="close"/></button>
          </div>
          {feedback}
          {commandForm}
        </section>}
        {windows}
      </main></>;
    }
    return <>{core}<main className="focus-shell" data-boot={booted || undefined} data-core-mode={coreMode}>
      <span className="sr-only" aria-label="Estado do sistema">{system?.mode ?? "Inicializando"}</span>
      <header className="focus-top">
        <span className="focus-brand" aria-hidden="true">{wordmark}</span>
        <span className="focus-state" role="status"><span className="focus-dot" aria-hidden="true"/>{coreModes[coreMode].label}</span>
        <div className="focus-tools">
          <button ref={focusTrigger} className="focus-tool" type="button" aria-label="Abrir comando de texto e voz"
            aria-keyshortcuts="Control+K Meta+K" aria-expanded={commandOpen} title="Texto, microfone e voz · Ctrl+K"
            onClick={() => setCommandOpen((value) => !value)}><Icon name="message"/><span className="sr-only">Comando</span></button>
          {/* The one manual way out of Focus. It asks no model anything. */}
          <button className="focus-tool focus-enter" type="button" onClick={() => applyLayout({ type: "switch_mode", mode: "workspace" })}>
            <Icon name="workspace"/> <span className="focus-enter-label">Abrir workspace</span>
          </button>
          {onSignOut && <button className="focus-tool focus-exit" type="button" aria-label="Sair" title="Sair" onClick={signOut}><Icon name="exit"/></button>}
        </div>
      </header>
      <span className="sr-only" role="status">{stateLabel} · {micStatus}</span>
      <div className="focus-caption-wrap">
        <p className="focus-caption" key={coreMode + (latestTurn?.id ?? "")} aria-live="polite">{focusCaption}</p>
        {touchTalk ? !barOpen && !commandOpen && <>
          {inputState?.error && <span className="focus-hint" role="status">{inputState.error}</span>}
          {micMode && playing ? <span className="focus-hint">toque na tela para interromper</span>
            : <button type="button" className="focus-talk" disabled={talkDisabled} onClick={toggleTalk}>{talkLabel}</button>}
        </> : !barOpen && !commandOpen && <>
          {voiceNotice && <span className="focus-hint focus-notice" role="status">{voiceNotice}</span>}
          {inputState?.calibrating && <span className="focus-hint voice-calibrating">Calibrando</span>}
          {coreMode === "sleep" && !voiceNotice && <span className="focus-hint">fale “VOID” · ou aperte espaço para escrever</span>}
          {coreMode === "off" && <span className="focus-hint">{inputState?.error || "microfone desligado · ou aperte espaço para escrever"}</span>}
          {(voiceNow === "desligado" || voiceNow === "dormindo" || voiceNow === "acordado") && (micMode || canListen) &&
            <span className="focus-talk-row">
              <button type="button" className="focus-talk" onClick={toggleTalk}>{talkLabel}</button>
              {voiceNow === "dormindo" && <button type="button" className="focus-tool" onClick={() => input.current?.turnOff()}>Desligar microfone</button>}
            </span>}
        </>}
      </div>
      {textBar}
      {commandOpen && <section className="command-overlay" aria-label="Comando de texto e voz">
        <div className="command-heading">
          <h1>Comando</h1>
          <button className="icon-button" type="button" aria-label="Fechar comando" onClick={() => {
            setCommandOpen(false); focusTrigger.current?.focus();
          }}><Icon name="close"/></button>
        </div>
        {feedback}
        {commandForm}
        {suggestion && <button className="button" type="button" onClick={() => {
          setSelected(suggestion.id); openPanel("operations");
        }}>Ver execução pendente</button>}
        {latest?.failure && <p role="status">{failureText(latest.failure, latest.failureDetail)}</p>}
        {latest && current?.notices.filter((notice) => notice.turnId === latest.id && (notice.type === "memory" || notice.type === "quota")).map((notice) =>
          <p className="muted" role="status" key={notice.id}>{notice.text}</p>)}
        {latest && reply && !activeTurnId && <details className="focus-reply"><summary>Última resposta</summary>
          <p className="prewrap">{reply}</p>
          {voiceState?.enabled && <button className="button" type="button" onClick={() => voice.current?.play(latest.id, reply, true)}>
            Reproduzir resposta
          </button>}
        </details>}
      </section>}
      {windows}
    </main></>;
  }

  // Workspace (stark-ui.md, phase 3): the black field. The particle orb is the only state indicator; the top bar is a
  // 48 px strip with the wordmark, the state in words and the view switch. On a phone, sessions and operations open
  // as full-screen sheets (HudWindow) instead of panes.
  return <>{core}<div className="shell wide" data-boot={booted || undefined}>
    <aside className="sidebar" aria-label="Sessões">{sessionList}</aside>
    <div className="deck">
      <header className="topbar">
        <div className="top-location">
          <button type="button" className="ws-icon menu" aria-label="Abrir sessões" aria-haspopup="dialog" onClick={() => openPanel("sessions")}><Icon name="menu"/></button>
          <strong className="ws-brand">{wordmark}</strong>
          <span className="ws-state" role="status" data-core={coreMode} data-run={runNow} data-voice={speaking ? "speaking" : "idle"}>{stateLabel}</span>
          <span className="system-pill" aria-label="Estado do sistema" data-waiting={waiting || !system?.available ? "true" : undefined}>{waiting ? "Reconectando" : system ? system.mode : "Inicializando"}</span>
        </div>
        <div className="top-controls">
          {/* A true radiogroup (it was a button, a span and a constant aria-pressed). */}
          <HudSegmented label="Modo de visualização" value="workspace" onChange={(value) => {
            if (value === "focus") applyLayout({ type: "switch_mode", mode: "focus" });
          }} options={[{ value: "focus", label: "Foco" }, { value: "workspace", label: "Workspace" }]}/>
          <div ref={setTopLinks} className="view-toggle hud-edge-row" role="group" aria-label="Painéis" data-more={topMore || undefined}>
            <button type="button" className="ws-operations" aria-haspopup="dialog" onClick={() => openPanel("operations")}>Operações</button>
            <button type="button" aria-haspopup="dialog" onClick={() => openPanel("settings")}>Configurações</button>
            <button type="button" aria-haspopup="dialog" onClick={() => openPanel("usage")}>Uso</button>
            <button type="button" aria-haspopup="dialog" onClick={() => openPanel("memory")}>Memória</button>
            <button type="button" aria-haspopup="dialog" onClick={() => { setResearchFocus(null); openPanel("research"); }}>Pesquisas</button>
            {onSignOut && <button type="button" onClick={signOut}>Sair</button>}
          </div>
        </div>
      </header>
      {feedback}
      <main className="deck-main">
        <section className={"focus-pane" + (hasConversation ? " has-conversation" : "")} aria-label="Conversa">
          <div className="scroll-area" ref={scrollRegion} onScroll={(event) => {
            const node = event.currentTarget;
            follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
          }}>
            {!hasConversation ? <div className="welcome">
              <p className="kicker">{stateLabel}</p>
              <h1>O que vamos explorar?</h1>
              <p className="welcome-copy">Converse com o VOID ou reúna especialistas para investigar uma questão.</p>
            </div> : <div className="messages" aria-live="polite" aria-relevant="additions text">
              {!current && !optimisticTurn && <p className="muted">Recuperando conversa…</p>}
              {current && !chatTurns.length && !optimisticTurn && <p className="muted">Esta sessão está vazia. Envie uma mensagem para começar.</p>}
              {current && chatTurns.map((turn) => {
                const reply = spokenReply(current, turn);
                return <article className="turn" key={turn.id}>
                  <div className="user-message"><span className="kicker">Você</span><p className="prewrap">{turn.request}</p></div>
                  {turn.introduction && <div className="assistant-message"><span className="kicker">VOID</span><p>{turn.introduction}</p></div>}
                  {turn.response === null && !turn.failure &&
                    current?.notices.filter((notice) => notice.turnId === turn.id && notice.type !== "memory" && notice.type !== "quota" &&
                      (notice.chatText || (notice.type === "generation_warning" && current.active?.turnId === turn.id))).map((notice) =>
                      <div className="notice progress" key={notice.id}><span className="signal"/><p>{notice.chatText ?? notice.text}</p></div>)}
                  {turn.response && <div className="assistant-message"><span className="kicker">VOID{turn.model ? " · " + turn.model : ""}</span>
                    {turn.executionId ? <DelegatedReply text={turn.response}/> : <DirectReply text={turn.response} note={turn.research} openNote={openNote}/>}
                    {voiceState && reply && <button type="button" className="button reply-play"
                      disabled={!voiceState.enabled || voiceState.volume === 0 ||
                        (voiceState.provider === "local" && !voiceState.voices.length)}
                      onClick={() => voice.current?.play(turn.id, reply, true)}>Reproduzir resposta</button>}
                  </div>}
                  {/* What the turn changed in the memory stays under the answer. It arrives after the reply is recorded. */}
                  {current.notices.filter((notice) => notice.turnId === turn.id && (notice.type === "memory" || notice.type === "quota")).map((notice) =>
                    <div className={"notice " + notice.type} key={notice.id} role="status"><span className="signal"/><p>{notice.text}</p></div>)}
                  {turn.response === "" && <p className="kicker">Fala ignorada</p>}
                  {!turn.response && !turn.failure && current?.active?.turnId === turn.id && current.active.draft &&
                    <div className="assistant-message streaming"><span className="kicker">VOID · Gerando</span><p className="prewrap">{current.active.draft}</p></div>}
                  {turn.failure && <p className="step-failure">{failureText(turn.failure, turn.failureDetail)}</p>}
                </article>;
              })}
              {optimisticTurn && <article className="turn"><div className="user-message"><span className="kicker">Você</span><p className="prewrap">{optimisticTurn.text}</p></div></article>}
            </div>}
          </div>
          <div className="composer-wrap">
            {!hasConversation && <div className="prompt-grid">{prompts.map((prompt) => <button className="prompt" key={prompt.label}
              onClick={() => { setDraft(prompt.text); composer.current?.focus(); }}><div><span className="kicker">{prompt.label}</span><span>{prompt.text}</span></div><Icon name="arrow"/></button>)}</div>}
            {/* The mode is in the top strip (MOCK/LIVE) and "Enter envia" is the composer's description: nothing more
                under it (phase 5). */}
            {commandForm}
          </div>
        </section>
        {operations}
      </main>
    </div>
  </div>{windows}</>;
}

"use client";

// The owner's voice (voice plan, Phase 4), with the consent text approved in docs/voice-owner-consent.md: the consent
// screen, the guided enrolment of eight sentences, and "Apagar minha voz". Shown only with the flag "vozDoDono" on.
// Nothing is downloaded before "Concordo"; the voiceprint stays in this browser (owner-store.ts).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { checkConsistency, checkTake, enrolmentPhrases } from "../../src/web/owner-enrolment.ts";
import { centroid } from "../../src/web/voice-owner.ts";
import { pcmRate } from "../../src/web/voice-pcm.ts";
import { audioEngine } from "./audio-engine.ts";
import { HudAlert, HudButton, HudMeter, HudStack } from "./hud";
import { MicSession, requestMicrophone } from "./mic-session.ts";
import { loadOwnerModel, type OwnerJudge, type OwnerLoader } from "./owner.ts";
import { browserOwnerStore, ownerModelId, type OwnerRecord, type OwnerStore } from "./owner-store.ts";
import { voiceTrace } from "./voice-recorder.ts";

// ---------- what this page knows about the voiceprint, shared by every place that shows it ----------

type Known = { loaded: boolean; record: OwnerRecord | undefined; notice: string };
let known: Known = { loaded: false, record: undefined, notice: "" };
const listeners = new Set<() => void>();
const publish = (next: Partial<Known>) => { known = { ...known, ...next }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const read = () => known;

/**
 * Reads the voiceprint kept on this device, once per page. One made with another model means nothing: it is erased and
 * the person is asked to enrol again. Resolves to the centroid, for VoiceInput.
 */
let reading: Promise<Float32Array | undefined> | undefined;
export function loadOwnerPrint(store: OwnerStore = browserOwnerStore): Promise<Float32Array | undefined> {
  reading ??= store.load().then(async (record) => {
    if (record && record.model !== ownerModelId) {
      await store.erase();
      publish({ loaded: true, record: undefined, notice: "O modelo de reconhecimento mudou: cadastre sua voz de novo." });
      return undefined;
    }
    publish({ loaded: true, record });
    return record ? Float32Array.from(record.centroid) : undefined;
  }, () => { publish({ loaded: true, record: undefined }); return undefined; });
  return reading;
}

// ---------- recording one sentence from the microphone ----------

const maxTakeMs = 10_000;
const quietAfterMs = 1_000;

/** Records until a second of quiet after the speech, or 10 s. Reports the level as it goes. */
function recordTake(mic: MicSession, onLevel: (level: number) => void, signal: AbortSignal): Promise<Float32Array> {
  return mic.tap().then((tap) => new Promise((resolve) => {
    const chunks: Float32Array[] = [];
    let total = 0;
    let spoken = 0;
    let quiet = 0;
    let floor = Infinity;
    const finish = () => {
      stop();
      const audio = new Float32Array(total);
      let at = 0;
      for (const chunk of chunks) { audio.set(chunk, at); at += chunk.length; }
      resolve(audio);
    };
    const stop = tap.onFrame(({ samples, rms }) => {
      chunks.push(samples);
      total += samples.length;
      onLevel(rms);
      const ms = (samples.length / pcmRate) * 1000;
      // The room's level: the quietest of the first quarter second.
      if (total <= pcmRate / 4) floor = Math.min(floor, rms);
      const loud = rms >= Math.max(0.006, (Number.isFinite(floor) ? floor : 0) * 2.5);
      if (loud) { spoken += ms; quiet = 0; } else if (spoken >= 400) quiet += ms;
      if (quiet >= quietAfterMs || (total / pcmRate) * 1000 >= maxTakeMs) finish();
    });
    signal.addEventListener("abort", finish, { once: true });
  }));
}

// ---------- the panel ----------

type Step =
  | { kind: "consent" }
  | { kind: "enrolling"; index: number; recording: boolean; error: string; redo: number[] }
  | { kind: "saving" };

export function OwnerVoice({ available, ecoTotal, onBusy, onPrint, onErased, loader = loadOwnerModel, store = browserOwnerStore }: {
  /** False on a phone in turn mode: VOID gets no audio of the speech there. */
  available: boolean;
  /** Enrol through the same audio chain the listening uses (Phase 2 flag). */
  ecoTotal: boolean;
  /** The enrolment needs the microphone: VOID's own listening stops while it runs. */
  onBusy: (busy: boolean) => void;
  /** The enrolled voiceprint, or undefined once erased. */
  onPrint: (print: Float32Array | undefined) => void;
  /** "Apagar minha voz" also turns the flag off. */
  onErased: () => void;
  loader?: OwnerLoader;
  store?: OwnerStore;
}) {
  const state = useSyncExternalStore(subscribe, read, read);
  const [step, setStep] = useState<Step | null>(null);
  const [level, setLevel] = useState(0);
  const [asking, setAsking] = useState(false);
  const [loading, setLoading] = useState("");
  const session = useRef<{ mic: MicSession; judge: OwnerJudge; prints: (Float32Array | undefined)[]; pending: Promise<void>[]; abort?: AbortController } | null>(null);

  useEffect(() => { void loadOwnerPrint(store); }, [store]);
  // Leaving the panel in the middle of an enrolment drops everything recorded so far.
  useEffect(() => () => close(), []);

  function close() {
    session.current?.abort?.abort();
    session.current?.mic.close();
    if (session.current) onBusy(false);
    session.current = null;
  }

  async function agree() {
    setLoading("Baixando o modelo de reconhecimento (28 MB, uma vez só)…");
    onBusy(true);
    try {
      // Inside the click: the browser lets audio start only here.
      const { context, ready } = audioEngine.unlock();
      const stream = await requestMicrophone(ecoTotal);
      const mic = new MicSession(stream, context, { muted() {}, unmuted() {}, ended() {} });
      await ready;
      const { judge, ms } = await loader();
      voiceTrace.add("dono.modelo", { ms });
      session.current = { mic, judge, prints: [], pending: [] };
      setStep({ kind: "enrolling", index: 0, recording: false, error: "", redo: [] });
    } catch (error) {
      close();
      voiceTrace.add("dono.erro", { motivo: error instanceof Error ? error.name + ": " + error.message : String(error) });
      publish({ notice: "Não consegui abrir o microfone ou baixar o modelo. Confira a permissão do microfone e tente de novo." });
      setStep(null);
    } finally { setLoading(""); }
  }

  async function record(index: number, redo: number[]) {
    const current = session.current;
    if (!current) return;
    const abort = new AbortController();
    current.abort = abort;
    setStep({ kind: "enrolling", index, recording: true, error: "", redo });
    const audio = await recordTake(current.mic, setLevel, abort.signal);
    setLevel(0);
    if (abort.signal.aborted || session.current !== current) return;
    const phrase = enrolmentPhrases[index]!;
    const check = checkTake(audio, phrase);
    if (!check.ok) { setStep({ kind: "enrolling", index, recording: false, error: check.reason, redo }); return; }
    // The voiceprint is computed while the next sentence is read; the audio is dropped once it exists.
    current.pending[index] = current.judge.voiceprint(check.audio).then(({ print }) => { current.prints[index] = print; });
    const queue = redo.length ? redo.filter((at) => at !== index) : [];
    const next = redo.length ? queue[0] : index + 1;
    if (next !== undefined && next < enrolmentPhrases.length) { setStep({ kind: "enrolling", index: next, recording: false, error: "", redo: queue }); return; }
    await finish(current);
  }

  async function finish(current: NonNullable<typeof session.current>) {
    setStep({ kind: "saving" });
    await Promise.all(current.pending);
    const prints = current.prints;
    const missing = enrolmentPhrases.flatMap((_, at) => prints[at] ? [] : [at]);
    const { scores, redo } = missing.length ? { scores: [], redo: missing } : checkConsistency(prints as Float32Array[]);
    if (redo.length) {
      voiceTrace.add("dono.cadastro", { refazer: redo.map((at) => at + 1).join(","), notas: scores.join(",") });
      setStep({ kind: "enrolling", index: redo[0]!, recording: false, redo,
        error: redo.length === 1 ? `A frase ${redo[0]! + 1} não combinou com as outras (outra voz ou muito ruído). Grave de novo.`
          : `As frases ${redo.map((at) => at + 1).join(", ")} não combinaram com as outras. Grave de novo.` });
      return;
    }
    const record: OwnerRecord = { model: ownerModelId, created: Date.now(), centroid: [...centroid(prints as Float32Array[])],
      prints: (prints as Float32Array[]).map((print) => [...print]) };
    await store.save(record);
    voiceTrace.add("dono.cadastro", { frases: prints.length, consistencia: Math.min(...scores) });
    close();
    publish({ record, notice: "Pronto: sua voz está cadastrada." });
    onPrint(Float32Array.from(record.centroid));
    setStep(null);
  }

  async function erase() {
    close();
    setStep(null);
    await store.erase();
    reading = Promise.resolve(undefined);
    voiceTrace.add("dono.apagado", {});
    publish({ record: undefined, notice: "Sua voz foi apagada deste aparelho." });
    onPrint(undefined);
    onErased();
  }

  if (!available) return <p className="hud-text hud-muted" role="status">Voz do dono indisponível neste aparelho: no celular, o VOID não recebe o áudio da fala (o reconhecedor do sistema abre o microfone sozinho).</p>;
  if (!state.loaded) return <p className="hud-text hud-muted">Verificando a voz cadastrada…</p>;

  const notice = state.notice && <p className="hud-text" role="status">{state.notice}</p>;

  if (step?.kind === "enrolling" || step?.kind === "saving") {
    if (step.kind === "saving") return <section className="owner-voice" aria-label="Cadastro da voz"><p className="hud-text" role="status">Conferindo as 8 frases…</p></section>;
    const phrase = enrolmentPhrases[step.index]!;
    return <section className="owner-voice" aria-label="Cadastro da voz">
      <HudStack gap={3}>
        <p className="hud-label hud-muted">Frase {step.index + 1} de {enrolmentPhrases.length}</p>
        {phrase.instruction && <p className="hud-text">{phrase.instruction}</p>}
        <p className="owner-phrase">“{phrase.text}”</p>
        <HudMeter label="Nível do microfone" value={Math.min(1, level * 8)} text={step.recording ? "ouvindo" : "parado"}/>
        {step.error && <p className="hud-text" role="alert">{step.error}</p>}
        <div className="owner-actions">
          <HudButton variant="primary" disabled={step.recording} busy={step.recording} onClick={() => void record(step.index, step.redo)}>
            {step.recording ? "Ouvindo… leia a frase" : step.error ? "Gravar de novo" : "Gravar"}</HudButton>
          <HudButton variant="secondary" onClick={() => { close(); setStep(null); publish({ notice: "Cadastro cancelado. Nada foi guardado." }); }}>Cancelar</HudButton>
        </div>
      </HudStack>
    </section>;
  }

  if (!state.record && step?.kind !== "consent") return <section className="owner-voice" aria-label="Voz do dono">
    {notice}
    <p className="hud-text">Nenhuma voz cadastrada neste aparelho.</p>
    <HudButton variant="secondary" onClick={() => { publish({ notice: "" }); setStep({ kind: "consent" }); }}>Cadastrar minha voz</HudButton>
  </section>;

  if (step?.kind === "consent") {
    return <section className="owner-voice" aria-label="Reconhecer a sua voz">
      <h3 className="hud-label">Reconhecer a sua voz</h3>
      <p className="hud-text">O VOID pode aprender como a sua voz soa para ignorar as outras: a TV, outras pessoas na sala, o próprio VOID.</p>
      <ul className="hud-text owner-consent">
        <li><b>O que fica guardado:</b> uma impressão da sua voz, 192 números calculados a partir de 8 frases que você vai ler. Não é uma gravação: a partir dela não dá para ouvir nem refazer a sua voz.</li>
        <li><b>Onde:</b> só neste navegador, neste aparelho. Não vai para o servidor do VOID, para o banco de dados nem para nenhum serviço. Em outro aparelho, você cadastra de novo.</li>
        <li><b>O áudio do cadastro</b> serve só para calcular a impressão e é descartado na hora.</li>
        <li><b>Para quê:</b> só para o VOID decidir se presta atenção numa frase. <b>Não é senha nem autenticação.</b> Uma gravação da sua voz ou uma voz clonada pode passar, por isso ações sensíveis continuam pedindo confirmação na tela.</li>
        <li><b>Outras vozes</b> são comparadas com a sua e esquecidas na hora; nada delas é guardado.</li>
        <li><b>Você manda:</b> dá para desligar o filtro ou apagar tudo quando quiser, em Configurações › Voz › <b>Apagar minha voz</b>.</li>
      </ul>
      <p className="hud-text hud-muted">O modelo de reconhecimento (28 MB) é baixado deste site uma vez e fica no navegador.</p>
      {loading && <p className="hud-text" role="status">{loading}</p>}
      <div className="owner-actions">
        <HudButton variant="primary" busy={!!loading} disabled={!!loading} onClick={() => void agree()}>Concordo e quero cadastrar</HudButton>
        <HudButton variant="secondary" disabled={!!loading} onClick={() => setStep(null)}>Agora não</HudButton>
      </div>
    </section>;
  }

  if (!state.record) return null;
  return <section className="owner-voice" aria-label="Voz do dono">
    {notice}
    <p className="hud-text">Sua voz está cadastrada neste aparelho desde {new Date(state.record.created).toLocaleDateString("pt-BR")}. Por enquanto o VOID só dá uma nota a cada frase (no <b>?debug=voz</b>) e não ignora nada.</p>
    <div className="owner-actions">
      <HudButton variant="secondary" onClick={() => { publish({ notice: "" }); setStep({ kind: "consent" }); }}>Cadastrar de novo</HudButton>
      <HudButton variant="destructive" aria-expanded={asking} onClick={() => setAsking(!asking)}>Apagar minha voz</HudButton>
    </div>
    {asking && <HudAlert tone="decisao" title="Apagar sua voz deste aparelho?" actions={<>
      <HudButton variant="confirm" onClick={() => { setAsking(false); void erase(); }}>Apagar de vez</HudButton>
      <HudButton variant="secondary" onClick={() => setAsking(false)}>Cancelar</HudButton>
    </>}>A impressão da sua voz e a chave que a protege são apagadas, e o filtro desliga. Para usar de novo, cadastre outra vez.</HudAlert>}
  </section>;
}

"use client";

// The owner's voice (voice plan, Phase 4), with the consent text approved in docs/voice-owner-consent.md: the consent
// screen, the guided enrolment of eight sentences, and "Apagar minha voz". Always in sight; the flag "vozDoDono" goes
// on with a voice kept here. Nothing is downloaded before "Concordo"; the voiceprint stays in this browser (owner-store.ts).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { checkConsistency, checkTake, enrolmentPhrases } from "../../src/web/owner-enrolment.ts";
import { centroid } from "../../src/web/voice-owner.ts";
import { pcmRate } from "../../src/web/voice-pcm.ts";
import { audioEngine } from "./audio-engine.ts";
import { HudAlert, HudButton, HudMeter, HudStack, HudSwitch } from "./hud";
import { MicSession, requestMicrophone } from "./mic-session.ts";
import { loadOwnerModel, type OwnerJudge, type OwnerLoader } from "./owner.ts";
import { browserOwnerStore, ownerModelId, type OwnerRecord, type OwnerStore } from "./owner-store.ts";
import { linkKey, ownerSync, type SyncNews } from "./owner-sync.ts";
import { OwnerSyncPanel } from "./owner-sync-panel";
import { voiceTrace } from "./voice-recorder.ts";

// ---------- what this page knows about the voiceprint, shared by every place that shows it ----------

type Known = { loaded: boolean; record: OwnerRecord | undefined; notice: string; /** Erasures on this page: the account is asked again after each. */ erased: number };
let known: Known = { loaded: false, record: undefined, notice: "", erased: 0 };
const listeners = new Set<() => void>();
const publish = (next: Partial<Known>) => { known = { ...known, ...next }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const read = () => known;

/** What the person reads after a check with the server (owner-sync.ts). */
const newsText: Partial<Record<SyncNews, string>> = {
  erased: "Sua voz foi apagada em outro aparelho, e agora neste também.",
  stopped: "A sincronização foi desligada. Sua voz continua só neste aparelho.",
  stale: "Este aparelho está há mais de 7 dias sem falar com o servidor. A sua voz fica sem uso aqui até ele conseguir.",
};

/**
 * Reads the voiceprint kept on this device, once per page. A shared one is checked with the server first: erased on
 * another device, or without contact for too long, it is not used. One made with another model means nothing: it is erased and
 * the person is asked to enrol again. Resolves to the centroid, for VoiceInput.
 */
let reading: Promise<Float32Array | undefined> | undefined;
export function loadOwnerPrint(store: OwnerStore = browserOwnerStore): Promise<Float32Array | undefined> {
  return readPrint(store, () => ownerSync.refresh().catch(() => "offline" as const));
}

function readPrint(store: OwnerStore, ask: () => Promise<SyncNews>): Promise<Float32Array | undefined> {
  reading ??= ask().then(async (news) => {
    const record = await store.load();
    if (newsText[news]) publish({ notice: newsText[news] });
    if (record && record.model !== ownerModelId) {
      await store.erase();
      publish({ loaded: true, record: undefined, notice: "O modelo de reconhecimento mudou: cadastre sua voz de novo." });
      return undefined;
    }
    publish({ loaded: true, record });
    return record && news !== "stale" ? Float32Array.from(record.centroid) : undefined;
  }).catch(() => { publish({ loaded: true, record: undefined }); return undefined; });
  return reading;
}

/**
 * Keeps a shared voiceprint in step with the other devices, also with the flag off: an erasure must reach this copy.
 * Asks when the page opens, comes back to the screen or gets the network again, and every hour (more often would keep
 * the free database awake). A device that shares nothing asks nothing.
 */
export function watchOwnerPrint(onPrint: (print: Float32Array | undefined) => void, onErased: () => void): () => void {
  let last = 0;
  const check = async () => {
    if (!ownerSync.link() && !ownerSync.erasurePending()) return;
    if (Date.now() - last < 60_000) return;
    last = Date.now();
    const news = await ownerSync.refresh().catch(() => "offline" as const);
    if (news === "off") return;
    if (news === "erased") { forget(newsText.erased!); onPrint(undefined); onErased(); return; }
    reading = undefined;
    onPrint(await readPrint(browserOwnerStore, async () => news));
  };
  const visible = () => { if (document.visibilityState === "visible") void check(); };
  // Another tab of this browser joined, stopped or erased.
  const elsewhere = (event: StorageEvent) => { if (event.key === linkKey) { reading = undefined; void loadOwnerPrint().then(onPrint); } };
  const online = () => void check();
  void check();
  const timer = setInterval(() => void check(), 3_600_000);
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("online", online);
  window.addEventListener("storage", elsewhere);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("online", online);
    window.removeEventListener("storage", elsewhere);
  };
}

function forget(notice: string) {
  reading = Promise.resolve(undefined);
  publish({ loaded: true, record: undefined, notice, erased: known.erased + 1 });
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

export function OwnerVoice({ available, on, ecoTotal, onBusy, onPrint, onErased, filter, onFilter, loader = loadOwnerModel, store = browserOwnerStore }: {
  /** False on a phone in turn mode: VOID gets no audio of the speech there. */
  available: boolean;
  /** The flag vozDoDono: each sentence is compared with the voice kept here. */
  on: boolean;
  /** Enrol through the same audio chain the listening uses (Phase 2 flag). */
  ecoTotal: boolean;
  /** The enrolment needs the microphone: VOID's own listening stops while it runs. */
  onBusy: (busy: boolean) => void;
  /** The enrolled voiceprint, or undefined once erased. */
  onPrint: (print: Float32Array | undefined) => void;
  /** "Apagar minha voz" also turns the flags off. */
  onErased: () => void;
  /** The second switch (flag filtroDono): other voices are dropped while awake. */
  filter: boolean;
  onFilter: (on: boolean) => void;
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

  /** The microphone of an enrolment, from the moment it opens: before there is a session, while the model downloads. */
  const microphone = useRef<MicSession | null>(null);
  const busy = useRef(false);
  /** Counts the enrolments started and closed: after a wait, a different number means this one is over. */
  const attempt = useRef(0);
  function close() {
    attempt.current += 1;
    session.current?.abort?.abort();
    session.current = null;
    microphone.current?.close();
    microphone.current = null;
    if (busy.current) { busy.current = false; onBusy(false); }
  }

  async function agree() {
    setLoading("Baixando o modelo de reconhecimento (28 MB, uma vez só)…");
    const turn = ++attempt.current;
    const over = () => attempt.current !== turn;
    busy.current = true;
    onBusy(true);
    try {
      // Inside the click: the browser lets audio start only here.
      const { context, ready } = audioEngine.unlock();
      const stream = await requestMicrophone(ecoTotal);
      const mic = new MicSession(stream, context, { muted() {}, unmuted() {}, ended() {} });
      if (over()) { mic.close(); return; }
      microphone.current = mic;
      await ready;
      const { judge, ms } = await loader();
      if (over()) return;
      voiceTrace.add("dono.modelo", { ms });
      session.current = { mic, judge, prints: [], pending: [] };
      setStep({ kind: "enrolling", index: 0, recording: false, error: "", redo: [] });
    } catch (error) {
      if (over()) return;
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
    if (session.current !== current) return;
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
    use(record, "Pronto: sua voz está cadastrada.");
    if (shared) {
      const sent = await ownerSync.replace();
      publish({ record: { ...record }, notice: ownerSync.link()
        ? "Pronto: sua voz está cadastrada" + (sent ? " e vai para os seus outros aparelhos." : ". Ela vai para os outros aparelhos quando o servidor responder.")
        : "Pronto: sua voz está cadastrada, só neste aparelho: a sincronização foi desligada em outro." });
    }
  }

  /** A voiceprint from an enrolment, or from the account, is now this device's. */
  function use(record: OwnerRecord, notice: string) {
    const print = Float32Array.from(record.centroid);
    reading = Promise.resolve(print);
    publish({ record, notice });
    onPrint(print);
    setStep(null);
  }

  /** `group`: the account's voiceprint, erased from a device that does not share it. */
  async function erase(group?: string) {
    close();
    setStep(null);
    const everywhere = !!group || shared;
    onPrint(undefined);
    const told = await ownerSync.erase(group);
    voiceTrace.add("dono.apagado", everywhere ? { servidor: told } : {});
    const text = !everywhere ? "Sua voz foi apagada deste aparelho."
      : told ? "Sua voz foi apagada deste aparelho e do servidor. Os outros aparelhos apagam quando abrirem o VOID com internet."
      : "Sua voz foi apagada deste aparelho, mas o servidor não respondeu. O VOID tenta de novo sozinho; abra-o com internet para concluir.";
    forget(text);
    onErased();
  }

  const shared = !!ownerSync.link();
  const sync = <OwnerSyncPanel key={state.erased} record={state.record} available={available} onJoined={(record) => use(record, "Pronto: este aparelho já conhece a sua voz.")}
    onEraseAccount={(group) => void erase(group)}/>;

  const notice = state.notice && <p className="hud-text" role="status">{state.notice}</p>;

  if (!available) return <section className="owner-voice" aria-label="Voz do dono">
    {notice}
    <p className="hud-text hud-muted" role="status">Voz do dono indisponível neste aparelho: no celular, o VOID não recebe o áudio da fala (o reconhecedor do sistema abre o microfone sozinho).</p>
    {sync}
  </section>;
  if (!state.loaded) return <p className="hud-text hud-muted">Verificando a voz cadastrada…</p>;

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
    {sync}
  </section>;

  if (step?.kind === "consent") {
    return <section className="owner-voice" aria-label="Reconhecer a sua voz">
      <h3 className="hud-label">Reconhecer a sua voz</h3>
      <p className="hud-text">O VOID pode aprender como a sua voz soa para ignorar as outras: a TV, outras pessoas na sala, o próprio VOID.</p>
      <ul className="hud-text owner-consent">
        <li><b>O que fica guardado:</b> uma impressão da sua voz, 192 números calculados a partir de 8 frases que você vai ler. Não é uma gravação: a partir dela não dá para ouvir nem refazer a sua voz.</li>
        {shared ? <li><b>Onde:</b> neste aparelho e, como a sincronização está ligada, no servidor do VOID e nos seus outros aparelhos, sempre cifrada. A nova impressão <b>substitui a de todos</b>.</li>
          : <li><b>Onde:</b> só neste navegador, neste aparelho. Não vai para o servidor do VOID, para o banco de dados nem para nenhum serviço, a não ser que você ligue depois a sincronização, que tem um pedido próprio.</li>}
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
    <p className="hud-text">Sua voz está neste aparelho, com o cadastro de {new Date(state.record.created).toLocaleDateString("pt-BR")}. {!on ? "O reconhecimento está desligado: nenhuma frase é comparada com ela." : filter ? "Com o VOID acordado, o que outra pessoa ou a TV disser é ignorado." : "Por enquanto o VOID só dá uma nota a cada frase e não ignora nada."}</p>
    <HudSwitch label="Ignorar outras vozes" description="Acordado, o VOID só considera o que soa como você. Na dúvida, ele ouve. Não é senha." checked={on && filter} onChange={onFilter}/>
    <div className="owner-actions">
      <HudButton variant="secondary" onClick={() => { publish({ notice: "" }); setStep({ kind: "consent" }); }}>Cadastrar de novo</HudButton>
      <HudButton variant="destructive" aria-expanded={asking} onClick={() => setAsking(!asking)}>Apagar minha voz</HudButton>
    </div>
    {sync}
    {asking && <HudAlert tone="decisao" title={shared ? "Apagar sua voz de todos os aparelhos?" : "Apagar sua voz deste aparelho?"} actions={<>
      <HudButton variant="confirm" onClick={() => { setAsking(false); void erase(); }}>Apagar de vez</HudButton>
      <HudButton variant="secondary" onClick={() => setAsking(false)}>Cancelar</HudButton>
    </>}>A impressão da sua voz e a chave que a protege são apagadas, e o filtro desliga.{shared ? " O servidor apaga o pacote dele agora, e cada outro aparelho apaga quando abrir o VOID com internet." : ""} Para usar de novo, cadastre outra vez.</HudAlert>}
  </section>;
}

/**
 * The state labels of the interface, in one plain module (no React) so a unit test can read them: the microphone, a
 * run and its steps, the reasons a run pauses, and the words the Workspace strip uses while the core rests.
 * tests/state-labels.test.ts checks them (and every sentence in web/app) for words written without their accents.
 */
import type { Execution } from "../../src/web/contracts.js";

export const micLabels = {
  off: "Microfone desligado", starting: "Abrindo microfone…", wake: "Escuta local · diga “VOID”",
  listening: "Escutando · fale agora", transcribing: "Finalizando transcrição…",
  paused: "Microfone pausado", barge: "Fale para interromper",
};

export const runStatusLabels: Record<Execution["status"], string> = {
  pending: "Pendente", running: "Em execução", pausing: "Pausando", paused: "Pausada",
  awaiting_approval: "Aguardando aprovação", completed: "Concluída", failed: "Com falhas", cancelled: "Cancelada",
};

export const pauseReasons: Record<NonNullable<Execution["reason"]>, string> = {
  requested: "Pausa solicitada", time: "Limite de tempo", calls: "Limite de chamadas", steps: "Limite de etapas",
  tokens: "Limite de tokens", usage_unknown: "O provedor não informou o consumo de tokens", recovery: "Recuperação após interrupção do servidor",
};

/** What the Workspace strip says when the core rests (asleep or off) but the last run needs the person. */
export const restingRunLabels = { approval: "Aguardando sua decisão", failed: "Atenção necessária" } as const;

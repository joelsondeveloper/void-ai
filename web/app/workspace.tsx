import { failureText, type ActionName, type Execution, type Extension, type Notice, type Snapshot, type SystemInfo } from "../../src/web/contracts";
import { HudAlert, HudButton, HudChip, HudDisclosure, HudField, HudFrame, HudSelect, HudTable, HudTimeline } from "./hud";
import { useId } from "react";
import type { TimelineStep } from "./hud/data";

const statusLabels: Record<Execution["status"], string> = {
  pending: "Pendente", running: "Em execução", pausing: "Pausando", paused: "Pausada",
  awaiting_approval: "Aguardando aprovação", completed: "Concluída", failed: "Com falhas", cancelled: "Cancelada",
};
const reasons: Record<NonNullable<Execution["reason"]>, string> = {
  requested: "Pausa solicitada", time: "Limite de tempo", calls: "Limite de chamadas", steps: "Limite de etapas",
  tokens: "Limite de tokens", usage_unknown: "O provedor não informou o consumo de tokens", recovery: "Recuperação após interrupção do servidor",
};
const extensions: Record<keyof Extension, { label: string; amount: number }> = {
  calls: { label: "Chamadas adicionais", amount: 2 }, steps: { label: "Etapas adicionais", amount: 1 },
  timeMs: { label: "Tempo adicional (ms)", amount: 60_000 }, outputTokens: { label: "Tokens de saída adicionais", amount: 1_000 },
};

type Act = (action: ActionName, execution: Execution, extension?: Extension) => void;

/** A run's state as a chip tone: the word always says it; the tone only adds the mark (pulse, check, dashes, inversion). */
const chipTones: Record<Execution["status"], "neutro" | "ativo" | "concluido" | "aguardando" | "falha"> = {
  pending: "neutro", running: "ativo", pausing: "aguardando", paused: "aguardando", awaiting_approval: "aguardando",
  completed: "concluido", failed: "falha", cancelled: "falha",
};

/** A paused run asks for a decision: a HudAlert in the decision tone (dashes and brackets, never a color). */
export function ApprovalPanel({ execution, busy, act }: { execution: Execution; busy: boolean; act: Act }) {
  const { extension, actions, reason } = execution;
  if (execution.status !== "awaiting_approval" && execution.status !== "paused") return null;
  const resource = extension ? extensions[extension] : null;
  const limit = extension === "timeMs" ? execution.limits.pauseAfterMs : extension ? execution.limits[extension] : null;
  const completed = execution.steps.filter(({ status }) => status === "completed").length;
  return <section className="approval" aria-label="Decisão necessária">
    <HudAlert tone="decisao" title={reason ? reasons[reason] : "Execução pausada"} actions={<>
      {actions.includes("resume") && <HudButton disabled={busy} onClick={() => act("resume", execution)}>Retomar</HudButton>}
      {actions.includes("cancel") && <HudButton variant="secondary" disabled={busy} onClick={() => act("cancel", execution)}>Encerrar execução</HudButton>}
    </>}>
      <p>Decisão necessária · {completed} de {execution.steps.length} etapas concluídas{limit == null ? "." : " · Limite atual: " + limit + "."}</p>
      {resource && extension && actions.includes("approve") && <form className="approval-form" onSubmit={(event) => {
        event.preventDefault();
        const value = Number(new FormData(event.currentTarget).get("additional"));
        act("approve", execution, { [extension]: value });
      }}>
        <HudField label={resource.label} name="additional" type="number" min="1" step="1" required defaultValue={resource.amount} disabled={busy}/>
        <HudButton type="submit" disabled={busy}>Autorizar e retomar</HudButton>
      </form>}
    </HudAlert>
  </section>;
}

function timeline(execution: Execution, notices: Notice[]) {
  const live = notices.filter(({ executionId, type }) => executionId === execution.id && type !== "initial");
  const restored = execution.steps.flatMap((step) => [
    ...(step.startedAt ? [{ id: step.id + ":start", at: step.startedAt, text: step.agentId + " iniciou " + step.id + "." }] : []),
    ...(step.finishedAt ? [{ id: step.id + ":end", at: step.finishedAt, text: step.agentId + " · " + statusLabels[step.status] + "." }] : []),
  ]);
  const end = ["completed", "failed", "cancelled", "paused", "awaiting_approval"].includes(execution.status)
    ? [{ id: execution.id + ":status", at: execution.updatedAt, text: statusLabels[execution.status] + "." }] : [];
  return [{ id: execution.id + ":start", at: execution.createdAt, text: "Execução iniciada." },
    ...(live.some((notice) => notice.stepId) ? [] : restored), ...live, ...end].sort((a, b) => a.at.localeCompare(b.at));
}

/** The timeline's last entry carries the run's state; the ones before it are done. */
function timelineSteps(execution: Execution, notices: Notice[]): TimelineStep[] {
  const entries = timeline(execution, notices);
  const last: TimelineStep["state"] = execution.status === "running" || execution.status === "pending" || execution.status === "pausing" ? "ativo"
    : execution.status === "paused" || execution.status === "awaiting_approval" ? "decisao"
      : execution.status === "failed" || execution.status === "cancelled" ? "falha" : "concluido";
  return entries.map((entry, index) => ({ id: entry.id, time: new Date(entry.at).toLocaleTimeString("pt-BR"), title: entry.text,
    state: index === entries.length - 1 ? last : "concluido" }));
}

type Route = { role: string; model: string };
type Served = { role: string; returned: string; key: string };

/** Operações as an instrument panel: the run's state, its steps (brackets only on the running one), the timeline, the models. */
export function Workspace({ snapshot, execution, select, system, busy, act }: {
  snapshot: Snapshot | null; execution: Execution | undefined; select: (id: string) => void; system: SystemInfo | null; busy: boolean; act: Act;
}) {
  const id = useId();
  const history = snapshot?.executions ?? [];
  const routes: Route[] = Object.entries(execution?.routes ?? system?.models ?? {}).map(([role, route]) => ({ role, model: route.model }));
  const served: Served[] = (execution?.served ?? []).map((model, index) => ({ role: model.role, returned: model.returned, key: model.role + index }));
  return <section className="workspace" aria-label="Workspace">
    <header className="workspace-heading">
      <h2>Operações</h2>
      {history.length > 0 && <HudSelect label="Execução" value={execution?.id ?? ""} onChange={select}
        options={[...history].reverse().map((item) => ({ value: item.id, label: "Execução " + item.id.slice(0, 8) }))}/>}
    </header>
    {execution ? <>
      <div className="execution-head">
        <div><HudChip tone={chipTones[execution.status]}>{statusLabels[execution.status]}</HudChip>
          <p className="technical">{execution.effort} · {execution.usage.calls}/{execution.limits.calls} chamadas · {execution.steps.filter(({ status }) => status === "completed").length}/{execution.steps.length} etapas concluídas</p></div>
        {execution.actions.includes("pause") && <HudButton variant="secondary" disabled={busy} onClick={() => act("pause", execution)}>Pausar</HudButton>}
        {execution.actions.includes("cancel") && !["paused", "awaiting_approval"].includes(execution.status) &&
          <HudButton variant="secondary" disabled={busy} onClick={() => act("cancel", execution)}>Cancelar</HudButton>}
      </div>
      <ApprovalPanel key={execution.revision} execution={execution} busy={busy} act={act}/>
      <section className="work-section" aria-labelledby={id + "steps"}>
        <h3 id={id + "steps"} className="hud-label">Atividade dos agentes</h3>
        <div className="steps">{execution.steps.map((step) => <HudFrame key={step.id} as="article" className="step" cut="s" surface="line" pad="s"
          tone={step.status === "running" ? "ativo" : "neutro"}>
          <div className="step-heading"><span className="step-id">{step.id}</span><div><strong>{step.agentId}</strong>
            <span className="technical">{step.dependsOn.length ? "Após " + step.dependsOn.join(", ") : "Etapa independente"}</span></div>
            <HudChip tone={chipTones[step.status]}>{statusLabels[step.status]}</HudChip></div>
          {step.failure && <p className="step-failure">{failureText(step.failure, step.failureDetail)}</p>}
          <HudDisclosure summary={step.output !== null ? "Inspecionar resultado" : "Ver objetivo"}>
            <p className="step-objective">{step.objective}</p>
            {step.output !== null && <p className="prewrap">{step.output}</p>}
          </HudDisclosure>
        </HudFrame>)}</div>
      </section>
      <section className="work-section" aria-labelledby={id + "timeline"}>
        <h3 id={id + "timeline"} className="hud-label">Linha do tempo</h3>
        <HudTimeline label="Linha do tempo da execução" steps={timelineSteps(execution, snapshot?.notices ?? [])}/>
      </section>
    </> : <div className="empty-work"><p>Nenhuma execução nesta sessão.</p><span>Quando a conversa envolver especialistas, as etapas e os resultados aparecem aqui.</span></div>}
    <section className="work-section">
      <HudTable caption="Modelos" rows={routes} rowKey={(row) => row.role} columns={[
        { key: "role", label: "Papel", cell: (row) => row.role }, { key: "model", label: "Modelo", cell: (row) => row.model }]}/>
      <p className="technical">Rotas selecionadas {execution ? "para esta execução" : "para o próximo envio"}</p>
      {served.length ? <HudTable caption={system?.mode === "MOCK" ? "Atendentes simulados" : "Modelos efetivamente utilizados"} rows={served}
        rowKey={(row) => row.key} columns={[{ key: "role", label: "Papel", cell: (row) => row.role }, { key: "returned", label: "Atendeu", cell: (row) => row.returned }]}/>
        : <p className="technical">Nenhum modelo atendente registrado nesta execução.</p>}
    </section>
  </section>;
}

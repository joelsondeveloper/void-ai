"use client";

import { useState } from "react";
import { HudButton, HudField, HudStack, HudSwitch } from "./hud";
import { paidRoleLabels, type PaidUsage } from "../../src/web/provider-contracts";
import { api } from "./session";

const date = new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
const usd = (value: number | null | undefined) => value == null ? "—"
  : "US$ " + value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: value < 0.1 ? 4 : 2 });
const roleLabels: Record<string, string> = paidRoleLabels;

function PaidWindow({ title, window, renews }: { title: string; window: PaidUsage["session"]; renews: (at: number) => string }) {
  const percent = window ? Math.min(100, Math.floor(window.spentUsd / window.budgetUsd * 100)) : null;
  return <div className="quota-line">
    <div><strong>{title}</strong><span className="quota-status" data-quota={percent === null ? "unknown" : percent >= 100 ? "exhausted" : percent >= 80 ? "near" : "normal"}>
      {percent === null ? "Não iniciada" : percent + "% usada"}</span></div>
    {window && <progress aria-label={title} max={100} value={percent ?? 0}/>}
    <p className="muted">{window ? usd(window.spentUsd) + " de " + usd(window.budgetUsd) + " · " + renews(window.endsAt) : "Começa no próximo pedido a um modelo pago."}</p>
  </div>;
}

function Costs({ title, groups, name = (id) => id }: { title: string; groups: PaidUsage["perModel"]; name?: (id: string) => string }) {
  const rows = Object.entries(groups);
  return <div className="quota-line"><div><strong>{title}</strong></div>
    {rows.length ? <dl>{rows.map(([id, value]) => <div key={id}><dt>{name(id)}</dt>
      <dd>{usd(value.costUsd)} <small>({value.calls} {value.calls === 1 ? "chamada" : "chamadas"})</small></dd></div>)}</dl>
      : <p className="muted">Nada gasto nesta semana.</p>}
  </div>;
}

/** Which models answer right now, and why when they are the free ones. */
function InUse({ paid }: { paid: PaidUsage }) {
  const { economy } = paid;
  if (!economy) {
    const { conversation, orchestrator } = paid.models;
    return <p>Em uso agora: <strong>{conversation ?? paid.freeModel ?? "—"}</strong> na conversa livre
      {orchestrator && orchestrator !== conversation ? <> e <strong>{orchestrator}</strong> nas ações</> : " e nas ações"}.</p>;
  }
  const why = economy.reason === "off" ? "Modelos pagos desligados"
    : "Modo econômico até " + (economy.until === null ? "a recarga do OpenRouter" : date.format(economy.until));
  return <p role="status">{why}. Em uso agora: <strong>{paid.freeModel ?? "modelos grátis"}</strong> (grátis).</p>;
}

/** Paid models: the 5-hour window, the week, what was spent on what, and the caps. Past a cap everything is free. */
export function PaidQuotas({ paid: initial, onChange }: { paid: PaidUsage; onChange: (paid: PaidUsage) => void }) {
  const { settings } = initial;
  const [session, setSession] = useState(String(settings.sessionUsd));
  const [week, setWeek] = useState(String(settings.weekUsd));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [sessionUsd, weekUsd] = [Number(session), Number(week)];
  const valid = (value: number) => Number.isFinite(value) && value > 0 && value <= initial.maxCapUsd;

  const save = async (next: PaidUsage["settings"], done: string) => {
    setBusy(true);
    setNote("");
    try {
      const response = await api("/api/paid-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) });
      if (response.ok) { onChange(await response.json() as PaidUsage); setNote(done); } else setNote("Não consegui salvar. Tente de novo.");
    } catch { setNote("Não consegui falar com o servidor."); }
    finally { setBusy(false); }
  };

  return <article className="provider-card" aria-label="Modelos pagos">
    <h3>Modelos pagos</h3>
    <InUse paid={initial}/>
    <div className="provider-grid">
      <PaidWindow title="Janela de 5 h" window={initial.session} renews={(at) => "renova às " + clock.format(at)}/>
      <PaidWindow title="Semana" window={initial.week} renews={(at) => "renova " + date.format(at)}/>
    </div>
    <p>Saldo do OpenRouter: <strong>{usd(initial.balance.usd)}</strong>
      {initial.balance.low ? " · saldo baixo: os tetos estão pela metade até a recarga" : ""}</p>
    <div className="provider-grid">
      <Costs title="Custo por modelo na semana" groups={initial.perModel}/>
      <Costs title="Custo por tipo de turno na semana" groups={initial.perRole as PaidUsage["perModel"]} name={(id) => roleLabels[id] ?? id}/>
    </div>
    <p className="muted">Custo médio por turno: {usd(initial.perTurnUsd)}.</p>
    <form onSubmit={(event) => { event.preventDefault(); void save({ enabled: settings.enabled, sessionUsd, weekUsd }, "Tetos salvos."); }}>
      <HudStack gap={3}>
        <HudSwitch label="Usar modelos pagos" checked={settings.enabled} disabled={busy}
          onChange={(enabled) => void save({ ...settings, enabled }, enabled ? "Modelos pagos ligados." : "Modelos pagos desligados.")}
          description="Desligado, tudo passa para os modelos grátis."/>
        <div className="provider-grid">
          <HudField label="Teto da janela de 5 h (US$)" type="number" inputMode="decimal" min={0.01} max={initial.maxCapUsd} step={0.01} required
            value={session} onChange={(event) => setSession(event.target.value)}/>
          <HudField label="Teto da semana (US$)" type="number" inputMode="decimal" min={0.01} max={initial.maxCapUsd} step={0.01} required
            value={week} onChange={(event) => setWeek(event.target.value)}/>
        </div>
        <div><HudButton type="submit" variant="secondary" disabled={busy || !valid(sessionUsd) || !valid(weekUsd) ||
          (sessionUsd === settings.sessionUsd && weekUsd === settings.weekUsd)}>Salvar tetos</HudButton></div>
        {note && <p className="muted" role="status">{note}</p>}
      </HudStack>
    </form>
  </article>;
}

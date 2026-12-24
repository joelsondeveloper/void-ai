"use client";

import { useEffect, useState } from "react";
import type { PaidUsage, ProviderDashboard } from "../../src/web/provider-contracts";
import { HudStack, HudSwitch } from "./hud";
import { api } from "./session";

/**
 * "Conversa com o Sonnet 5.5" in Avançado: the stronger model on the free conversation, inside the same caps. The
 * server keeps the switch with the caps. Nothing is drawn on a server without paid models.
 */
export function StrongConversation() {
  const [paid, setPaid] = useState<PaidUsage | null>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  // The POST reads the quotas too (the GET is the local telemetry only). It reads the balance, never calls a model.
  const read = async () => {
    const response = await api("/api/provider-usage", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    return response.ok ? (await response.json() as ProviderDashboard).paid ?? null : null;
  };
  useEffect(() => { void read().then(setPaid).catch(() => {}); }, []);

  const change = async (strong: boolean) => {
    setBusy(true);
    setNote("");
    try {
      // The caps may have changed in Uso since this tab was opened: only the switch is this tab's to change.
      const current = await read();
      const response = current && await api("/api/paid-settings", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...current.settings, strong }) });
      if (response && response.ok) setPaid(await response.json() as PaidUsage);
      else setNote("Não consegui salvar. Tente de novo.");
    } catch { setNote("Não consegui falar com o servidor."); }
    finally { setBusy(false); }
  };

  if (!paid?.strongModel) return null;
  return <HudStack gap={3}>
    <HudSwitch label="Conversa com o Sonnet 5.5" checked={paid.settings.strong} disabled={busy} onChange={(strong) => void change(strong)}
      description="Para testar: usa o modelo mais forte só na conversa livre, dentro das mesmas cotas. Custa cerca de 17 vezes mais: um teto de US$ 0,60 rende umas 35 respostas."/>
    {note && <p className="hud-text" role="status">{note}</p>}
  </HudStack>;
}

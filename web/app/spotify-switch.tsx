"use client";

import { useEffect, useState } from "react";
import { HudButton, HudStack, HudSwitch } from "./hud";
import { appShell } from "./app-shell";
import { desktopShell } from "./desktop-shell";
import { api } from "./session";

type Status = { enabled: boolean; connected: boolean };

const returned: Record<string, string> = {
  connected: "Spotify conectado.",
  denied: "A conexão foi recusada na página do Spotify.",
  invalid: "O pedido de conexão venceu ou não veio deste VOID. Tente de novo.",
  failed: "O Spotify não concluiu a conexão. Tente de novo.",
};

/**
 * "Spotify (uso pessoal)" in Avançado: the server keeps the switch (src/desktop/spotifyApi.ts). Without Spotify's
 * variables on the server the route does not exist and nothing is drawn.
 */
export function SpotifySwitch() {
  const [status, setStatus] = useState<Status>();
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const back = new URLSearchParams(window.location.search).get("spotify");
    if (back) {
      setNote(returned[back]);
      const url = new URL(window.location.href);
      url.searchParams.delete("spotify");
      window.history.replaceState(null, "", url);
    }
    const load = () => void api("/api/spotify", { cache: "no-store" }).then(async (response) => {
      if (response.ok) setStatus(await response.json() as Status);
    }).catch(() => {});
    load();
    // In the apps, Spotify's page opens in the browser: coming back here shows the new state.
    if (!appShell() && !desktopShell()) return;
    const returnedHere = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", returnedHere);
    // On the PC the window was never hidden: it only gets the focus back.
    window.addEventListener("focus", returnedHere);
    return () => {
      document.removeEventListener("visibilitychange", returnedHere);
      window.removeEventListener("focus", returnedHere);
    };
  }, []);

  const change = async (init: RequestInit) => {
    setBusy(true);
    try {
      const response = await api("/api/spotify", init);
      if (response.ok) setStatus(await response.json() as Status);
      else setNote("Não consegui salvar. Tente de novo.");
    } catch { setNote("Não consegui falar com o servidor."); }
    finally { setBusy(false); }
  };

  if (!status) return null;
  return <HudStack gap={3}>
    <HudSwitch label="Spotify (uso pessoal)" checked={status.enabled} disabled={busy}
      onChange={(enabled) => void change({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) })}
      description="Tocar, pausar, pular, volume e trocar de aparelho por voz. Recurso pessoal: a política da Spotify não permite assistentes de voz num produto."/>
    {status.enabled && <p className="hud-text hud-muted" role="status">{status.connected ? "Conta conectada." : "Conta não conectada."}</p>}
    {status.enabled && <div>{status.connected
      ? <HudButton variant="secondary" disabled={busy} onClick={() => void change({ method: "DELETE" })}>Desconectar</HudButton>
      : <HudButton variant="secondary" onClick={() => { window.location.href = "/api/spotify/connect"; }}>Conectar</HudButton>}</div>}
    {note && <p className="hud-text" role="status">{note}</p>}
  </HudStack>;
}

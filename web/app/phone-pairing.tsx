"use client";

import { useEffect, useState } from "react";
import { HudButton, HudDisclosure, HudStack } from "./hud";
import { api } from "./session";

type Device = { id: string; name: string; platform: string; lastSeenAt: number | null };
type Shown = { qr: string[]; expiresAt: number };

/** The QR as one SVG path in the inverted colors of the kit: dark modules on a light square, as cameras read best. */
function QrCode({ rows }: { rows: readonly string[] }) {
  const size = rows.length + 8;
  const path = rows.flatMap((row, y) => [...row].map((cell, x) => cell === "1" ? `M${x + 4} ${y + 4}h1v1h-1z` : "")).join("");
  return <svg viewBox={`0 0 ${size} ${size}`} width={240} height={240} role="img" aria-label="QR de pareamento do celular" shapeRendering="crispEdges">
    <rect width={size} height={size} style={{ fill: "var(--v-invert-bg)" }}/>
    <path d={path} style={{ fill: "var(--v-invert-fg)" }}/>
  </svg>;
}

/**
 * "Parear celular" in Avançado (docs/research/android-link.md): a single-use QR, valid for 5 minutes, that the Void
 * Link app reads once. The code inside it is gone after use or when it expires. Below it, the paired devices, each
 * with a button that revokes it.
 */
export function PhonePairing() {
  const [shown, setShown] = useState<Shown>();
  const [left, setLeft] = useState(0);
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const [removing, setRemoving] = useState<string>();

  const load = async () => {
    try {
      const response = await api("/api/desktop/devices");
      if (response.ok) setDevices((await response.json() as { devices: Device[] }).devices ?? []);
    } catch { /* The list is extra: pairing works without it. */ }
  };
  // On opening, and when the QR goes away (used or expired).
  useEffect(() => { if (!shown) void load(); }, [shown]);

  const remove = async (id: string) => {
    if (removing !== id) { setRemoving(id); return; }
    setRemoving(undefined);
    try {
      const response = await api(`/api/desktop/devices/${id}`, { method: "DELETE" });
      setNote(response.ok ? "Aparelho removido." : "Não consegui remover o aparelho. Tente de novo.");
    } catch { setNote("Não consegui falar com o servidor."); }
    await load();
  };

  useEffect(() => {
    if (!shown) return;
    const tick = () => {
      const seconds = Math.max(0, Math.round((shown.expiresAt - Date.now()) / 1000));
      setLeft(seconds);
      if (!seconds) { setShown(undefined); setNote("O QR venceu. Gere outro quando o app estiver aberto."); }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [shown]);

  const show = async () => {
    setBusy(true);
    setNote(undefined);
    try {
      const response = await api("/api/desktop/pairing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ qr: true }) });
      if (response.ok) setShown(await response.json() as Shown);
      else setNote("Não consegui gerar o QR. Tente de novo.");
    } catch { setNote("Não consegui falar com o servidor."); }
    finally { setBusy(false); }
  };

  return <HudDisclosure summary="Parear celular">
    <HudStack gap={3}>
      <p className="hud-text hud-muted">Abra o app Void Link no celular e leia o QR. Ele vale por 5 minutos e uma vez só; depois o celular fica pareado até você revogar.</p>
      {shown && <QrCode rows={shown.qr}/>}
      {shown && <p className="hud-text" role="status">Vence em {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}.</p>}
      <div><HudButton variant="secondary" disabled={busy} onClick={() => void show()}>{shown ? "Gerar outro QR" : "Mostrar QR"}</HudButton></div>
      {devices.map(({ id, name, platform, lastSeenAt }) => <div key={id}>
        <p className="hud-text">{name} ({platform === "android" ? "celular" : "PC"}), {lastSeenAt ? `último contato em ${new Date(lastSeenAt).toLocaleString("pt-BR")}` : "sem contato ainda"}</p>
        <HudButton variant="secondary" aria-label={`${removing === id ? "Confirmar a remoção de" : "Remover"} ${name}`} onClick={() => void remove(id)}>
          {removing === id ? "Confirmar remoção" : "Remover"}</HudButton>
      </div>)}
      {note && <p className="hud-text" role="status">{note}</p>}
    </HudStack>
  </HudDisclosure>;
}

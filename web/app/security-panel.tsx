"use client";

import { useEffect, useState, type FormEvent } from "react";
import { HudButton, HudDisclosure, HudField, HudStack } from "./hud";
import { forgetPasskey, passkeyKind, registerPasskey, type PasskeyKind } from "./passkey";
import { api } from "./session";

type Passkey = { id: string; name: string; synced: boolean; createdAt: number; lastUsedAt: number | null };
type Session = { id: string; method: "password" | "passkey"; device: string; createdAt: number; lastSeenAt: number; current: boolean };
type Access = { at: number; event: string; method: "password" | "passkey" | null; passkey: string | null; device: string; here: boolean };

const when = (at: number) => new Date(at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
const methods = { password: "senha", passkey: "passkey" } as const;
const events: Record<string, string> = {
  signed_in: "Entrou", refused: "Tentativa recusada", blocked: "Bloqueado por tentativas demais", signed_out: "Saiu",
  passkey_added: "Passkey cadastrada", passkey_removed: "Passkey removida", session_ended: "Sessão encerrada", others_ended: "Outras sessões encerradas",
};
const names: Record<PasskeyKind, string> = { hello: "Meu PC", fingerprint: "Meu celular", other: "Este aparelho" };

/** "Cadastrar este aparelho": the password again, then the system's own window. */
function Register({ kind, onDone }: { kind: PasskeyKind; onDone: () => void }) {
  const [name, setName] = useState(names[kind]);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !password || !name.trim()) return;
    setBusy(true);
    setError(undefined);
    const refused = await registerPasskey(name.trim(), password);
    setBusy(false);
    setPassword("");
    if (refused) setError(refused);
    else onDone();
  }

  return <form onSubmit={submit}><HudStack gap={3}>
    <input type="text" name="username" autoComplete="username" value="void" readOnly hidden/>
    <HudField label="Nome deste aparelho" name="device" autoComplete="off" maxLength={60} value={name} onChange={(event) => setName(event.target.value)}/>
    <HudField label="Sua senha" name="password" type="password" autoComplete="current-password" maxLength={512} value={password} error={error}
      hint="Pedida de novo para que ninguém cadastre um aparelho em uma sessão aberta." onChange={(event) => setPassword(event.target.value)}/>
    <div><HudButton type="submit" busy={busy} disabled={busy || !password || !name.trim()}>Cadastrar este aparelho</HudButton></div>
  </HudStack></form>;
}

/** Painel → Segurança (docs/auth.md): the devices with a passkey, the open sessions and the last accesses. */
export function SecurityPanel({ onDevices }: { onDevices: () => void }) {
  // Without a login (this computer only) there is nothing to manage.
  const [state, setState] = useState<"loading" | "off" | "ready" | "failed">("loading");
  const [available, setAvailable] = useState(false);
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [log, setLog] = useState<Access[]>([]);
  const [kind, setKind] = useState<PasskeyKind>();
  const [asking, setAsking] = useState<string>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const session = await api("/api/auth/session", { cache: "no-store" });
      if (!session.ok) throw new Error();
      if (!(await session.json() as { required: boolean }).required) { setState("off"); return; }
      const read = async (path: string) => {
        const response = await api("/api/auth/" + path, { cache: "no-store" });
        if (!response.ok) throw new Error();
        return response.json();
      };
      const [keys, open, accesses] = await Promise.all([read("passkeys"), read("sessions"), read("log")]);
      setAvailable(keys.available); setPasskeys(keys.passkeys); setSessions(open.sessions); setLog(accesses.log);
      setState("ready");
    } catch { setState("failed"); }
  }

  useEffect(() => {
    void load();
    void passkeyKind().then(setKind);
  }, []);

  /** The first click asks, the second does it. */
  async function confirmed(key: string, act: () => Promise<Response>, done: string) {
    if (asking !== key) { setAsking(key); return; }
    setAsking(undefined);
    setBusy(true);
    setNote("");
    let result = "Não consegui falar com o servidor.";
    try { result = (await act()).ok ? done : "Não consegui concluir. Tente de novo."; } catch { /* Said below. */ }
    // The list first: it already shows the change when the note says so.
    await load();
    setBusy(false);
    setNote(result);
  }

  const removePasskey = (id: string) => confirmed("passkey:" + id, async () => {
    const response = await api("/api/auth/passkeys/" + id, { method: "DELETE" });
    if (response.ok) forgetPasskey(id);
    return response;
  }, "Passkey removida. As sessões abertas por ela foram encerradas.");
  const endSession = (id: string) => confirmed("session:" + id, () => api("/api/auth/sessions/" + id, { method: "DELETE" }), "Sessão encerrada.");
  const endOthers = () => confirmed("others", () => api("/api/auth/sessions/end-others", { method: "POST",
    headers: { "Content-Type": "application/json" }, body: "{}" }), "Todas as outras sessões foram encerradas.");

  if (state === "loading") return <p className="hud-text hud-muted">Carregando…</p>;
  if (state === "failed") return <HudStack gap={3}>
    <p className="hud-text" role="alert">Não foi possível carregar a segurança.</p>
    <div><HudButton variant="secondary" onClick={() => void load()}>Tentar de novo</HudButton></div>
  </HudStack>;
  if (state === "off") return <p className="hud-text hud-muted">Este VOID não pede login, então não há aparelhos nem sessões para gerenciar.</p>;

  return <HudStack gap={5}>
    {note && <p className="hud-text" role="status">{note}</p>}
    <HudStack as="section" gap={3}>
      <h3 className="hud-label hud-muted">Aparelhos com passkey</h3>
      <p className="hud-text hud-muted">Uma passkey entra com a digital, o rosto ou o PIN do aparelho, que nunca saem dele. A senha continua valendo. Trocar a senha desliga todas as passkeys.</p>
      {!!passkeys.length && <ul className="memory-list">{passkeys.map(({ id, name, synced, createdAt, lastUsedAt }) => <li key={id}>
        <div>
          <p>{name}</p>
          <span className="hud-text hud-muted">{synced ? "Sincronizada na conta do aparelho" : "Só neste aparelho"} · cadastrada em {when(createdAt)} · {lastUsedAt ? "usada em " + when(lastUsedAt) : "ainda não usada"}</span>
        </div>
        <HudButton variant="secondary" disabled={busy} aria-label={(asking === "passkey:" + id ? "Confirmar a remoção de " : "Remover ") + name}
          onClick={() => void removePasskey(id)}>{asking === "passkey:" + id ? "Confirmar" : "Remover"}</HudButton>
      </li>)}</ul>}
      {!passkeys.length && <p className="hud-text">Nenhum aparelho cadastrado.</p>}
      {available && kind && <HudDisclosure key={passkeys.length} summary="Cadastrar este aparelho">
        <Register kind={kind} onDone={() => void load().then(() => setNote("Aparelho cadastrado. Na próxima vez, entre sem a senha."))}/>
      </HudDisclosure>}
      {!available && <p className="hud-text hud-muted">O cadastro está desligado neste endereço. A senha funciona normalmente.</p>}
      {available && !kind && <p className="hud-text hud-muted">Este navegador não consegue cadastrar uma passkey. No PC, configure antes o PIN do Windows Hello; no celular, o bloqueio de tela.</p>}
      <p className="hud-text hud-muted">Remover uma passkey não despareia o celular do Void Link.</p>
      <div><HudButton variant="secondary" onClick={onDevices}>Ver aparelhos pareados</HudButton></div>
    </HudStack>
    <HudStack as="section" gap={3}>
      <h3 className="hud-label hud-muted">Sessões abertas</h3>
      <ul className="memory-list">{sessions.map(({ id, device, method, createdAt, lastSeenAt, current }) => <li key={id}>
        <div>
          <p>{device}{current && " (esta sessão)"}</p>
          <span className="hud-text hud-muted">entrou com {methods[method]} em {when(createdAt)} · vista em {when(lastSeenAt)}</span>
        </div>
        {!current && <HudButton variant="secondary" disabled={busy} aria-label={(asking === "session:" + id ? "Confirmar o encerramento de " : "Encerrar ") + device}
          onClick={() => void endSession(id)}>{asking === "session:" + id ? "Confirmar" : "Encerrar"}</HudButton>}
      </li>)}</ul>
      <p className="hud-text hud-muted">Quem entrou antes da versão 0.4.34 não aparece na lista. O botão abaixo encerra essas sessões também.</p>
      <div><HudButton variant={asking === "others" ? "confirm" : "destructive"} disabled={busy} onClick={() => void endOthers()}>
        {asking === "others" ? "Confirmar: encerrar todas as outras" : "Encerrar todas as outras"}</HudButton></div>
    </HudStack>
    <HudDisclosure summary="Acessos recentes">
      <ul className="memory-list">{log.map(({ at, event, method, passkey, device, here }, index) => <li key={at + ":" + index}>
        <div>
          <p>{events[event] ?? event}{method && ` · ${methods[method]}${passkey ? " " + passkey : ""}`}</p>
          <span className="hud-text hud-muted">{when(at)} · {device} · {here ? "desta rede" : "de outra rede"}</span>
        </div>
      </li>)}</ul>
    </HudDisclosure>
  </HudStack>;
}

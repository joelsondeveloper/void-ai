"use client";

import { useEffect, useState } from "react";
import { appShell } from "./app-shell";
import { desktopShell } from "./desktop-shell";
import { HudButton, HudStack, HudSwitch } from "./hud";
import { secretaryPost } from "./secretary-card";
import { api } from "./session";
import type { SecretaryService } from "../../src/secretary/SecretaryService.ts";

type Overview = Awaited<ReturnType<SecretaryService["overview"]>>;

/** Painel › Secretário: what is coming, what had no answer, the list and the hours. Everything here can also be said. */
export function SecretaryPanel({ onChange }: { onChange: () => void }) {
  const [state, setState] = useState<Overview | "loading" | "failed">("loading");
  const [asking, setAsking] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [permission, setPermission] = useState<string>();
  const [lockText, setLockText] = useState<boolean>();

  async function load() {
    try {
      const response = await api("/api/secretary", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setState(await response.json() as Overview);
    } catch { setState("failed"); }
  }
  useEffect(() => {
    void load();
    // In the apps the system's notification comes with the app itself.
    setLockText(desktopShell()?.lockText);
    if (typeof Notification === "function" && !desktopShell() && !appShell()) setPermission(Notification.permission);
  }, []);

  async function change(part: string, body: object, done: string) {
    setBusy(true);
    setNote("");
    let result = "Não consegui concluir. Tente de novo.";
    try {
      const reply = await secretaryPost<{ ok?: boolean; text?: string }>(part, body);
      result = reply.ok === false ? "Isso já tinha mudado em outro aparelho." : reply.text || done;
    } catch { /* Said below. */ }
    await load();
    onChange();
    setBusy(false);
    setNote(result);
  }
  /** The first click asks, the second does it. */
  const confirmed = (key: string, act: () => Promise<void>) => {
    if (asking !== key) { setAsking(key); return; }
    setAsking("");
    void act();
  };

  if (state === "loading") return <p className="hud-text hud-muted">Carregando…</p>;
  if (state === "failed") return <HudStack gap={3}>
    <p className="hud-text" role="alert">Não foi possível carregar o secretário.</p>
    <div><HudButton variant="secondary" onClick={() => void load()}>Tentar de novo</HudButton></div>
  </HudStack>;
  const { enabled, quiet, hours, reminders, unanswered, tasks } = state;
  const locked = busy || !enabled;

  return <HudStack gap={5}>
    {!enabled && <p className="hud-text" role="status">Esta é uma prévia: aqui o secretário não grava nem avisa.</p>}
    {note && <p className="hud-text" role="status">{note}</p>}
    <HudSwitch label="Não perturbe" checked={!!quiet} disabled={locked} onChange={(on) => void change("quiet", { on }, "")}
      description={quiet ? `Ligado até ${quiet.replace(/^hoje, /, "")}. O importante ainda fala.` : "Segura os avisos e junta tudo num só. O importante ainda fala."}/>
    {!!unanswered.length && <HudStack as="section" gap={3}>
      <h3 className="hud-label hud-muted">Sem resposta</h3>
      <ul className="memory-list">{unanswered.map(({ key, text, when, missed }) => <li key={key}>
        <div><p>{text}</p><span className="hud-text hud-muted">{when}{missed && " · não foi avisado: nenhum aparelho podia avisar"}</span></div>
        <HudButton variant="secondary" disabled={locked} aria-label={"Feito: " + text} onClick={() => void change("answer", { key, answer: "done" }, "Certo, feito.")}>Feito</HudButton>
      </li>)}</ul>
    </HudStack>}
    <HudStack as="section" gap={3}>
      <h3 className="hud-label hud-muted">Próximos lembretes</h3>
      {reminders.length ? <ul className="memory-list">{reminders.map(({ id, text, when, repeats, important, waiting }) => <li key={id}>
        <div><p>{text}</p><span className="hud-text hud-muted">{[when, waiting && "ainda não avisado", repeats, important && "importante"].filter(Boolean).join(" · ")}</span></div>
        <HudButton variant="secondary" disabled={locked} aria-label={(asking === id ? "Confirmar o cancelamento de " : "Cancelar ") + text}
          onClick={() => confirmed(id, () => change("reminders", { id, action: "cancel" }, "Lembrete cancelado."))}>{asking === id ? "Confirmar" : "Cancelar"}</HudButton>
      </li>)}</ul> : <p className="hud-text">Nenhum. Diga, por exemplo: “me lembra de tomar o remédio às 15h”.</p>}
    </HudStack>
    <HudStack as="section" gap={3}>
      <h3 className="hud-label hud-muted">Tarefas</h3>
      {tasks.length ? <ul className="memory-list">{tasks.map(({ id, title, due, priority }) => <li key={id}>
        <div><p>{title}</p>{(due || priority) && <span className="hud-text hud-muted">{[priority && "prioridade de hoje", due].filter(Boolean).join(" · ")}</span>}</div>
        <HudButton variant="secondary" disabled={locked} aria-label={"Concluir " + title} onClick={() => void change("tasks", { id, status: "done" }, "Tarefa concluída.")}>Concluir</HudButton>
      </li>)}</ul> : <p className="hud-text">Lista vazia. Diga: “anota na lista: comprar pão”.</p>}
    </HudStack>
    <HudStack as="section" gap={3}>
      <h3 className="hud-label hud-muted">Seus horários</h3>
      <p className="hud-text">{hours}</p>
      <p className="hud-text hud-muted">Mude falando: “meu turno mudou para 14h às 22h”, “amanhã eu folgo”, “durmo da meia-noite às 8h”. No trabalho e no trajeto o VOID só notifica; o importante fala.</p>
    </HudStack>
    <HudStack as="section" gap={3}>
      <h3 className="hud-label hud-muted">Neste aparelho</h3>
      <p className="hud-text hud-muted">{lockText === undefined
        ? "O aviso toca com o VOID aberto. Com vários abertos, só um fala, de preferência o que você está usando."
        : "Com o VOID aberto ou na bandeja, ele fala. Se não puder falar, e também com a página fechada ou o Link pausado, chega uma notificação do Windows com Feito e Adiar. Para isso, este PC precisa estar pareado em Ver status, no ícone da bandeja."}</p>
      {lockText !== undefined && <HudSwitch label="Mostrar o texto na tela bloqueada" checked={lockText}
        onChange={(on) => { desktopShell()?.report({ type: "lock-text", on }); setLockText(on); }}
        description={lockText ? "Com o PC bloqueado, a notificação mostra o lembrete." : "Com o PC bloqueado, aparece só “Lembrete do VOID”."}/>}
      {permission === "default" && <div><HudButton variant="secondary" onClick={() => void Notification.requestPermission().then((answer) => { setPermission(answer); onChange(); })}>Permitir notificações</HudButton></div>}
      {permission === "denied" && <p className="hud-text hud-muted">As notificações estão bloqueadas neste navegador. Durante o trabalho, o aviso aparece só na página.</p>}
    </HudStack>
  </HudStack>;
}

"use client";

// The screens of the voiceprint's sync (owner-sync.ts): its own consent, the code for a new device, who has a copy, and
// stopping. The text is in docs/voice-owner-consent.md; `syncConsent` names its version.
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { readCode, showCode, type SyncDevice, type SyncStatus } from "../../src/web/owner-sync.ts";
import { HudAlert, HudButton, HudField, HudStack } from "./hud";
import type { OwnerRecord } from "./owner-store.ts";
import { ownerSync } from "./owner-sync.ts";

type Step = { kind: "consent" } | { kind: "join" } | { kind: "code"; code: string; expiresAt: number } | { kind: "stop" } | { kind: "erase" };

const seen = (at: number) => new Date(at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const failed = (error: unknown) => error instanceof Error ? error.message : "Algo deu errado. Tente de novo.";

export function OwnerSyncPanel({ record, available, onJoined, onEraseAccount }: {
  record: OwnerRecord | undefined;
  /** False on a phone in turn mode: there the voiceprint has no use, but the account's can still be erased. */
  available: boolean;
  onJoined: (record: OwnerRecord) => void;
  /** Erases the account's voiceprint from a device that does not share it. */
  onEraseAccount: (group: string) => void;
}) {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const look = useCallback(async () => {
    try { setStatus(await ownerSync.status()); }
    catch (reason) { setStatus(null); setError(failed(reason)); }
  }, []);
  // Again when the voiceprint here changes: the state on the server did too.
  useEffect(() => { void look(); }, [look, record]);

  // The code leaves the screen when it is no longer good, and the list shows the device that used it.
  useEffect(() => {
    if (step?.kind !== "code") return;
    const over = setTimeout(() => setStep(null), Math.max(0, step.expiresAt - Date.now()));
    const looking = setInterval(() => void look(), 5_000);
    return () => { clearTimeout(over); clearInterval(looking); };
  }, [step, look]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (reason) { setError(failed(reason)); }
    finally { setBusy(false); }
  }
  const go = (next: Step | null) => { setStep(next); setError(""); setNotice(""); };
  const cancel = <HudButton variant="secondary" disabled={busy} onClick={() => go(null)}>Agora não</HudButton>;

  const link = ownerSync.link();
  const account = status?.state === "active" ? status : undefined;
  const list = (devices: SyncDevice[], note: (device: SyncDevice) => string) => <ul className="hud-text owner-consent">
    {devices.map((device) => <li key={device.id}>{device.label}{device.id === link?.device ? " (este)" : ""} · {note(device)}</li>)}</ul>;

  let content: ReactNode;
  if (step?.kind === "consent" && record) content = <>
    <h4 className="hud-label">Usar a sua voz em todos os seus aparelhos</h4>
    <p className="hud-text">Hoje a impressão da sua voz fica só neste aparelho. Se você ligar isto, <b>ela passa a sair daqui, sempre cifrada</b>.</p>
    <ul className="hud-text owner-consent">
      <li><b>É um dado biométrico,</b> sensível pela Lei Geral de Proteção de Dados (LGPD). Por isso este pedido é separado, e o VOID funciona igual sem ele.</li>
      <li><b>O que sai:</b> 192 números da impressão e a data do cadastro, embaralhados por uma chave que só os seus aparelhos têm. <b>Nenhum áudio.</b></li>
      <li><b>O servidor do VOID</b> guarda o pacote fechado, na sua conta, com a versão do modelo. Ele não tem a chave e não consegue ler os números.</li>
      <li><b>Para quê:</b> só para cada aparelho seu diferenciar a sua voz das outras. <b>Não é senha:</b> ações sensíveis continuam pedindo confirmação na tela.</li>
      <li><b>Para adicionar um aparelho,</b> você entra na sua conta nele e digita um código mostrado aqui.</li>
      <li><b>O risco que fica:</b> se o próprio site do VOID for adulterado, a chave pode ser lida. E voz não se troca como senha.</li>
      <li><b>Você manda:</b> <b>Apagar minha voz</b> passa a valer para o servidor e para todos os aparelhos. Um aparelho desligado apaga quando voltar à internet e abrir o VOID; depois de 7 dias sem contato, ele para de usar a impressão. As cópias de segurança do banco guardam o pacote fechado até vencerem.</li>
    </ul>
    <div className="owner-actions">
      <HudButton variant="primary" busy={busy} disabled={busy} onClick={() => void run(async () => {
        await ownerSync.start(record);
        setStep(null); setNotice("Pronto: sua voz está sincronizada. Agora adicione o outro aparelho.");
        await look();
      })}>Concordo e quero sincronizar</HudButton>{cancel}
    </div>
  </>;
  else if (step?.kind === "join") content = <>
    <p className="hud-text">No aparelho que já tem a sua voz, abra <b>Configurações › Voz › Voz do dono</b> e toque em <b>Adicionar aparelho</b>. Digite aqui o código que aparecer.</p>
    <p className="hud-text">A impressão da sua voz, um dado biométrico, <b>ficará guardada também neste aparelho</b>, cifrada. Ela não é senha, e <b>Apagar minha voz</b> vale para todos.{record ? " Ela substitui a que está neste aparelho." : ""}</p>
    <form className="owner-voice" onSubmit={(event) => { event.preventDefault(); void run(async () => {
      const code = readCode(typed);
      if (!code) throw new Error("O código tem 16 letras e números. Confira e tente de novo.");
      const joined = await ownerSync.join(code);
      setTyped(""); setStep(null); onJoined(joined);
    }); }}>
      <HudField label="Código do outro aparelho" value={typed} onChange={(event) => setTyped(event.currentTarget.value)}
        autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXX-XXXX-XXXX-XXXX" maxLength={32}/>
      <div className="owner-actions"><HudButton type="submit" variant="primary" busy={busy} disabled={busy}>Concordo e quero usar aqui</HudButton>{cancel}</div>
    </form>
  </>;
  else if (step?.kind === "code") content = <>
    <p className="hud-text">No outro aparelho, entre na sua conta, abra <b>Voz do dono</b>, toque em <b>Usar a voz da minha conta</b> e digite:</p>
    <p className="owner-phrase" aria-label="Código"><b>{showCode(step.code)}</b></p>
    <p className="hud-text hud-muted">Vale uma vez, até {new Date(step.expiresAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}. Não mande por mensagem: quem tiver o código e a sua conta recebe a impressão.</p>
    <div className="owner-actions"><HudButton variant="secondary" onClick={() => go(null)}>Fechar</HudButton></div>
  </>;
  else if (link) content = <>
    <p className="hud-text">Sua voz está sincronizada, cifrada, entre os seus aparelhos.{link.unsent ? " O cadastro novo ainda não chegou ao servidor; o VOID tenta de novo sozinho." : ""}</p>
    <div className="owner-actions">
      <HudButton variant="secondary" busy={busy} disabled={busy} onClick={() => void run(async () => { setStep({ kind: "code", ...await ownerSync.invite() }); })}>Adicionar aparelho</HudButton>
      <HudButton variant="secondary" disabled={busy} onClick={() => go({ kind: "stop" })}>Parar de sincronizar</HudButton>
    </div>
  </>;
  else if (account) content = <>
    <p className="hud-text">Há uma voz sincronizada na sua conta{available ? ", mas não neste aparelho" : ""}.</p>
    <div className="owner-actions">
      {available && <HudButton variant="secondary" disabled={busy} onClick={() => go({ kind: "join" })}>Usar a voz da minha conta</HudButton>}
      <HudButton variant="destructive" disabled={busy} onClick={() => go({ kind: "erase" })}>Apagar da conta e de todos</HudButton>
    </div>
  </>;
  else if (record && status) content = <div className="owner-actions">
    <HudButton variant="secondary" onClick={() => go({ kind: "consent" })}>Usar em todos os meus aparelhos</HudButton></div>;

  return <HudStack gap={3} className="owner-sync">
    {content}
    {(step?.kind === "code" || (link && !step)) && !!account?.devices.length && list(account.devices, (device) => "visto em " + seen(device.seenAt))}
    {step?.kind === "stop" && <HudAlert tone="decisao" title="Parar de sincronizar a sua voz?" actions={<>
      <HudButton variant="confirm" disabled={busy} onClick={() => void run(async () => { await ownerSync.stop(); setStep(null); setNotice("Sincronização desligada. O servidor apagou o pacote."); await look(); })}>Parar</HudButton>{cancel}
    </>}>O servidor apaga o pacote dele. <b>Cada aparelho continua com a sua cópia</b>, e daí em diante você apaga em cada um. Para apagar em todos, use Apagar minha voz.</HudAlert>}
    {step?.kind === "erase" && account?.group && <HudAlert tone="decisao" title="Apagar sua voz da conta e de todos os aparelhos?" actions={<>
      <HudButton variant="confirm" disabled={busy} onClick={() => { setStep(null); onEraseAccount(account.group!); }}>Apagar de vez</HudButton>{cancel}
    </>}>O pacote sai do servidor agora. Cada aparelho apaga a cópia dele quando abrir o VOID com internet.</HudAlert>}
    {!!status?.erasing.length && <><p className="hud-text">Ainda não confirmaram que apagaram a sua voz:</p>{list(status.erasing, (device) => "visto em " + seen(device.seenAt))}</>}
    {notice && <p className="hud-text" role="status">{notice}</p>}
    {error && <p className="hud-text" role="alert">{error}</p>}
  </HudStack>;
}

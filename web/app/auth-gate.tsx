"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { ApiError } from "../../src/web/contracts";
import { Console } from "./console";
import { enterWithPasskey, passkeyKind, passkeySupported, passkeyUsedHere, type PasskeyKind } from "./passkey";
import { signedOutEvent } from "./session";
import { HudButton } from "./hud";
import { Icon } from "./icons";
import { VoidCore } from "./void-core";

type Gate = { view: "checking" } | { view: "login"; passkeys: boolean } | { view: "unavailable"; message: string } | { view: "in"; required: boolean };

const unreachable = "Não consegui falar com o servidor.";

async function refusal(response: Response) {
  const failure = await response.json().catch(() => null) as ApiError | null;
  return failure?.error?.message ?? "O servidor recusou a solicitação.";
}

const silent = () => 0;
const nothing = () => {};

const passkeyLabels: Record<PasskeyKind, string> = { hello: "Entrar com o Windows Hello", fingerprint: "Entrar com a digital", other: "Entrar com passkey" };

/**
 * The login screen: the particle core at rest and one field. Where passkeys work, a button too: first where one was
 * used before, below the password elsewhere. The password is always there.
 */
function Login({ unavailable, passkeys, onEnter, onRetry }: { unavailable: string | null; passkeys: boolean; onEnter: () => void; onRetry: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [passkey, setPasskey] = useState<{ label: string; first: boolean }>();
  const field = useRef<HTMLInputElement>(null), button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!passkeys || !passkeySupported()) { setPasskey(undefined); return; }
    let gone = false;
    void passkeyKind().then((kind) => { if (!gone) setPasskey({ label: passkeyLabels[kind ?? "other"], first: !!kind && passkeyUsedHere() }); });
    return () => { gone = true; };
  }, [passkeys]);
  // Unless something was already being typed.
  useEffect(() => { if (passkey?.first && !field.current?.value) button.current?.focus(); }, [passkey]);

  async function enterByPasskey() {
    if (busy) return;
    setBusy(true);
    setError("");
    const refused = await enterWithPasskey();
    setBusy(false);
    if (!refused) { onEnter(); return; }
    setError(refused);
    field.current?.focus();
  }

  async function enter(event: FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }) });
      if (response.ok) { onEnter(); return; }
      setPassword("");
      setError(await refusal(response));
    } catch { setError(unreachable); }
    finally { setBusy(false); }
  }

  const byPasskey = passkey && <HudButton ref={button} variant={passkey.first ? "primary" : "quiet"} disabled={busy}
    onClick={() => void enterByPasskey()}>{passkey.label}</HudButton>;

  return <><VoidCore mode="sleep" tone="neutro" dim="2d" docked={false} level={silent} sound={false} onUndock={nothing}/>
    <main className="focus-shell login-shell" data-passkey={!unavailable && !!passkey}>
      <header className="focus-top"><h1 className="focus-brand">VOID</h1></header>
      <div className="focus-caption-wrap">
        <p className="focus-caption" role="alert">{unavailable ?? error}</p>
      </div>
      {unavailable ? <div className="focus-bar login-retry"><button type="button" className="focus-tool" onClick={onRetry}>Tentar de novo</button></div>
        : <div className="login-ways">{passkey?.first && byPasskey}<form className="focus-bar" onSubmit={enter}>
          {/* For password managers: one user, one password. */}
          <input type="text" name="username" autoComplete="username" value="void" readOnly hidden/>
          <label htmlFor="login-password" className="sr-only">Senha</label>
          <input ref={field} id="login-password" name="password" type="password" autoComplete="current-password" placeholder="Senha"
            autoFocus maxLength={512} value={password} onChange={(event) => setPassword(event.target.value)}/>
          <button type="submit" className="focus-send" aria-label="Entrar" disabled={busy || !password}><Icon name="arrow" size={18}/></button>
        </form>{!passkey?.first && byPasskey}</div>}
    </main></>;
}

/** Shows the console only to a signed-in browser, or where this server asks for no login. */
export function AuthGate() {
  const [gate, setGate] = useState<Gate>({ view: "checking" });

  const check = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/session", { cache: "no-store" });
      if (response.ok) {
        const data = await response.json() as { required?: boolean };
        setGate({ view: "in", required: data.required === true });
      } else if (response.status === 401) {
        const data = await response.json().catch(() => null) as { passkeys?: boolean } | null;
        setGate({ view: "login", passkeys: data?.passkeys === true });
      }
      else setGate({ view: "unavailable", message: await refusal(response) });
    } catch { setGate({ view: "unavailable", message: unreachable }); }
  }, []);

  useEffect(() => {
    void check();
    // Asked again: only the server knows whether passkeys work at this address.
    const out = () => void check();
    window.addEventListener(signedOutEvent, out);
    return () => window.removeEventListener(signedOutEvent, out);
  }, [check]);

  const signOut = useCallback(async () => {
    const response = await fetch("/api/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    if (!response.ok && response.status !== 401) throw new Error(await refusal(response));
    await check();
  }, [check]);

  if (gate.view === "checking") return null;
  if (gate.view === "in") return <Console onSignOut={gate.required ? signOut : undefined}/>;
  return <Login unavailable={gate.view === "unavailable" ? gate.message : null} passkeys={gate.view === "login" && gate.passkeys} onEnter={() => void check()} onRetry={() => void check()}/>;
}

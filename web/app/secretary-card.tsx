"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { appShell } from "./app-shell";
import { desktopEvent, desktopShell, pageAway } from "./desktop-shell";
import { HudButton } from "./hud";
import { graceMs, SecretaryClock, type NoticeAnswer, type NoticeCard } from "./secretary-clock";
import { api } from "./session";
import type { VoiceController } from "./voice-controller";
import { touchDevice } from "./voice-input";

export async function secretaryPost<T>(part: string, body: object): Promise<T> {
  const response = await api("/api/secretary/" + part, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error("secretary " + response.status);
  return response.json() as Promise<T>;
}

/** The apps let the page speak by itself; a browser only after the first click or key. */
const mayPlay = () => !!desktopShell() || !!appShell() || navigator.userActivation?.hasBeenActive !== false;

/** It was tried here and did not appear: until the page is opened again, another device tells. */
let noticeFailed = false;

/** Not in the apps (theirs is given by the app itself: docs/secretary-devices.md), nor on phones, whose browsers only notify from a service worker. */
const mayNotify = () => !noticeFailed && !desktopShell() && !appShell() && !/Android|iPhone|iPad/.test(navigator.userAgent) &&
  typeof Notification === "function" && Notification.permission === "granted";

/** Whether the system showed it. No word from the system counts as no: a repeated notice is better than a lost one. */
function systemNotice(text: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      // No tag: with one, a second notice would replace the first without a sound, or without showing at all.
      const notice = new Notification("VOID", { body: text, icon: "/icon.svg" });
      const timer = setTimeout(() => { notice.close(); resolve(false); }, 5_000);
      const end = (shown: boolean) => { clearTimeout(timer); resolve(shown); };
      notice.onshow = () => end(true);
      notice.onerror = () => end(false);
    } catch { resolve(false); }
  }).then((shown) => { noticeFailed = !shown; return shown; });
}

/**
 * The notices of the secretary on this page. `busy`: VOID is hearing a sentence, thinking or speaking. `turn`: changes
 * when a conversation turn ends, which may have created, moved or answered a reminder.
 */
export function useSecretary({ voice, busy, turn, voiceReady }: {
  voice: { readonly current: VoiceController | undefined }; busy: boolean; turn: string; voiceReady: boolean }) {
  const [card, setCard] = useState<NoticeCard>();
  const clock = useRef<SecretaryClock>(undefined);
  const used = useRef(-Infinity);
  const isBusy = useEffectEvent(() => busy);

  useEffect(() => {
    // Opening the page is using it. The PC app opens by itself with Windows, so there it takes a click or a word.
    if (!desktopShell()) used.current = performance.now();
    const device = crypto.randomUUID();
    const current = clock.current = new SecretaryClock({
      device, post: secretaryPost, busy: () => isBusy(), show: setCard, canNotify: mayNotify, notify: systemNotice, locked: () => desktopShell()?.locked === true,
      grace: () => graceMs(performance.now() - used.current, touchDevice()),
      canSpeak: () => mayPlay() && !!voice.current?.canAnnounce(),
      speak: (token, text) => voice.current?.announce(token, device, text),
    });
    const sync = () => { if (!pageAway()) void current.sync(); };
    const touched = () => { used.current = performance.now(); };
    // After the page's own handlers: "Feito" on a silent card answers it, and must not make it speak first.
    const allowed = () => { touched(); current.nudge(); };
    let locked = desktopShell()?.locked === true;
    const lock = () => {
      const now = desktopShell()?.locked === true;
      // Whoever unlocked it is here: no waiting for another device.
      if (locked && !now) { used.current = performance.now(); current.unlocked(); }
      locked = now;
    };
    void current.sync();
    const hourly = setInterval(sync, 3_600_000);
    window.addEventListener("focus", sync);
    window.addEventListener(desktopEvent, lock);
    window.addEventListener("online", sync);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("pointerdown", touched, true);
    window.addEventListener("click", allowed);
    window.addEventListener("keyup", allowed);
    return () => {
      clearInterval(hourly);
      window.removeEventListener("focus", sync);
      window.removeEventListener(desktopEvent, lock);
      window.removeEventListener("online", sync);
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("pointerdown", touched, true);
      window.removeEventListener("click", allowed);
      window.removeEventListener("keyup", allowed);
      current.dispose(); clock.current = undefined;
    };
  }, [voice]);

  const lastTurn = useRef(turn);
  useEffect(() => {
    if (!turn || turn === lastTurn.current) return;
    lastTurn.current = turn;
    used.current = performance.now();
    void clock.current?.sync();
  }, [turn]);
  useEffect(() => { if (!busy) clock.current?.nudge(); }, [busy, voiceReady]);

  return { card, listen: () => clock.current?.listen(), sync: () => clock.current?.sync(),
    answer: (answer: NoticeAnswer) => clock.current?.answer(answer) ?? Promise.resolve(false) };
}

/** What VOID has just said, or could not say here. It stays until someone answers, on this device or on another. */
export function SecretaryCard({ card, canListen, listen, answer }: { card: NoticeCard | undefined; canListen: boolean;
  listen: () => unknown; answer: (answer: NoticeAnswer) => Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [card]);
  if (!card) return null;
  const reply = async (value: NoticeAnswer) => {
    setBusy(true);
    setFailed(!await answer(value));
    setBusy(false);
  };
  return <section className="secretary-card" aria-label="Aviso do secretário">
    <p role="status">{card.text}</p>
    {failed && <p className="hud-text hud-muted" role="alert">Não consegui falar com o servidor. Tente de novo.</p>}
    <div className="secretary-actions">
      {card.silent && canListen && <HudButton disabled={busy} onClick={() => listen()}>Ouvir</HudButton>}
      <HudButton variant="secondary" disabled={busy} onClick={() => void reply("done")}>Feito</HudButton>
      <HudButton variant="secondary" disabled={busy} onClick={() => void reply("snoozed")}>Adiar 10 min</HudButton>
      <HudButton variant="secondary" disabled={busy} onClick={() => void reply("ignored")}>Dispensar</HudButton>
    </div>
  </section>;
}

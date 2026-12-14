import assert from "node:assert/strict";
import test from "node:test";
import { awakeLeft, initialVoice, noticeText, stateOf, transition, VoiceMachine, type VoiceEvent, type VoiceSnapshot } from "../src/web/voice-state.ts";

const idleMs = 300_000;
/** A fake clock: every event takes its time from here. */
const clock = () => {
  let now = 1_000;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
};
const run = (events: VoiceEvent[], start: VoiceSnapshot = initialVoice()) =>
  events.reduce((snapshot, event) => transition(snapshot, event).next, start);
const pc = (at: number, by: "clique" | "automatico" = "automatico") => ({ type: "ligar", by, at, idleMs, touch: false }) as const;
const phone = (at: number, by: "clique" | "automatico" = "clique") => ({ type: "ligar", by, at, idleMs, touch: true }) as const;

test("voice state · starts off; the microphone opening by itself is dormindo, a click is acordado", () => {
  const t = clock();
  assert.equal(stateOf(initialVoice()), "desligado");
  assert.equal(stateOf(run([pc(t.now())])), "dormindo");
  const clicked = run([pc(t.now(), "clique")]);
  assert.equal(stateOf(clicked), "acordado");
  assert.equal(clicked.awakeUntil, t.now() + idleMs);
});

test("voice state · desligado: a click wakes, a typed message thinks and comes back off, a phrase does nothing", () => {
  const t = clock();
  const off = initialVoice();
  assert.equal(transition(off, { type: "frase", wake: true, at: t.now(), idleMs }).send, false);
  assert.equal(stateOf(run([{ type: "acordar", by: "wake", until: t.now() + idleMs }])), "desligado");
  const typed = run([{ type: "processando", on: true, at: t.now(), idleMs }]);
  assert.equal(stateOf(typed), "pensando");
  const spoken = run([{ type: "processando", on: false, at: t.now(), idleMs }, { type: "falando", on: true, at: t.now(), idleMs }], typed);
  assert.equal(stateOf(spoken), "falando");
  assert.equal(stateOf(run([{ type: "falando", on: false, at: t.now(), idleMs }], spoken)), "desligado");
});

test("voice state · dormindo: “void” in the phrase wakes and sends; without it stays asleep with a notice, never silent", () => {
  const t = clock();
  const asleep = run([pc(t.now())]);
  const refused = transition(asleep, { type: "frase", wake: false, at: t.now(), idleMs });
  assert.equal(refused.send, false);
  assert.equal(refused.to, "dormindo");
  assert.equal(refused.next.notice, "dormindo");
  assert.equal(noticeText.dormindo, "Dormindo — diga “void” ou clique no microfone");
  const woke = transition(refused.next, { type: "frase", wake: true, at: t.now(), idleMs });
  assert.equal(woke.send, true);
  assert.equal(woke.to, "acordado");
  assert.equal(woke.next.notice, "");
  assert.equal(woke.next.awakeUntil, t.now() + idleMs);
});

test("voice state · dormindo: a click on the microphone wakes", () => {
  const t = clock();
  const step = transition(run([pc(t.now())]), { type: "acordar", by: "clique", until: t.now() + idleMs });
  assert.equal(step.from, "dormindo");
  assert.equal(step.to, "acordado");
});

test("voice state · acordado: every phrase is sent and renews the window", () => {
  const t = clock();
  const awake = run([pc(t.now(), "clique")]);
  t.advance(120_000);
  const step = transition(awake, { type: "frase", wake: false, at: t.now(), idleMs });
  assert.equal(step.send, true);
  assert.equal(step.to, "acordado");
  assert.equal(step.next.awakeUntil, t.now() + idleMs);
});

test("voice state · pensando and falando come back to acordado, renewed; the countdown is held meanwhile", () => {
  const t = clock();
  let s = run([pc(t.now(), "clique"), { type: "frase", wake: false, at: t.now(), idleMs }]);
  s = run([{ type: "processando", on: true, at: t.now(), idleMs }], s);
  assert.equal(stateOf(s), "pensando");
  t.advance(400_000);
  assert.equal(awakeLeft(s, t.now(), idleMs), idleMs, "held while working");
  s = run([{ type: "tick", at: t.now() }], s);
  assert.equal(stateOf(s), "pensando", "the clock does not end the window while VOID works");
  s = run([{ type: "falando", on: true, at: t.now(), idleMs }, { type: "processando", on: false, at: t.now(), idleMs }], s);
  assert.equal(stateOf(s), "falando");
  s = run([{ type: "falando", on: false, at: t.now(), idleMs }], s);
  assert.equal(stateOf(s), "acordado");
  assert.equal(s.awakeUntil, t.now() + idleMs);
});

test("voice state · a typed message while dormindo comes back dormindo: typing does not send the room", () => {
  const t = clock();
  const s = run([pc(t.now()), { type: "processando", on: true, at: t.now(), idleMs }, { type: "processando", on: false, at: t.now(), idleMs }]);
  assert.equal(stateOf(s), "dormindo");
  assert.equal(s.awakeUntil, 0);
});

test("voice state · the end of the window goes to dormindo with the microphone still open, not to desligado", () => {
  const t = clock();
  let s = run([pc(t.now(), "clique")]);
  t.advance(idleMs - 1);
  s = run([{ type: "tick", at: t.now() }], s);
  assert.equal(stateOf(s), "acordado");
  t.advance(1);
  s = run([{ type: "tick", at: t.now(), talking: true }], s);
  assert.equal(stateOf(s), "acordado", "not in the middle of a sentence");
  s = run([{ type: "tick", at: t.now() }], s);
  assert.equal(stateOf(s), "dormindo");
  assert.equal(s.mic, true);
  assert.equal(s.awakeUntil, 0);
});

test("voice state · “pode dormir” after the reply goes to dormindo, not to desligado", () => {
  const t = clock();
  let s = run([pc(t.now(), "clique"), { type: "processando", on: true, at: t.now(), idleMs }, { type: "dormir", by: "pode dormir" }]);
  assert.equal(stateOf(s), "pensando");
  assert.equal(s.sleepPending, true);
  s = run([{ type: "falando", on: true, at: t.now(), idleMs }, { type: "processando", on: false, at: t.now(), idleMs }], s);
  assert.equal(stateOf(s), "falando", "the farewell is still spoken");
  s = run([{ type: "falando", on: false, at: t.now(), idleMs }], s);
  assert.equal(stateOf(s), "dormindo");
  assert.equal(s.mic, true);
  // And right away, when nothing is running.
  assert.equal(stateOf(run([pc(t.now(), "clique"), { type: "dormir", by: "pode dormir" }])), "dormindo");
});

test("voice state · talking over the reply cancels a pending “pode dormir”", () => {
  const t = clock();
  const s = run([pc(t.now(), "clique"), { type: "falando", on: true, at: t.now(), idleMs }, { type: "dormir", by: "pode dormir" },
    { type: "acordar", by: "barge-in", until: t.now() + idleMs }, { type: "falando", on: false, at: t.now(), idleMs }]);
  assert.equal(stateOf(s), "acordado");
});

test("voice state · only the user turns the microphone off, from any state", () => {
  const t = clock();
  for (const events of [[pc(t.now())], [pc(t.now(), "clique")], [pc(t.now(), "clique"), { type: "processando", on: true, at: t.now(), idleMs }]] as VoiceEvent[][]) {
    const s = run([...events, { type: "desligar", by: "usuário" }]);
    assert.equal(s.base, "desligado");
    assert.equal(s.mic, false);
    assert.equal(s.awakeUntil, 0);
  }
  const off = run([pc(t.now(), "clique"), { type: "desligar", by: "usuário" }]);
  assert.equal(stateOf(off), "desligado");
  assert.equal(stateOf(run([{ type: "tick", at: t.now() + idleMs * 2 }], off)), "desligado");
});

test("voice state · a short pause of the page keeps the window; reopening by itself resumes acordado", () => {
  const t = clock();
  let s = run([pc(t.now(), "clique"), { type: "pausar" }]);
  assert.equal(stateOf(s), "desligado");
  assert.equal(s.mic, true);
  t.advance(30_000);
  s = run([pc(t.now())], s);
  assert.equal(stateOf(s), "acordado");
  // A long one: the caller ends the window first, and the microphone comes back asleep.
  s = run([{ type: "pausar" }, { type: "dormir", by: "aba oculta por muito tempo" }, pc(t.now())], s);
  assert.equal(stateOf(s), "dormindo");
});

test("voice state · phone: no dormindo; the touch is acordado and the end of the window is desligado with “Toque para falar”", () => {
  const t = clock();
  assert.equal(stateOf(run([phone(t.now(), "automatico")])), "desligado", "nothing listens for “void” on a phone");
  let s = run([phone(t.now())]);
  assert.equal(stateOf(s), "acordado");
  t.advance(idleMs);
  s = run([{ type: "tick", at: t.now() }], s);
  assert.equal(stateOf(s), "desligado");
  assert.equal(s.mic, false);
  assert.equal(s.notice, "toque");
  assert.equal(noticeText.toque, "Toque para falar");
  s = run([phone(t.now())], s);
  assert.equal(stateOf(s), "acordado");
  assert.equal(s.notice, "");
  assert.equal(stateOf(run([{ type: "dormir", by: "pode dormir" }], s)), "desligado");
});

test("voice state · the machine reports each transition once, for ?debug=voz", () => {
  const t = clock();
  const steps: string[] = [];
  const machine = new VoiceMachine((step) => steps.push(step.from + " → " + step.to + " (" + step.why + ")"));
  machine.dispatch(pc(t.now()));
  machine.dispatch({ type: "frase", wake: false, at: t.now(), idleMs });
  machine.dispatch({ type: "frase", wake: false, at: t.now(), idleMs });
  machine.dispatch({ type: "tick", at: t.now() });
  machine.dispatch({ type: "frase", wake: true, at: t.now(), idleMs });
  assert.equal(machine.state, "acordado");
  assert.deepEqual(steps, ["desligado → dormindo (escuta aberta sozinha)", "dormindo → dormindo (frase sem “void”)",
    "dormindo → acordado (“void” na frase)"]);
});

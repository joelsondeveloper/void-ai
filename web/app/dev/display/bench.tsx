"use client";

import { useEffect, useState } from "react";
import "../hud/gallery.css";
import { displayErrors, displayExamples, validateDisplay, type Display, type DisplayAction, type DisplayIssue } from "../../../../src/web/display-catalog";
import { DynamicDisplay } from "../../runtime-panels";

declare global {
  interface Window {
    /** The harness's handle: show a schema as the host would (validated, broken pieces as placeholders) and read what a click asked for. */
    __displayBench?: { show(value: unknown): { shown: boolean; issues: DisplayIssue[] }; actions: DisplayAction[] };
  }
}

/**
 * Dev only. Without a schema it lists the catalog's few-shot examples; the eval harness (scripts/eval-render.ts and the
 * browser tests) sends any schema through window.__displayBench and photographs `.display-bench-stage`.
 */
export function DisplayBench() {
  // Like the HUD gallery: only for a signed-in session, and drawn in the browser (the page's CSP refuses server-rendered inline styles).
  const [state, setState] = useState<"checking" | "in" | "out">("checking");
  useEffect(() => {
    fetch("/api/auth/session", { cache: "no-store" }).then((response) => setState(response.ok ? "in" : "out"), () => setState("out"));
  }, []);
  if (state === "checking") return null;
  if (state === "out") return <div className="gallery"><p className="hud-text">Entre no VOID primeiro: <a href="/">voltar ao início</a>.</p></div>;
  return <Bench/>;
}

function Bench() {
  const [custom, setCustom] = useState<{ display?: Display; issues: DisplayIssue[] } | null>(null);
  const [actions] = useState<DisplayAction[]>([]);
  useEffect(() => {
    window.__displayBench = {
      show(value) {
        const validation = validateDisplay(value);
        setCustom(validation);
        return { shown: !!validation.display, issues: validation.issues };
      },
      actions,
    };
    document.documentElement.dataset.bench = "ready";
    return () => { delete window.__displayBench; };
  }, [actions]);
  const record = (action: DisplayAction) => { actions.push(action); };
  return <main className="gallery">
    <header className="gallery-head">
      <h1 className="gallery-title">DISPLAYS</h1>
      <p className="hud-text">O catálogo do renderer v2 desenhado pelo host. Só para desenvolvimento.</p>
    </header>
    <div className="gallery-main display-bench">
      {custom ? <section className="display-bench-stage" data-errors={displayErrors(custom).length}>
        {custom.display ? <DynamicDisplay schema={custom.display} onAction={record}/> : <p className="hud-text" role="alert">Nada a mostrar.</p>}
      </section> : displayExamples.map(({ request, display }, index) => <section key={index} className="display-bench-stage" aria-label={"Exemplo " + (index + 1)}>
        <p className="hud-label">{request}</p>
        <DynamicDisplay schema={display} onAction={record}/>
      </section>)}
    </div>
  </main>;
}

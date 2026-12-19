"use client";

import { useId, useState } from "react";
import { HudAlert, HudButton } from "./hud";

/**
 * "Apagar tudo" for a list (Memória, Pesquisas): a destructive button that opens a confirmation in the panel itself, with
 * explicit text; only its confirm button is inverted (docs/design/linguagem-visual.md, "Estado sem cor"). It replaces the
 * browser's window.confirm, which ignored the panel's language and could not be styled.
 */
export function DeleteAll({ label, question, detail, disabled, onConfirm }: {
  label: string; question: string; detail: string; disabled?: boolean; onConfirm: () => void;
}) {
  const id = useId();
  const [asking, setAsking] = useState(false);
  return <>
    <HudButton variant="destructive" disabled={disabled} aria-expanded={asking} aria-controls={asking ? id : undefined}
      onClick={() => setAsking(!asking)}>{label}</HudButton>
    {asking && <div id={id} className="delete-all">
      <HudAlert tone="decisao" title={question} actions={<>
        <HudButton variant="confirm" onClick={() => { setAsking(false); onConfirm(); }}>Apagar de vez</HudButton>
        <HudButton variant="secondary" onClick={() => setAsking(false)}>Cancelar</HudButton>
      </>}>{detail}</HudAlert>
    </div>}
  </>;
}

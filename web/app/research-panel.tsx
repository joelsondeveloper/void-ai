"use client";

import { api } from "./session";
import { useEffect, useState, type ReactNode } from "react";
import { DeleteAll } from "./delete-all";
import { HudButton } from "./hud";

interface Source { n: number; title: string; url: string; accessed: string; published?: string; read: boolean }
interface NoteMeta {
  id: string; createdAt: string; expiresAt: string; pinned: boolean; query: string; freshness: "volatile" | "stable";
  summary: string; sourceCount: number; bytes: number;
}
interface Note extends NoteMeta {
  details: string; sources: Source[];
  events: { provider?: string; searchAvailable: boolean; queries: string[]; opened: { url: string; status?: number }[]; refused: { url: string; reason: string }[] };
}
interface Page { url: string; title: string; text: string; fetchedAt: string }

const date = (iso: string) => new Date(iso).toLocaleDateString("pt-BR");
const safeLink = (url: string) => /^https?:\/\//i.test(url);

/** Plain text with http(s) links clickable. Nothing else becomes markup. */
function Linked({ text }: { text: string }): ReactNode {
  return <>{text.split(/(https?:\/\/[^\s<>"'`)\]]+)/).map((part, index) => {
    if (index % 2 === 0) return part;
    const url = part.replace(/[.,;:!?…]+$/, "");
    return <span key={index}><a href={url} target="_blank" rel="noopener noreferrer nofollow">{url}</a>{part.slice(url.length)}</span>;
  })}</>;
}

/**
 * The research vault: each web research with its summary, sources (clickable), full details, the pages it read and
 * what was searched. Reads and writes /api/research. Not the user's memory: that is the Memória panel.
 */
export function ResearchPanel({ focus, onResearchAgain }: { focus?: string | null; onResearchAgain: (query: string) => void }) {
  const [notes, setNotes] = useState<NoteMeta[] | null>(null);
  const [limits, setLimits] = useState({ notes: 200, ttlDays: 20 });
  const [selected, setSelected] = useState<string | null>(focus ?? null);
  const [note, setNote] = useState<{ note: Note; pages: Page[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const response = await api("/api/research", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json() as { notes: NoteMeta[]; limits: { notes: number; ttlDays: number } };
      setNotes(data.notes); setLimits(data.limits); setError("");
    } catch { setError("Não foi possível carregar as pesquisas."); }
  }

  async function show(id: string) {
    try {
      const response = await api("/api/research/" + id, { cache: "no-store" });
      if (response.status === 404) { setSelected(null); setNote(null); setError("Essa pesquisa não está mais guardada."); return; }
      if (!response.ok) throw new Error();
      setNote(await response.json() as { note: Note; pages: Page[] }); setError("");
    } catch { setError("Não foi possível abrir a pesquisa."); }
  }

  useEffect(() => { void load(); }, []);
  useEffect(() => { if (focus) setSelected(focus); }, [focus]);
  useEffect(() => { if (selected) void show(selected); else setNote(null); }, [selected]);

  async function change(path: string, method: "DELETE" | "POST", body?: object, after?: () => void) {
    setBusy(true);
    try {
      const response = await api(path, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw new Error();
      after?.();
      await load();
      if (selected && method === "POST") await show(selected);
    } catch { setError("Não foi possível concluir. Tente de novo."); }
    finally { setBusy(false); }
  }

  if (note && selected === note.note.id) {
    const { note: current, pages } = note;
    return <div className="research-pane">
      <div className="research-tools">
        <HudButton variant="secondary" onClick={() => setSelected(null)}>Voltar à lista</HudButton>
        <HudButton variant="secondary" disabled={busy}
          onClick={() => void change(`/api/research/${current.id}/pin`, "POST", { pinned: !current.pinned })}>{current.pinned ? "Desafixar" : "Fixar"}</HudButton>
        <HudButton variant="secondary" disabled={busy} onClick={() => onResearchAgain(current.query)}>Pesquisar de novo</HudButton>
        <HudButton variant="secondary" disabled={busy}
          onClick={() => void change("/api/research/" + current.id, "DELETE", undefined, () => setSelected(null))}>Apagar</HudButton>
      </div>
      {error && <p role="alert">{error}</p>}
      <section aria-label="Pesquisa">
        <span className="kicker">{date(current.createdAt)} · {current.freshness === "volatile" ? "tema que muda rápido" : "tema estável"} · {current.pinned ? "fixada" : "expira em " + date(current.expiresAt)}</span>
        <h3 className="research-query">{current.query}</h3>
        <h4>Resumo</h4>
        <p className="prewrap">{current.summary}</p>
        <h4>Fontes ({current.sources.length})</h4>
        {current.sources.length ? <ol className="research-sources">{current.sources.map((source) => <li key={source.n} value={source.n}>
          {safeLink(source.url) ? <a href={source.url} target="_blank" rel="noopener noreferrer nofollow">{source.title}</a> : source.title}
          <span className="muted"> · {source.published ? `publicado em ${source.published} · ` : ""}{source.read ? "página lida" : "só o trecho da busca"} · acesso em {source.accessed}</span>
        </li>)}</ol> : <p className="muted">Nenhuma fonte sobre o assunto.</p>}
        <details><summary>Detalhes</summary><p className="prewrap"><Linked text={current.details}/></p></details>
        <details><summary>O que foi pesquisado</summary>
          <ul className="research-events">
            {!current.events.searchAvailable && <li>Busca na web não configurada: nenhuma busca.</li>}
            {current.events.queries.map((query, index) => <li key={"q" + index}>Busca{current.events.provider ? ` (${current.events.provider})` : ""}: “{query}”</li>)}
            {current.events.opened.map(({ url }) => <li key={"o" + url}>Página lida: <Linked text={url}/></li>)}
            {current.events.refused.map(({ url, reason }) => <li key={"r" + url}>Recusado: {url} ({reason})</li>)}
          </ul>
        </details>
        {pages.length > 0 && <details><summary>Páginas guardadas ({pages.length})</summary>
          {pages.map((page) => <article key={page.url} className="research-page">
            <strong>{page.title}</strong> <span className="muted">· lida em {date(page.fetchedAt)}</span>
            <p className="technical"><Linked text={page.url}/></p>
            <p className="prewrap">{page.text}</p>
          </article>)}
        </details>}
      </section>
    </div>;
  }

  return <div className="research-pane">
    <p className="muted">As pesquisas na web que o VOID fez, guardadas por {limits.ttlDays} dias (as fixadas não expiram). Não fazem parte da memória.</p>
    <div className="research-tools">
      <span className="technical">{notes ? `${notes.length} de ${limits.notes} pesquisas` : "Carregando…"}</span>
      <HudButton variant="secondary" disabled={busy} onClick={() => void load()}>Atualizar</HudButton>
      <DeleteAll label="Apagar todas" question="Apagar todas as pesquisas guardadas?" detail="As fixadas também. Não dá para desfazer."
        disabled={busy || !notes?.length} onConfirm={() => void change("/api/research", "DELETE", { confirm: "apagar-tudo" })}/>
    </div>
    {error && <p role="alert">{error}</p>}
    {notes && !notes.length && <p className="muted">Nenhuma pesquisa guardada.</p>}
    <ul className="research-list">{notes?.map((item) => <li key={item.id}>
      <button type="button" className="research-open" onClick={() => setSelected(item.id)}>
        <span className="kicker">{date(item.createdAt)} · {item.sourceCount} fonte{item.sourceCount === 1 ? "" : "s"} · {item.pinned ? "fixada" : "expira em " + date(item.expiresAt)}</span>
        <span className="research-query">{item.query}</span>
      </button>
      <HudButton variant="secondary" disabled={busy} aria-label={"Apagar pesquisa: " + item.query.slice(0, 60)}
        onClick={() => void change("/api/research/" + item.id, "DELETE")}>Apagar</HudButton>
    </li>)}</ul>
  </div>;
}

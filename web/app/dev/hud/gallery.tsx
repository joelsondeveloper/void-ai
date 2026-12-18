"use client";

import { useEffect, useRef, useState } from "react";
import "../../hud/hud.css";
import "./gallery.css";
import {
  collectSilhouette, DecipherText, HudAlert, HudButton, HudChart, HudChip, HudDisclosure, HudField, HudFrame, HudGrid, HudList, HudMeter,
  HudSegmented, HudSelect, HudSlider, HudStack, HudStat, HudSwitch, HudTable, HudTabs, HudTimeline, HudWindow, sampleSilhouette,
} from "../../hud";
import { seededRandom } from "../../particle-core";

declare global {
  interface Window {
    /** The gallery's test handle: the silhouette of an element, as phase 5 will read it. */
    __hudGallery?: { silhouette(selector: string): { segments: number; points: number; samples: { x: number; y: number }[] } | null };
  }
}

type Effects = "full" | "reduced" | "still";
const effectOptions = [{ value: "full", label: "Completo" }, { value: "reduced", label: "Reduzido" }, { value: "still", label: "Parado" }] as const;
const voices = [{ value: "nova", label: "Voz do sistema (padrão)" }, { value: "piper", label: "Voz local (Piper)" }, { value: "eleven", label: "Voz na nuvem" }] as const;
const week = [{ label: "SEG", value: 12 }, { label: "TER", value: 18 }, { label: "QUA", value: 9 }, { label: "QUI", value: 24 }, { label: "SEX", value: 16 },
  { label: "SÁB", value: 4 }, { label: "DOM", value: 7 }];
const usage = [
  { id: "conversa", what: "Conversa", calls: 182, cost: "R$ 3,10" },
  { id: "voz", what: "Voz", calls: 96, cost: "R$ 1,42" },
  { id: "pesquisa", what: "Pesquisas", calls: 14, cost: "R$ 0,88" },
];
const memories = Array.from({ length: 240 }, (_, index) => ({
  id: "m" + index,
  title: ["Prefere respostas curtas pela manhã", "Projeto VOID: interface em preto e branco", "Mora em Fortaleza", "Café sem açúcar"][index % 4]!
    + (index > 3 ? ` (${index + 1})` : ""),
  meta: `Lembrado em ${1 + (index % 28)}/11`,
}));

/** Draws the sampled silhouette of the gallery over it, as the particles will land in phase 5. */
function SilhouetteOverlay({ on }: { on: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !on) return;
    const draw = () => {
      const ratio = window.devicePixelRatio || 1;
      canvas.width = innerWidth * ratio;
      canvas.height = innerHeight * ratio;
      const context = canvas.getContext("2d")!;
      context.scale(ratio, ratio);
      const main = document.querySelector("main");
      if (!main) return;
      const points = sampleSilhouette(collectSilhouette(main), 6000, seededRandom(7));
      context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--v-fg");
      for (const point of points) if (point.y > -4 && point.y < innerHeight + 4) context.fillRect(point.x - .6, point.y - .6, 1.2, 1.2);
    };
    draw();
    addEventListener("scroll", draw, { passive: true });
    addEventListener("resize", draw);
    return () => { removeEventListener("scroll", draw); removeEventListener("resize", draw); };
  }, [on]);
  return on ? <canvas ref={ref} className="gallery-overlay" aria-hidden="true"/> : null;
}

function Gallery() {
  const [effects, setEffects] = useState<Effects>("full");
  const [mode, setMode] = useState<"foco" | "workspace">("foco");
  const [handsFree, setHandsFree] = useState(true);
  const [volume, setVolume] = useState(70);
  const [voice, setVoice] = useState<(typeof voices)[number]["value"]>("nova");
  const [name, setName] = useState("Ana");
  const [key, setKey] = useState("sk-teste");
  const [tab, setTab] = useState("voz");
  const [windowOpen, setWindowOpen] = useState(false);
  const [confirming, setConfirming] = useState(true);
  const [silhouettes, setSilhouettes] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (effects === "full") delete root.dataset.effects; else root.dataset.effects = effects;
    return () => { delete root.dataset.effects; };
  }, [effects]);
  useEffect(() => {
    window.__hudGallery = { silhouette(selector) {
      const element = document.querySelector(selector);
      if (!element) return null;
      const silhouette = collectSilhouette(element);
      return { segments: silhouette.segments.length, points: silhouette.points.length, samples: sampleSilhouette(silhouette, 64, seededRandom(1)) };
    } };
    return () => { delete window.__hudGallery; };
  }, []);

  const keyError = key && !key.startsWith("sk-") ? "A chave deve começar com sk-." : key.length < 12 ? "A chave parece curta demais: confira se copiou inteira." : undefined;

  return <div className="gallery">
    <header className="gallery-head">
      <h1 className="gallery-title"><DecipherText text="VOID · KIT HUD"/></h1>
      <p className="hud-text">As 20 primitivas da interface, só em desenvolvimento. Preto, branco e cinzas: o estado aparece por brilho, colchetes,
        tracejado, inversão e movimento.</p>
      <HudStack direction="row" gap={4}>
        <HudSegmented label="Efeitos" options={effectOptions} value={effects} onChange={setEffects}/>
        <HudSwitch label="Silhuetas" description="Mostra onde as partículas pousariam." checked={silhouettes} onChange={setSilhouettes}/>
      </HudStack>
    </header>

    <main className="gallery-main" id="gallery-main">
      <HudGrid columns={2} gap={5}>
        <HudFrame title="01 · Botões">
          <HudStack gap={3}>
            <HudStack direction="row" gap={2}>
              <HudButton variant="primary">Salvar</HudButton>
              <HudButton variant="secondary">Cancelar</HudButton>
              <HudButton variant="quiet">Detalhes</HudButton>
            </HudStack>
            <HudStack direction="row" gap={2}>
              <HudButton variant="secondary" busy={busy} onClick={() => { setBusy(true); setTimeout(() => setBusy(false), 1600); }}>
                {busy ? "Testando…" : "Testar voz"}</HudButton>
              <HudButton variant="quiet" icon="close" label="Fechar"/>
              <HudButton variant="primary" disabled>Indisponível</HudButton>
            </HudStack>
            <HudStack direction="row" gap={2}>
              <HudButton variant="destructive" aria-expanded={confirming} aria-controls="gallery-confirm"
                onClick={() => setConfirming(!confirming)}>Apagar memória</HudButton>
            </HudStack>
            {confirming && <div id="gallery-confirm">
              <HudAlert tone="decisao" title="Apagar “Café sem açúcar”?" actions={<>
                <HudButton variant="confirm" onClick={() => setConfirming(false)}>Apagar de vez</HudButton>
                <HudButton variant="secondary" onClick={() => setConfirming(false)}>Cancelar</HudButton></>}>
                O VOID esquece isto para sempre. Não dá para desfazer.
              </HudAlert>
            </div>}
          </HudStack>
        </HudFrame>

        <HudFrame title="02 · Escolhas">
          <HudStack gap={4}>
            <HudSegmented label="Modo" options={[{ value: "foco", label: "Foco" }, { value: "workspace", label: "Workspace" }]} value={mode} onChange={setMode}/>
            <HudSwitch label="Mãos livres" description="Volta a escutar sozinho depois de cada resposta." checked={handsFree} onChange={setHandsFree}/>
            <HudSlider label="Volume da voz" value={volume} min={0} max={100} step={5} format={(value) => value + "%"} onChange={setVolume}/>
          </HudStack>
        </HudFrame>

        <HudFrame title="03 · Campos">
          <HudStack gap={4}>
            <HudSelect label="Voz" hint="A voz local funciona sem internet." options={voices} value={voice} onChange={setVoice}/>
            <HudField label="Como devo te chamar" value={name} onChange={(event) => setName(event.target.value)} autoComplete="off"/>
            <HudField label="Chave da API" hint="Fica só neste servidor." type="password" value={key} error={keyError}
              onChange={(event) => setKey(event.target.value)} autoComplete="off"/>
          </HudStack>
        </HudFrame>

        <HudFrame title="04 · Números" tone="ativo">
          <HudStack gap={5}>
            <HudGrid columns={3} gap={4}>
              <HudStat label="Hoje" value="R$ 5,40"/>
              <HudStat label="Latência" value="420" unit="ms" detail="Mediana da semana"/>
              <HudStat label="Turnos" value="292"/>
            </HudGrid>
            <HudMeter label="Limite do mês" value={62} max={100} text="R$ 31 de R$ 50"/>
            <HudMeter label="Armazenamento cheio" value={1} max={1} text="100%"/>
            <HudMeter label="Memória usada" value={0.38} shape="ring"/>
          </HudStack>
        </HudFrame>

        <HudFrame title="05 · Gráficos">
          <HudStack gap={5}>
            <HudChart title="Conversas por dia" summary="Conversas por dia: o pico foi quinta, com 24." data={week} highlight={3}/>
            <HudChart title="Custo por dia (R$)" summary="Custo por dia: subiu até quinta e caiu no fim de semana." kind="line"
              data={week.map((point) => ({ ...point, value: point.value / 4 }))} highlight={3} format={(value) => "R$ " + value.toFixed(2)}/>
          </HudStack>
        </HudFrame>

        <HudFrame title="06 · Tabela e lista">
          <HudStack gap={5}>
            <HudTable caption="Uso por área" rowKey={(row) => row.id} rows={usage} columns={[
              { key: "what", label: "Área", cell: (row) => row.what },
              { key: "calls", label: "Chamadas", align: "end", cell: (row) => row.calls },
              { key: "cost", label: "Custo", align: "end", cell: (row) => row.cost },
            ]}/>
            <HudList label="Memórias" virtual viewport={256} items={memories.map((memory) => ({ ...memory,
              actions: <HudButton variant="quiet" icon="close" label={"Esquecer: " + memory.title}/> }))}/>
          </HudStack>
        </HudFrame>

        <HudFrame title="07 · Operação" tone="decisao">
          <HudStack gap={4}>
            <HudStack direction="row" gap={2}>
              <HudChip tone="ativo">Pesquisando</HudChip>
              <HudChip tone="concluido">Concluído</HudChip>
              <HudChip tone="aguardando">Aguardando você</HudChip>
              <HudChip tone="falha">Falhou</HudChip>
              <HudChip>Rascunho</HudChip>
            </HudStack>
            <HudTimeline label="Pesquisa: preço de passagens" steps={[
              { id: "1", time: "14:02", state: "concluido", title: "Entendi o pedido", detail: "Fortaleza → Lisboa, março" },
              { id: "2", time: "14:03", state: "concluido", title: "Consultei 3 fontes" },
              { id: "3", time: "14:05", state: "ativo", title: "Comparando preços" },
              { id: "4", state: "decisao", title: "Confirmar antes de salvar" },
              { id: "5", state: "pendente", title: "Resumo final" },
            ]}/>
          </HudStack>
        </HudFrame>

        <HudFrame title="08 · Avisos">
          <HudStack gap={4}>
            <HudAlert title="A pesquisa terminou" tone="neutro">3 fontes, resumo pronto.</HudAlert>
            <HudAlert title="Salvar esta memória?" tone="decisao" actions={<>
              <HudButton variant="primary">Salvar</HudButton><HudButton variant="secondary">Agora não</HudButton></>}>
              “Prefere respostas curtas pela manhã.”
            </HudAlert>
            <HudAlert title="Não consegui falar com o servidor" tone="falha" actions={<HudButton variant="secondary">Tentar de novo</HudButton>}>
              A conversa está salva. Tento de novo quando a conexão voltar.
            </HudAlert>
          </HudStack>
        </HudFrame>

        <HudFrame title="09 · Abas, detalhes e janela" className="gallery-wide">
          <HudStack gap={4}>
            <HudTabs label="Painel de controle" value={tab} onChange={setTab} tabs={[
              { id: "voz", label: "Voz", content: <p className="hud-text">Como o VOID fala e escuta.</p> },
              { id: "aparencia", label: "Aparência", content: <p className="hud-text">Efeitos, núcleo e tamanho do texto.</p> },
              { id: "respostas", label: "Respostas", content: <p className="hud-text">Tamanho e tom das respostas.</p> },
              { id: "uso", label: "Uso", content: <p className="hud-text">Quanto já foi gasto este mês.</p> },
              { id: "memoria", label: "Memória", content: <p className="hud-text">O que o VOID lembra de você.</p> },
              { id: "pesquisas", label: "Pesquisas", content: <p className="hud-text">Pesquisas feitas e em andamento.</p> },
              { id: "avancado", label: "Avançado", content: <p className="hud-text">Chaves, modelos e variáveis de ambiente.</p> },
            ]}/>
            <HudDisclosure summary="Mostrar detalhes técnicos">
              <p className="hud-text">Modelo: mock · Voz: local · Latência mediana 420 ms.</p>
            </HudDisclosure>
            <HudStack direction="row" gap={2}>
              <HudButton variant="primary" onClick={() => setWindowOpen(true)}>Abrir janela</HudButton>
            </HudStack>
          </HudStack>
        </HudFrame>
      </HudGrid>
    </main>

    {windowOpen && <HudWindow title="Painel de controle" onClose={() => setWindowOpen(false)}>
      <HudStack gap={4}>
        <HudSwitch label="Mãos livres" checked={handsFree} onChange={setHandsFree}/>
        <HudSlider label="Volume da voz" value={volume} min={0} max={100} step={5} format={(value) => value + "%"} onChange={setVolume}/>
        <HudStack direction="row" gap={2}>
          <HudButton variant="primary" onClick={() => setWindowOpen(false)}>Pronto</HudButton>
        </HudStack>
      </HudStack>
    </HudWindow>}
    <SilhouetteOverlay on={silhouettes}/>
  </div>;
}

/** The gallery behind the same login as the console. Rendered only in the browser, so inline styles go through the CSSOM (the CSP allows no style attributes). */
export function HudGallery() {
  const [state, setState] = useState<"checking" | "in" | "out">("checking");
  useEffect(() => {
    fetch("/api/auth/session", { cache: "no-store" }).then((response) => setState(response.ok ? "in" : "out"), () => setState("out"));
  }, []);
  if (state === "checking") return null;
  if (state === "out") return <div className="gallery"><p className="hud-text">Entre no VOID primeiro: <a href="/">voltar ao início</a>.</p></div>;
  return <Gallery/>;
}

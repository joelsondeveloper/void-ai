/**
 * Everything the web does, and how each app stands (docs/parity.md). The web is the reference. The table of the document
 * comes from here (scripts/parity-doc.ts), and tests/inventory.test.ts fails when a control of the web is in no row, when
 * a row's proof is gone, or when the document is behind. What the page needs from the browser is in parity.ts.
 */
import type { Proof } from "./parity.ts";

/** In the PC app (WebView2) or in the Android app. */
export type Side =
  /** `by`: what compares it in the app: an item of web/browser/parity.mjs (PC) or a screen or test of parity.test.mjs (Android). */
  | { state: "tem"; by?: string }
  /** `until`: absent today. When it appears, the test asks for the row to be updated. */
  | { state: "falta"; why: string; until?: Proof }
  | { state: "diferente"; why: string }
  | { state: "não se aplica"; why: string };

export type Feature = {
  area: string;
  name: string;
  /** Where it is in the web. */
  web: Proof;
  /** The switches, lists, sliders, fields and folded groups of the page that belong here, by their label. */
  controls?: string[];
  pc: Side;
  android: Side;
};

const has = (by?: string): Side => ({ state: "tem", ...(by ? { by } : {}) });
const lacks = (why: string, until?: Proof): Side => ({ state: "falta", why, ...(until ? { until } : {}) });
const differs = (why: string): Side => ({ state: "diferente", why });
const never = (why: string): Side => ({ state: "não se aplica", why });

const console_ = "web/app/console.tsx";
const input = "web/app/voice-input.ts";
const flags = "src/web/voice-flags.ts";
const debug = "web/app/voice-debug.tsx";
const owner = "web/app/owner-voice.tsx";
const sync = "web/app/owner-sync-panel.tsx";
const security = "web/app/security-panel.tsx";
const kotlin = "android-link/android/app/src/main/java/com/voidai/link/";

const noAudio = "no celular, web ou app, o reconhecedor fica com o microfone e a página não recebe o som; a tela avisa";
const passkeysLater = lacks("pronto na PR 88, esperando o teste do dono", { file: kotlin + "VoidPage.kt", has: '" passkeys"' });

export const features: Record<string, Feature> = {
  // ---------- entrada ----------
  "login-senha": { area: "Entrada", name: "Entrar com a senha e continuar conectado", web: { file: "web/app/auth-gate.tsx", has: '"/api/auth/login"' }, pc: has(), android: has() },
  "login-passkey": { area: "Entrada", name: "Entrar com o Windows Hello ou a digital", web: { file: "web/app/passkey.ts", has: "allowedHere" }, pc: has("capacidades"), android: passkeysLater },
  sair: { area: "Entrada", name: "Sair", web: { file: console_, has: "onClick={signOut}" }, pc: has(), android: has() },

  // ---------- telas ----------
  foco: { area: "Telas", name: "Foco: núcleo de partículas, estado, legenda e botão de falar", web: { file: console_, has: 'className="focus-caption"' }, pc: has("focus"), android: has("Foco") },
  barra: { area: "Telas", name: "Escrever no Foco: qualquer letra ou espaço abre a barra", web: { file: console_, has: 'id="focus-bar"' }, pc: has("barra"),
    android: differs("igual à web no celular: sem teclado físico, o texto entra pelo Comando") },
  comando: { area: "Telas", name: "Comando de texto e voz (Ctrl+K ou o ícone)", web: { file: console_, has: 'className="command-overlay"' }, pc: has("comando"), android: has("Comando") },
  "tela-limpa": { area: "Telas", name: "Só a animação (Tela limpa): sem textos nem botões, Ctrl+., toque longo ou Esc mostra os controles", web: { file: console_, has: 'data-clean="true"' },
    controls: ["Tela limpa (só o núcleo)"], pc: has("tela-limpa"), android: has("Tela limpa") },
  "tela-limpa-avisos": { area: "Telas", name: "Na Tela limpa: aviso que pede ação e legenda quando a voz não toca", web: { file: console_, has: 'className="clean-caption"' }, pc: has(), android: has() },
  "tela-cheia": { area: "Telas", name: "Tela cheia", web: { file: console_, has: "toggleFullscreen" }, pc: has("tela-cheia"), android: has("Tela limpa · controles") },
  workspace: { area: "Telas", name: "Workspace: conversa em fluxo, sugestões, histórico", web: { file: console_, has: 'className="deck-main"' }, pc: has("workspace"), android: has("Workspace") },
  sessoes: { area: "Telas", name: "Sessões: listar, trocar e criar", web: { file: console_, has: 'panel === "sessions"' }, pc: has("workspace"), android: has("Sessões") },
  "ouvir-resposta": { area: "Telas", name: "Reproduzir uma resposta e parar um pedido", web: { file: console_, has: "Reproduzir resposta" }, pc: has("workspace"), android: has() },
  operacoes: { area: "Telas", name: "Operações: agentes, linha do tempo, pausar, retomar, autorizar e encerrar", web: { file: "web/app/workspace.tsx", has: "Autorizar e retomar" },
    controls: ["Execução"], pc: has("painel-Operações"), android: has("Operações") },
  componentes: { area: "Telas", name: "Componentes gerados e painéis montados pelo VOID", web: { file: console_, has: 'className="component-preview"' }, pc: has(), android: has() },
  "comandos-tela": { area: "Telas", name: "Abrir, fechar e trocar telas falando ou escrevendo", web: { file: "src/web/ui-intents.ts", has: "export function interfaceCommand" }, pc: has(), android: has() },
  reconectar: { area: "Telas", name: "Aviso de conexão perdida e Reconectar", web: { file: console_, has: ">Reconectar</button>" }, pc: has(), android: has() },

  // ---------- voz: ouvir ----------
  "voz-estados": { area: "Voz: ouvir", name: "Estados desligado, dormindo, acordado, pensando e falando", web: { file: "src/web/voice-state.ts", has: "dormindo" }, pc: has("voz"),
    android: differs("igual à web no celular: não há dormindo, o microfone desliga e o toque acorda. A escuta contínua é do app") },
  "voz-wake": { area: "Voz: ouvir", name: "\"void\" acorda", web: { file: "src/web/voice-listening.ts", has: "export function matchWake" }, pc: has("voz"), android: differs("pela escuta contínua do próprio app; na página, o toque") },
  "voz-dorme": { area: "Voz: ouvir", name: "\"Dorme\", sem o modelo, e dormir depois do silêncio", web: { file: input, has: '"Dorme"' }, controls: ["Dormir depois de"], pc: has("voz"), android: has("Painel · Voz") },
  "voz-maos-livres": { area: "Voz: ouvir", name: "Mãos livres e o silêncio que encerra a frase", web: { file: console_, has: 'label="Mãos livres"' }, controls: ["Mãos livres", "Silêncio que encerra a frase"],
    pc: has("configuracoes-Voz"), android: has("Painel · Voz") },
  "voz-interromper": { area: "Voz: ouvir", name: "Interromper o VOID falando (barge-in)", web: { file: flags, has: "bargeEstrito: [" }, pc: has("configuracoes-Voz"),
    android: differs("igual à web no celular: um toque interrompe, porque " + noAudio) },
  "voz-ajustes": { area: "Voz: ouvir", name: "Ajustes da escuta: VAD, eco, Smart Turn, um microfone só e calibração passiva", web: { file: flags, has: "fimDeTurno: [" }, controls: ["Ajustes da escuta"],
    pc: has("configuracoes-Voz"), android: differs("os interruptores são os mesmos, sem efeito: " + noAudio) },
  "voz-motor": { area: "Voz: ouvir", name: "Escolher onde a fala é reconhecida, e a reserva no navegador", web: { file: console_, has: 'label="Como o VOID te escuta"' },
    controls: ["Como o VOID te escuta", "Usar o serviço do navegador quando o aparelho não reconhecer"], pc: has("configuracoes-Voz"), android: differs("fixo no próprio aparelho: no app, o áudio nunca sai do celular") },
  "voz-pacote": { area: "Voz: ouvir", name: "Instalar o reconhecimento pt-BR", web: { file: console_, has: "Instalar reconhecimento pt-BR" }, pc: has("configuracoes-Voz"), android: has("Painel · Voz") },

  // ---------- voz do dono ----------
  "dono-visivel": { area: "Voz do dono", name: "Encontrar \"Voz do dono\" em Configurações › Voz", web: { file: console_, has: "const ownerVoice = <OwnerVoice" },
    pc: has("voz-do-dono"), android: has("the app shows the owner's voice section, with the same explanation as the web on a phone") },
  "dono-cadastro": { area: "Voz do dono", name: "Consentimento, cadastro de 8 frases, cadastrar de novo", web: { file: owner, has: "Concordo e quero cadastrar" }, pc: has("voz-do-dono"),
    android: lacks("Fase D do Android: " + noAudio) },
  "dono-nota": { area: "Voz do dono", name: "Nota de cada frase (só observa, não bloqueia)", web: { file: input, has: "observingOwner" }, pc: has(), android: lacks("Fase D do Android") },
  "dono-filtro": { area: "Voz do dono", name: "Ignorar outras vozes (desligado por padrão)", web: { file: owner, has: 'label="Ignorar outras vozes"' }, controls: ["Ignorar outras vozes"],
    pc: has("voz-interruptores"), android: lacks("Fase D do Android") },
  "dono-sincronizar": { area: "Voz do dono", name: "Sincronizar entre aparelhos por código, e parar", web: { file: sync, has: "Concordo e quero sincronizar" }, controls: ["Código do outro aparelho"], pc: has("voz-do-dono"),
    android: lacks("receber a voz só faz sentido com a Fase D") },
  "dono-apagar": { area: "Voz do dono", name: "Apagar minha voz: deste aparelho, da conta e de todos", web: { file: sync, has: "Apagar da conta e de todos" }, pc: has(), android: has() },

  // ---------- voz: falar ----------
  "fala-ligar": { area: "Voz: falar", name: "Ativar a voz, volume, velocidade e ouvir exemplo", web: { file: console_, has: 'label="Ativar voz"' }, controls: ["Ativar voz", "Volume", "Velocidade"], pc: has("configuracoes-Voz"), android: has("Painel · Voz") },
  "fala-provedor": { area: "Voz: falar", name: "Voz na nuvem ou do sistema, e qual voz do sistema", web: { file: console_, has: 'label="Provedor de voz"' }, controls: ["Provedor de voz", "Voz do sistema"], pc: has("configuracoes-Voz"), android: has("Painel · Voz") },
  "fala-aviso": { area: "Voz: falar", name: "Dizer por que uma resposta não tocou, e tocar de novo", web: { file: console_, has: 'className="voice-skip"' }, pc: has(), android: has() },

  // ---------- diagnóstico ----------
  "debug-abrir": { area: "Diagnóstico", name: "Abrir e fechar o diagnóstico da voz (?debug=voz) por um botão em Avançado, sem perder a conversa", web: { file: console_, has: "Abrir o diagnóstico da voz" }, pc: has("diagnostico"),
    android: has("the voice diagnosis of the web opens in the app with the same controls") },
  "debug-painel": { area: "Diagnóstico", name: "Eventos, testes A, B e C, flags, métricas, calibração e Copiar tudo", web: { file: debug, has: "Copiar tudo" }, pc: has("diagnostico"),
    android: has("the voice diagnosis of the web opens in the app with the same controls") },
  "debug-wake": { area: "Diagnóstico", name: "Wake word acústica, só observando", web: { file: flags, has: "wakeAcustico:" }, pc: has("diagnostico"), android: differs("sem efeito na página; a do app chega na Fase E") },
  "debug-avancado": { area: "Diagnóstico", name: "Avançado: diagnóstico da escuta, uso e limites, voz de saída", web: { file: console_, has: 'summary="Diagnóstico da escuta"' },
    controls: ["Diagnóstico da escuta", "Uso e limites", "Voz de saída"], pc: has("configuracoes-Avançado"), android: has("Painel · Avançado") },

  // ---------- painel de controle ----------
  "visual-nucleo": { area: "Painel de controle", name: "Aparência: núcleo 2D ou 3D e efeitos", web: { file: console_, has: '<Choice label="Efeitos"' }, controls: ["Visual do núcleo", "Efeitos"], pc: has("configuracoes-Aparência"), android: has("Painel · Aparência") },
  sons: { area: "Painel de controle", name: "Aparência: sons de acordar e dormir, e de interface", web: { file: console_, has: 'label="Sons de interface"' }, controls: ["Sons de acordar e dormir", "Sons de interface"],
    pc: has("configuracoes-Aparência"), android: has("Painel · Aparência") },
  respostas: { area: "Painel de controle", name: "Respostas: profundidade", web: { file: console_, has: 'label="Profundidade das respostas"' }, controls: ["Profundidade das respostas"], pc: has("configuracoes-Respostas"), android: has("Painel · Respostas") },
  uso: { area: "Painel de controle", name: "Uso: OpenRouter, ElevenLabs e limites da voz", web: { file: "web/app/provider-panel.tsx", has: "Limites internos de voz" }, pc: has("configuracoes-Uso"), android: has("Painel · Uso") },
  cotas: { area: "Painel de controle", name: "Uso: modelos pagos, janela de 5 h, semana e tetos", web: { file: "web/app/paid-quotas.tsx", has: "Salvar tetos" },
    controls: ["Usar modelos pagos", "Teto da janela de 5 h (US$)", "Teto da semana (US$)"], pc: has("configuracoes-Uso"), android: has("Painel · Uso") },
  memoria: { area: "Painel de controle", name: "Memória: ver, apagar uma e apagar tudo", web: { file: "web/app/memory-panel.tsx", has: 'label="Apagar tudo"' }, pc: has("configuracoes-Memória"), android: has("Painel · Memória") },
  pesquisas: { area: "Painel de controle", name: "Pesquisas: ler, abrir fontes, pesquisar de novo e apagar", web: { file: "web/app/research-panel.tsx", has: "Pesquisar de novo" }, pc: has("configuracoes-Pesquisas"), android: has("Painel · Pesquisas") },
  "seguranca-passkeys": { area: "Painel de controle", name: "Segurança: cadastrar este aparelho com passkey", web: { file: security, has: 'summary="Cadastrar este aparelho"' },
    controls: ["Cadastrar este aparelho", "Nome deste aparelho", "Sua senha"], pc: has(), android: passkeysLater },
  "seguranca-sessoes": { area: "Painel de controle", name: "Segurança: remover passkey, sessões abertas, encerrar as outras e acessos recentes", web: { file: security, has: "/api/auth/sessions/end-others" },
    controls: ["Acessos recentes"], pc: has("configuracoes-Segurança"), android: has("Painel · Segurança") },
  spotify: { area: "Painel de controle", name: "Avançado: conectar e desconectar o Spotify", web: { file: "web/app/spotify-switch.tsx", has: "Desconectar" }, controls: ["Spotify (uso pessoal)"], pc: has(), android: has() },
  "conversa-forte": { area: "Painel de controle", name: "Avançado: conversa com o Sonnet", web: { file: "web/app/strong-conversation.tsx", has: "Conversa com o Sonnet" }, controls: ["Conversa com o Sonnet 5.5"], pc: has("configuracoes-Avançado"), android: has("Painel · Avançado") },
  link: { area: "Painel de controle", name: "Avançado: parear celular e remover aparelhos do Link", web: { file: "web/app/phone-pairing.tsx", has: "QR de pareamento do celular" }, controls: ["Parear celular"], pc: has("configuracoes-Avançado"), android: has("Painel · Avançado") },

  // ---------- secretário ----------
  "secretario-frases": { area: "Secretário", name: "Lembretes, tarefas e horários por texto ou voz", web: { file: "src/web/runtime.ts", has: "secretary.command(turn)" }, pc: has(), android: has() },
  "secretario-aviso": { area: "Secretário", name: "Aviso na hora, falado por um aparelho só, com Feito, Adiar e Dispensar", web: { file: "web/app/secretary-card.tsx", has: "Adiar 10 min" },
    pc: differs("com o VOID aberto ou na bandeja, falado; com a página fechada ou a voz parada, notificação do Windows com Feito e Adiar"), android: differs("só com o app aberto; alarme e notificação na Fase 4A") },
  "secretario-painel": { area: "Secretário", name: "Secretário: não perturbe, próximos lembretes, sem resposta, tarefas e horários", web: { file: "web/app/secretary-panel.tsx", has: "Próximos lembretes" },
    controls: ["Não perturbe"], pc: has("configuracoes-Secretário"), android: has("Painel · Secretário") },

  // ---------- só do app ----------
  "secretario-bloqueio": { area: "Só do app", name: "Lembrete com a tela bloqueada: mostrar ou não o texto", web: { file: "web/app/secretary-panel.tsx", has: "lockText !== undefined &&" }, controls: ["Mostrar o texto na tela bloqueada"], pc: has("configuracoes-Secretário"), android: differs("na Fase 4A, com o alarme do app") },
  bolinha: { area: "Só do app", name: "Bolinha flutuante", web: { file: console_, has: "bubble !== undefined &&" }, controls: ["Mostrar bolinha flutuante"], pc: has(), android: differs("ligada na tela do Void Link, com a bolinha nativa") },
};

const mark = { tem: "tem", falta: "**falta**", diferente: "diferente", "não se aplica": "não se aplica" } as const;
const cell = (side: Side) => mark[side.state] + (side.state === "tem" ? side.by ? "" : " ¹" : ": " + side.why);

export const tableStart = "<!-- inventário: gerado por scripts/parity-doc.ts -->";
export const tableEnd = "<!-- fim do inventário -->";

/** The table of docs/parity.md, between the two marks. */
export function inventoryTable(): string {
  const areas = [...new Set(Object.values(features).map(({ area }) => area))];
  return areas.map((area) => [`### ${area}`, "", "| Função da web | PC | Android |", "|---|---|---|",
    ...Object.values(features).filter((feature) => feature.area === area).map(({ name, pc, android }) => `| ${name} | ${cell(pc)} | ${cell(android)} |`)].join("\n")).join("\n\n");
}

/** The labelled controls a source file offers: what a person can switch, choose, drag, fill or unfold. */
export function controlsOf(source: string): string[] {
  const tags = /<(?:HudSwitch|HudSelect|HudSlider|HudField|HudDisclosure|Choice)\b[^>]*?\s(?:label|summary)="([^"]+)"/g;
  return [...new Set([...source.matchAll(tags)].map(([, label]) => label!))];
}

# Linguagem visual do VOID (0.4)

A linguagem é a da **tela limpa**, generalizada para o app inteiro: campo preto puro, núcleo de partículas brancas, rótulos mono em caixa-alta com tracking largo, linhas finas, pílulas e fades curtos. A pesquisa que a fundamenta está em [docs/research/stark-ui.md](../research/stark-ui.md); o **adendo** daquele relatório vale acima do corpo (paleta 100% monocromática, materialização por partículas, modo apresentação só no futuro).

Este documento é a regra. O código que a aplica:

| Peça | Onde |
|---|---|
| Tokens (a única fonte de literais de cor, fonte, tamanho, duração e camada) | [`web/app/tokens.css`](../../web/app/tokens.css) |
| Espelho dos tokens em dados (iframe de componentes, catálogo do renderer) | [`src/web/design-tokens.ts`](../../src/web/design-tokens.ts) |
| Fontes auto-hospedadas | [`web/app/fonts/`](../../web/app/fonts/) via `next/font/local` em [`layout.tsx`](../../web/app/layout.tsx) |
| Testes de espelho, monocromia e contraste; ratchet de cores | [`tests/design-tokens.test.ts`](../../tests/design-tokens.test.ts), [`tests/color-ratchet.json`](../../tests/color-ratchet.json) |
| Gancho determinístico do núcleo (screenshots) | [`web/app/void-core.tsx`](../../web/app/void-core.tsx), [`web/browser/foundation-scenarios.mjs`](../../web/browser/foundation-scenarios.mjs) |

## Cor: só preto, branco e cinzas

Nenhum matiz. Toda cor do app é um cinza (R = G = B) ou uma transparência de branco ou preto. O teste de tokens reprova qualquer token que não seja cinza, e a auditoria de cores dos evals (fase 4) também.

| Token | Valor | Contraste sobre `#000` | Uso |
|---|---|---|---|
| `--v-bg` | `#000` | — | O campo. Sempre preto puro. |
| `--v-panel` | `rgb(6 6 6 / .92)` | — | Fundo de painéis **só onde há painel**. Nunca `backdrop-filter` sobre o canvas. |
| `--v-sheet` | `#060606` | — | Fundo de janelas e folhas, **opaco** (0.4.3): nada do que está atrás aparece. O teste de tokens exige alfa 1, e o teste de navegador amostra os pixels atrás de cada linha de texto do painel. Sobre a tela limpa a janela é folha lateral, e o núcleo continua visível ao lado. |
| `--v-fill-1` / `--v-fill-2` | branco 4% / 8% | — | Hover / selecionado. |
| `--v-fg` | `#fff` | 21:1 | Conteúdo, valores. |
| `--v-fg-2` | `#d6d6d6` | 14,5:1 | Rótulos de estado. |
| `--v-fg-3` | `#a6a6a6` | 8,6:1 | Secundário, descrições. |
| `--v-fg-4` | `#8a8a8a` | 6,1:1 | Dicas. O tom mais escuro permitido para texto. |
| `--v-line-deco` | branco 18% | 1,5:1 | Só decoração. Nunca a borda de um controle. |
| `--v-line` | branco 28% | 2,3:1 | Divisórias entre blocos. |
| `--v-line-ui` | branco 44% | 4,3:1 | Bordas de controles (inputs, botões, abas). ≥ 3:1. |
| `--v-line-strong` | branco 70% | 10:1 | Bordas em destaque. |
| `--v-invert-bg` / `--v-invert-fg` | `#fff` / `#000` | 21:1 | Bloco invertido: falha, ação destrutiva. |
| `--v-focus` | `#fff`, 2 px | 21:1 | Anel de foco de tudo. |

Os testes medem o contraste de cada texto (≥ 4,5:1) e de cada borda de controle e do foco (≥ 3:1) sobre o campo, sobre o painel e sobre uma linha selecionada.

### Estado sem cor

| Significado | Como aparece |
|---|---|
| Ativo / ao vivo / selecionado | Branco 100% + colchetes de canto; aba ativa sublinhada 2 px; toggle ligado preenchido em branco |
| Em andamento / streaming | Linha branca com pulso de opacidade (0,5 → 1) ou tracejado que corre (`stroke-dashoffset`, `--v-dash`) |
| Aguardando decisão | Colchetes + rótulo mono "DECISÃO" + linha tracejada |
| Concluído | Branco + ícone de check |
| Erro / alerta | **Bloco invertido** (fundo branco, texto preto), rótulo "FALHA", entrada em degraus (`--v-ease-step`), deslocamento curto de 2–3 px; no núcleo, a forma fraturada do estado `error`, sem tint |
| Destrutivo | Botão em contorno com ícone de alerta; abre uma confirmação com texto explícito, e só o botão de confirmar dela é invertido |

Imagens mostradas pelo VOID aparecem em cinza (pré-processadas ou `filter: grayscale(1)` estático). O núcleo é branco em todos os estados.

## Tipo

| Fonte | Papel |
|---|---|
| **Space Grotesk** 400/500/600 (`--v-font-ui`) | Texto corrido, conversa, legendas, descrições. Mínimo 14 px no computador, 16 px em campos no celular. |
| **JetBrains Mono** 400/500 (`--v-font-mono`) | Rótulos em caixa-alta com `--v-track-label` (.12em), números com `tabular-nums`, a marca "VOID" com `--v-track-brand` (.32em). |

**O menor texto do app é 12 px** (`--v-t-label`), e só para rótulos mono em caixa-alta. As fontes são o subset `latin` do Fontsource 5.3.1 (licença SIL OFL, em `web/app/fonts/OFL-*.txt`), servidas pelo próprio site: a política da página é `font-src 'self'`, e um teste de navegador confere que as duas carregam sob ela. Nada de terceira fonte "HUD".

## Geometria

- Estrutura por **linhas de 1 px** (`--v-hair`), não por superfícies coloridas.
- Três raios: **pílula** (`--v-pill`) para ação primária e conversa; **corte** diagonal (`--v-cut-s`, `--v-cut-m`, via `clip-path`) para contêineres de dados; **zero** no resto. O painel ativo ganha colchetes de canto (`--v-bracket`).
- `clip-path` recorta `outline`: o anel de foco mora num wrapper sem recorte.
- Espaçamento só pela escala `--v-s1` … `--v-s7` (4 a 48 px). Alvo de toque ≥ 44 px (`--v-target`).

## Brilho e movimento

- Brilho estático, pequeno e raro: no máximo `--v-glow` (4 px) no elemento ativo, nunca em linhas de lista. Pulsar é animar a opacidade de uma camada pronta, nunca animar blur ou sombra.
- Só se animam `transform`, `opacity` e `stroke-dashoffset`.
- Curva da casa `--v-ease` (`cubic-bezier(.2,.8,.2,1)`); durações `--v-d1` … `--v-d5` (120, 180, 280, 500, 700 ms); cascata de `--v-stagger` (40 ms) limitada aos 8 primeiros itens.
- `prefers-reduced-motion` zera durações e cascatas. A opção **Efeitos** (fase 5) grava `data-effects` no `<html>`: `reduced` tira brilho e cascata; `still` também zera as durações. Completo é o padrão (sem atributo).
- Erro é o único momento em degraus (`--v-ease-step`), confinado ao alerta e ao estado `error` do núcleo.

## Camadas

`--v-z-canvas` 0 · `--v-z-shell` 1 · `--v-z-orb` 15 · `--v-z-window` 20 · `--v-z-window-active` 30 · `--v-z-command` 40 · `--v-z-alert` 50 · `--v-z-debug` 60. O orbe fica **abaixo** das janelas (em vigor desde a 0.4.4). Todo `z-index` da folha do app usa esses tokens.

## Densidade por superfície

| Superfície | Elementos visíveis | Movimento simultâneo | Brilho |
|---|---|---|---|
| Tela limpa | Só o núcleo | Núcleo | Nenhum |
| Foco | Núcleo + marca + estado + uma legenda | Núcleo + ≤ 1 transição | Nenhum |
| Workspace | Faixa + conversa + Operações + sessões | ≤ 2 transições | 1 elemento ativo |
| Configurações | Uma aba por vez | Só a troca de aba | Nenhum |
| Avançado | Denso, sempre mono | Nenhum | Nenhum |

Micro-texto só se vier de dado real. Número decorativo é proibido.

## Kit HUD (0.4.1)

As 20 primitivas vivem em [`web/app/hud/`](../../web/app/hud/) e só usam tokens: `hud.css` não tem nenhum literal de cor. Elas são o vocabulário da interface humana e, a partir da fase 4, do renderer.

| Grupo | Primitivas |
|---|---|
| Estrutura | `HudStack`, `HudGrid`, `HudFrame`, `HudWindow`, `HudTabs`, `HudDisclosure`, `HudAlert` |
| Controles | `HudButton`, `HudSegmented`, `HudSwitch`, `HudSlider`, `HudSelect`, `HudField` |
| Dados | `HudStat`, `HudMeter`, `HudChart`, `HudTable`, `HudList`, `HudTimeline`, `HudChip` |
| Texto | `DecipherText` |

- **Botões (hierarquia).**

  | Variante | Aparência | Uso |
  |---|---|---|
  | `primary` | Pílula branca cheia (invertida), texto preto | A ação principal. No máximo uma por área. |
  | `secondary` | Pílula em contorno | As outras ações. |
  | `quiet` | Sem borda | Ações de pouca ênfase e botões só de ícone. |
  | `destructive` | Contorno + ícone de alerta | Apagar, esquecer, desligar de vez. Nunca age direto: abre uma confirmação. |
  | `confirm` | Invertida + ícone de alerta | Só o botão de confirmar dentro da confirmação de uma ação destrutiva. |

  Desativado é contorno apagado (`--v-line`, texto `--v-fg-4`), nunca um branco esmaecido. Dentro do bloco invertido de falha, as cores se invertem junto. Botão só de ícone tem `aria-label` e uma dica com o mesmo texto, que aparece no hover e no foco do teclado.
- **Janela.** Fundo `--v-sheet`, opaco: o que está atrás não aparece. A barra tem ícones distintos para mover, encostar à esquerda e encostar à direita (moldura com a metade marcada e seta para o lado), ampliar e fechar.
- **Gráficos.** Os rótulos dos eixos ficam fora do desenho escalado, em HTML: mono 12 px, o mesmo peso de todo rótulo, qualquer que seja a largura do gráfico.
- **Abas no celular.** Quando há abas escondidas para um lado, aquela borda da lista esmaece (máscara estática), e a aba focada rola para fora do esmaecido.
- **Teclado.** Tudo é alcançável por Tab, com o anel branco de 2 px (num wrapper sem `clip-path`). Abas e controles segmentados seguem o padrão ARIA, com setas e Home/End. A `HudWindow` prende o foco, fecha com Esc devolvendo o foco a quem abriu e se move sem arrastar (setas, Shift + seta, botões de encaixe). O `HudList` é **um só ponto de Tab**: ↑/↓ trocam de linha, ←/→ trocam de ação dentro da linha, Home/End vão ao primeiro e ao último item (a lista virtual rola até lá).
- **Silhueta.** Cada primitiva registra a própria silhueta em segmentos e pontos lidos do layout (`silhouette.ts`): contorno com cortes, linhas de texto, barras, arco do medidor. Nada é rasterizado. Texto que não aparece (o corpo de um `<details>` fechado) não entra, e cada primitiva é recortada pelos contêineres com rolagem acima dela. A fase 5 amostra essas silhuetas para os alvos das partículas.
- **Galeria** em `/dev/hud`: só em `next dev`, ou num build de produção com `VOID_HUD_GALLERY=1`, nunca no deploy de produção da Vercel, e sempre atrás do login. A chave "Silhuetas" desenha os pontos onde as partículas pousariam.
- **Testes** (`web/browser/hud-scenarios.mjs`): axe sem violação séria ou crítica (computador, 390 px e janela aberta), alvos ≥ 44 px, nenhum texto < 12 px, sem rolagem lateral em 390 px, teclado de ponta a ponta, silhueta de todas as 20 dentro da própria caixa e reproduzível com semente, só cinzas nos pixels (galeria, janela e sobreposição de silhuetas) e nada se movendo com movimento reduzido ou Efeitos "Parado".

## Painel de controle (0.4.3)

Uma só `HudWindow`, "Painel de controle", no lugar das janelas soltas de Configurações, Uso, Memória e Pesquisas. Cada ID do `panelRegistry` abre uma aba, então "abre a memória" e os outros comandos de voz seguem funcionando.

| Aba | O que tem |
|---|---|
| Voz | Entrada: mãos livres, como o VOID te escuta, serviço do navegador como reserva, silêncio que encerra a frase, dormir depois de. Saída: ativar voz, provedor, voz do sistema, volume (com o valor em %), velocidade, ouvir exemplo |
| Aparência | Tela limpa, tela cheia, visual do núcleo (2D/3D), Efeitos (Completo / Reduzido / Parado), sons de acordar e dormir |
| Respostas | Profundidade das respostas, com uma linha que explica a opção escolhida |
| Uso | Cotas e consumo; o estado da cota é palavra e peso (normal cinza, perto do limite branco, esgotado invertido), nunca matiz |
| Memória | Lista, apagar um registro, apagar tudo |
| Pesquisas | Lista, detalhe com fontes, fixar, apagar, apagar todas |
| Avançado | Diagnóstico da escuta e do navegador, perfil do aparelho, nomes das variáveis de ambiente, atalho para `?debug=voz`, tudo em `HudDisclosure` fechado |

- **Linguagem.** Fora de Avançado só aparece o que alguém diria em voz alta. Nenhum nome de variável de ambiente (`VOID_…`, `ELEVENLABS_…`): o teste de navegador lê o texto de cada aba. Mensagens do servidor mostradas em Voz apontam para Avançado em vez de citar a variável.
- **Apagar tudo** (Memória e Pesquisas) abre uma confirmação no próprio painel (`HudAlert` de decisão; "Apagar de vez" é o único botão invertido; "Cancelar" mantém tudo). Nada de `window.confirm`.
- **Sobre o Foco e a tela limpa** a janela é uma folha lateral de altura inteira (`sheet`), sem borda em cima e embaixo. Ela publica em `<html>` `--hud-sheet-shift` (metade da largura, para o lado livre) e `--hud-sheet-left` ou `--hud-sheet-right` (o quanto ocupa daquela borda). O núcleo, a legenda, "Clique para falar" e a barra de texto se deslocam para o meio do lado livre, e a barra do topo encolhe até a folha e quebra linha no que não cabe. Encostada à esquerda, o núcleo vai para a direita. Sem `backdrop-filter`. No celular a folha cobre a tela e o núcleo não se move.
- **Mover sem arrastar.** Botões de encaixe (esquerda, direita, ampliar) e, nas janelas que não são folha, setas com a alça "Mover janela" focada (16 px; Shift, 64 px). Arrastar a alça continua funcionando. Não há mais minimizar nem redimensionar pela borda.
- **Órbita do Workspace** (o núcleo encaixado no canto) fica em `--v-z-orb`, abaixo das janelas.

## Workspace (0.4.4)

- **Campo preto** (`--v-bg`) com uma grade de pontos estática (`--v-fill-2`, 1 px a cada 24 px), desligada com Efeitos Reduzido e Parado. Nada de anel, marca circular ou número decorativo.
- **O orbe é o único indicador de estado.** Encaixado no canto (desktop) ou na faixa do topo (celular), sempre em `--v-z-orb`, abaixo das janelas. Ao lado do wordmark, a faixa escreve o mesmo estado em palavras.
- **Estado combinado**, com prioridade: erro > falando > ouvindo > execução (pensando; pesquisando só com uma etapa `research-*` rodando) > dormindo ou desligado. Quando o núcleo descansa e a execução espera você, a faixa diz "Aguardando sua decisão".
- **Faixa de 48 px:** "VOID" (`--v-track-brand`), estado mono, `HudSegmented` Foco/Workspace e os painéis em texto mono. Abaixo de 1150 px, duas faixas; a de baixo rola para o lado e esmaece na borda.
- **Mensagens sem balão:** rótulo mono, linha fina à esquerda (`--v-line`) só nas suas; a resposta sendo escrita ganha uma linha branca que pulsa em opacidade (parada em Efeitos Parado). Texto em Space Grotesk.
- **Compositor = barra do Foco:** pílula em `--v-sheet` com contorno `--v-line`, que vai a `--v-line-strong` com o foco; enviar é o círculo invertido. No celular a pílula usa duas linhas.
- **Operações:** `HudChip` para o estado, `HudFrame` por etapa (colchetes só na etapa em andamento), `HudDisclosure` para o resultado, `HudTimeline` (a última marca carrega o estado da execução), `HudTable` para Modelos e atendentes, aprovação em `HudAlert` de decisão.
- **Celular (≤ 650 px):** uma só área, a conversa. Sessões e Operações abrem como `HudWindow` em tela cheia.
- **O orbe nunca cobre nada.** A coluna de Operações termina 128 px acima do rodapé (o orbe tem 92 px, a 20 px da borda): a faixa de baixo é a doca do orbe, fechada por um fio. Nenhum texto ou botão rola por baixo dele, e um controle que recebe o foco sob o orbe rola para longe. O teste de navegador procura texto e controles visíveis sob o círculo, com Operações rolada no topo, no meio e no fim, e percorre a página com Tab, a 1440, 1024, 820 e 390 px.
- **Rótulos com acento inteiro.** O estado mono usa altura de linha 1,5: com `overflow: hidden` e altura 1, o til de "DECISÃO" era cortado. Um teste compara os pixels do rótulo com e sem o corte, e outro procura palavras sem acento (decisao, execucao, sessao…) nos rótulos de estado e em toda frase de `web/app`.
- **Faixa de links rolável** (abaixo de 1150 px): a borda com links escondidos esmaece, como as abas (`useEdgeMore` do kit, `.hud-edge-row`).

## Renderer v2 (0.4.6)

- **O modelo monta peças; o host desenha.** O DisplaySchema v2 ([`src/web/display-catalog.ts`](../../src/web/display-catalog.ts)) é um mapa plano de peças do catálogo, e cada uma vira uma primitiva do kit (`runtime-panels.tsx`). Nenhuma prop carrega aparência: `tone` e `variant` são os enums do kit (neutro/ativo/decisao, corpo/apoio/titulo), e o resto é dado.
- **Marcador de peça inválida:** moldura tracejada em `--v-line-ui`, texto mono "PEÇA INDISPONÍVEL" em `--v-fg-3`. O resto da tela aparece.
- **Ações pedem gesto.** Botões e formulários só agem num clique ou envio verdadeiro (evento confiável com ativação do usuário). O botão diz no título o que vai enviar.
- **Nível aberto (iframe):** primitivas `v-*` na folha de `component-preview.ts`, só com tokens. O frame deixa passar em `style` só propriedades de layout; cor, fundo, borda, contorno, `fill` e `stroke` só com `var(--v-*)`, `currentColor`, `transparent` ou `none`. Fontes do sistema no lugar de Space Grotesk e JetBrains Mono, porque a CSP do iframe não carrega fontes.
- **Dinheiro:** símbolo na frente e duas casas, "US$ 12,40", "R$ 19,00" (espaço inquebrável). Vale para Stat com moeda em `unit` e para coluna cujo cabeçalho termina na moeda, "Preço (R$)", que aparece só como "Preço".
- **Um cabeçalho por display:** o título do display some quando a primeira peça (a raiz, ou o primeiro filho de uma Stack raiz) já diz o mesmo; as palavras de um estão todas no outro, sem acento e sem "de/do/em". O título continua como nome da região para leitores de tela.
- **Cor recusada é transparente:** `fill`/`stroke` recusados viram `none`, fundo recusado vira `transparent`. Nunca um bloco sólido no lugar da cor.
- **Bancada de displays** em `/dev/display` (mesma regra da galeria: nunca em produção na Vercel). O `npm run eval:render` e os testes de navegador fotografam ali.

## Acabamento (0.4.12)

- **Materialização:** o que o renderer mostra nasce do núcleo. Até 40% das partículas (`borrowShare`, `web/app/swarm.ts`) voam para a silhueta da peça, seguram a forma e voltam quando a peça real aparece. Curva da casa cubic-bezier(.2,.8,.2,1), voo de 400 a 700 ms conforme o tamanho, cascata de 40 ms por elemento até o 8º. As partículas voam num canvas próprio (`.void-swarm`, `--v-z-swarm`), acima das janelas e sem receber clique; no alvo, cada uma é um ponto nítido, mesmo com o núcleo apagado.
- **Silhueta do layout, nunca de pixels.** Cada primitiva do kit descreve o próprio desenho (`hud/silhouette.ts`): moldura, linhas de texto, barras, trilho do medidor, arco. O iframe de um componente gerado é só o seu retângulo. Imagens (pontilhado por luminância) ficam para quando o catálogo tiver uma peça de imagem.
- **Conteúdo primeiro:** a peça está no DOM desde o início, invisível e com `aria-busy`; aparece quando a forma fecha, ou em 1,6 s no máximo. Efeitos Reduzido: só fade. Parado ou movimento reduzido: direto, sem partícula.
- **Efeitos:** Completo; Reduzido (núcleo a 0,35×, sem grade, sem cascata, padrão quando o sistema pede menos movimento); Parado (o núcleo desenha uma forma por estado e para). A contagem de partículas se adapta ao fps (−30% após 3 s abaixo de 45 fps, piso de 400; volta após 10 s a 57 fps).
- **Orbe encaixado, microfone desligado:** anel fino (raio 0,33 do orbe, brilho 0,85) girando devagar, no canto e na faixa do celular. O teste de pixels acesos exige o anel (pixels claros longe do centro) e o giro.
- **Boot:** poeira que se condensa no estado, wordmark decodificado e cascata curta dos controles (`data-boot`, 1,4 s), ao abrir e ao acordar.
- **Som:** três sons de interface sintetizados (abrir painel, decisão, falha), desligados por padrão, nunca no hover, no mínimo 900 ms entre dois.
- **Sob o compositor:** em repouso, o estado da voz e no máximo uma ação em texto sublinhado (`.voice-action`, alvo de 24 px). Numa falha de voz, "Retomar escuta" e "Detalhes de áudio" juntas. A dica de teclado vai para `aria-describedby`.

## Cláusulas pétreas

1. **O núcleo nunca é coberto por fundo opaco.** O teste de pixels acesos (`particle-scenarios.mjs`) reprova qualquer camada que apague o núcleo (a regressão da 0.3.3). Fundo só onde há painel; nada de `backdrop-filter` sobre o canvas.
2. **O sandbox do renderer não enfraquece**: Worker, iframe de origem nula, CSP `default-src 'none'`, filtros e watchdog.
3. **Cor literal fora dos tokens só cai.** O ratchet (`tests/color-ratchet.json`) guarda o teto. Ele conta todo hex, `rgb()`, `rgba()`, `hsl()` e `hsla()` em `web/app/` (menos `tokens.css` e as fontes) e na folha do iframe (`src/web/component-preview.ts`), e conta à parte os que não são cinza. O teste falha se o número subir e também se cair sem o teto ser baixado junto, para que cada ganho fique travado. Na 0.4.0: **128 literais, 93 não cinzas** (eram 134 antes da fundação). Na 0.4.4: **0** (o canvas do núcleo pinta com `ink()` e `shade()` de `design-tokens.ts`).

## Gancho determinístico do núcleo

Para fotografar o núcleo sem variação, um teste define `window.__VOID_CORE_TEST__ = { seed }` antes de a página carregar. O núcleo passa a usar um gerador com semente (`seededRandom`, mulberry32) e fica com o relógio parado: nada se move até o teste chamar `window.__voidCore.step(n)`, que desenha `n` quadros de 1/60 s. Mesma semente e mesmos passos dão os mesmos pixels (testado). Sem o global, nada muda: o núcleo roda normalmente.

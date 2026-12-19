# Unifique o VOID na linguagem da tela limpa

A resposta curta: o VOID não precisa "virar o JARVIS". Precisa levar **a linguagem que já existe na tela limpa** (campo preto puro, núcleo de partículas brancas, rótulos mono em caixa-alta com tracking largo, pílulas, fades curtos) para as configurações, o workspace e as interfaces geradas por agente. Dos filmes, o VOID deve copiar os **princípios** e deixar a **superfície** de lado. Os princípios são: cada tela conta uma "batida" de história, widgets aparecem só quando o contexto pede, todo elemento tem função e o vermelho fica reservado para o hostil. A superfície que fica de fora é o brilho azul, o micro-texto decorativo e as mil camadas. A paleta proposta é monocromática, com **um único acento gelo `#78CDFF`**, que é a cor "listen" do protótipo aprovado e ninguém usou até hoje. O **vermelho Ultron `#FF4D4D`** aparece só em falhas e alertas. Isso substitui as três paletas que convivem hoje: a navy/ciano "Singularity OS" do workspace, a preto-e-branco do Foco e a terceira do iframe de componentes. A implementação certa é um kit próprio de tokens CSS e cerca de vinte primitivas HUD, sem Arwes, que está sem manutenção e preso ao React 18. As configurações viram um painel calmo de sete abas, sem jargão de desenvolvedor. O renderer passa a montar peças de um catálogo em vez de escrever estilo, mantendo o sandbox atual para os casos raros de código livre e ganhando evals que renderizam e fotografam. O trabalho cabe em seis fases, cada uma um PR com critério de saída mensurável. O teste de pixels acesos da 0.3.4 funciona como trava permanente contra a regressão que já apagou o núcleo uma vez.

## Os filmes vendem uma leitura instantânea, não uma ferramenta

O "visual Marvel" não é um estilo único. É uma linhagem que passou de estúdio em estúdio. The Orphanage fez o HUD final de Homem de Ferro (2008). Prologue e Perception fizeram os hologramas e aparelhos de Homem de Ferro 2. Cantina Creative cuidou dos HUDs até Era de Ultron, com Jayse Hansen liderando o Mark VII de Os Vingadores. Territory Studio fez cerca de **200 telas e 80 minutos de animação** em 11 cenários de Era de Ultron ([AWN](https://www.awn.com/vfxworld/keeping-it-user-friendly-graphic-uis-avengers-age-ultron)). Os "seres" holográficos do JARVIS e do Ultron foram desenhados pela Animal Logic ([AWN, Animal Logic](https://www.awn.com/vfxworld/animal-logic-gets-graphic-avengers-age-ultron)). Mesmo trocando de mãos, os princípios declarados se repetem. Em 2008, o HUD servia à atuação de Robert Downey Jr. Cada plano tinha um "alpha event", uma batida de história carregada por um único gráfico, e o supervisor Dav Rauch cortava tudo que não funcionaria para alguém pilotando a armadura ([befores & afters](https://beforesandafters.com/2019/03/18/heads-up-the-oral-history-of-iron-mans-original-hud)). John LePore, da Perception, resumiu que a UI "é feita para uma coisa… contar a história" e que diretores rejeitam "um monte de caixas e janelas tingidas de azul" ([Pushing Pixels](https://www.pushing-pixels.org/?p=12751)). A Cantina diz que "todo HUD precisa contar uma história" e que o boot é a batida emocional central ([ProVideo Coalition](https://www.provideocoalition.com/cantina-creative-on-designing-huds-for-movies-and-real-life/)).

O alerta mais importante para um produto real vem de Mark Coleran, pioneiro de FUI. Tela de filme "é uma ilustração e um recurso narrativo… não é uma interface. Não foi feita para ser usada". Ela é otimizada para uma leitura que "tem de acontecer instantaneamente" e para parecer complexa, enquanto software de verdade busca ser simples, e aí "a estética de filme falha" ([Pushing Pixels, Coleran](https://www.pushing-pixels.org/2021/12/21/pragmatic-futurism-and-screen-graphics-interview-with-mark-coleran.html)). O que atravessa a tela é a composição (luz, forma, movimento, som) usada para guiar a atenção. A própria Cantina avisa que acrescentar dimensionalidade a displays reais pode ser "muito distrativo e confuso" e trabalha em 2D nos produtos reais ([ProVideo Coalition](https://www.provideocoalition.com/cantina-creative-on-designing-huds-for-movies-and-real-life/)).

### JARVIS e Ultron são opostos de forma, e o VOID pode usar os dois

O "azul JARVIS" é um mito simplificado. O Mark II era principalmente ciano. O Mark III era **majoritariamente branco com cores de acento**. O Mark VII deslocou para vermelho e mais densidade ([befores & afters](https://beforesandafters.com/2019/03/18/heads-up-the-oral-history-of-iron-mans-original-hud); [The Next Web](https://thenextweb.com/news/jayse-hansen-on-creating-tools-the-avengers-use-to-fight-evil-touch-interfaces-and-project-glass)). O vocabulário comum é este: medidores periféricos pequenos que crescem quando necessários, um retículo central, bússola e altímetro em faixas, uma fileira inferior persistente de cinco ícones e todo o resto contextual ([scifiinterfaces](https://scifiinterfaces.com/2015/07/01/iron-man-hud-a-breakdown/)). Como entidade, o JARVIS de Era de Ultron é uma base esférica com um "coração" central e anéis girando, e **a forma de onda da fala dirige o movimento**: quando ele fala, os dados vibram e os anéis animam de outro jeito ([AWN, Animal Logic](https://www.awn.com/vfxworld/animal-logic-gets-graphic-avengers-age-ultron)). É exatamente o que o núcleo do VOID já faz. O estado `speak` emite anéis a partir do nível real de áudio (`web/app/particle-core.ts:44-55, 231`).

O Ultron foi desenhado como antagonista de forma: "consideravelmente mais sofisticado, louco, maior e ornamentado". A superfície é "fraturada e angular", com "pops e pings" de movimento, evitando o orgânico porque ele é "uma estrutura complexa de código". Ele cresce do centro para fora, e seus fluxos de dados viram apêndices em lança que perfuram o JARVIS ([AWN, Animal Logic](https://www.awn.com/vfxworld/animal-logic-gets-graphic-avengers-age-ultron)). A convenção do vermelho como hostil vem de antes: o HUD do Iron Monger era vermelho monocromático para parecer militar ([befores & afters](https://beforesandafters.com/2019/03/18/heads-up-the-oral-history-of-iron-mans-original-hud)).

| Eixo | JARVIS (o VOID em estado normal) | Ultron (o VOID em falha/alerta) |
|---|---|---|
| Forma | Círculos, anéis concêntricos, simetria | Estilhaços, cortes angulares assimétricos |
| Movimento | Contínuo, suave, exponencial | Em degraus (`steps()`), tremor curto, "pops" |
| Cor | Branco com um acento frio | Vermelho, só no elemento afetado |
| Crescimento | Abre em leque e recolhe | Cresce do centro para fora |
| No VOID hoje | Estados `listen`/`think`/`speak` do núcleo | Estado `error` já usa jitter radial e flicker (`particle-core.ts:293-296`) |

Nenhuma fonte primária dá hex, espessura de linha ou fonte dos HUDs do JARVIS e do Ultron. A única tipografia documentada é a OCR-A do Iron Monger ([befores & afters](https://beforesandafters.com/2019/03/18/heads-up-the-oral-history-of-iron-mans-original-hud)). Isso libera o VOID de "acertar a cor do filme" e permite partir do que o usuário já aprovou.

### O que pegar e o que deixar no cinema

Vale pegar a **batida por estado**: um gráfico-herói para boot, escuta, pensamento, resposta e alerta. No VOID, esse herói é sempre o núcleo. Também vale pegar os **widgets contextuais que crescem sob demanda** em volta de uma barra mínima persistente, os **rótulos curtos em caixa-alta**, a **linha fina** como estrutura e o **boot como momento emocional**. Deve ficar de fora a densidade de "mais de 1.000 elementos" do Mark VII ([ProVideo Coalition](https://www.provideocoalition.com/marvels_the_avengers_taking_the_hud_to_new_heights/amp/)), os rótulos crípticos tipo "N -8 W -97 RNG EL" que a crítica aponta como carga cognitiva ([scifiinterfaces](https://scifiinterfaces.com/2015/07/21/iron-man-hud-1-person-view/)), o brilho volumétrico, os painéis 3D e qualquer interação só por gesto. Hansen resume o caminho barato: sem pesquisa "você acaba com um monte de círculos e texto aleatório" ([Pushing Pixels, Hansen](https://www.pushing-pixels.org/?p=7447)). O workspace atual já tem exemplos desse padrão: o campo de boas-vindas mostra "S / 01" e "+ 00.00" decorativos, e o rodapé diz "Singularity OS · 4.1" num app que está na 0.3.4 (`web/app/console.tsx:740, 1153`). Em Era de Ultron, a Territory também notou que animações bonitas isoladas falhavam quando muitas telas se moviam do mesmo jeito ao mesmo tempo ([AWN](https://www.awn.com/vfxworld/keeping-it-user-friendly-graphic-uis-avengers-age-ultron)). Coreografia vale mais que quantidade.

## Preto, branco e um único gelo: a linguagem visual do VOID

A auditoria do código mostra o problema central. O núcleo desenha **partículas brancas `rgb(255,255,255)` em canvas `#000`** com blending aditivo (`web/app/particle-core.ts:229, 239-241`), e o Foco e a tela limpa seguem o protótipo quase 1:1 (`web/app/styles.css:289-365`). Já o resto do app usa outra paleta. O `styles.css` tem 483 linhas, **89 valores hex distintos** e 13 raios diferentes, e só 15 custom properties, todas da metade navy/ciano. O iframe de componentes gerados usa uma terceira paleta (`#10131a`, `#1c2230`, `#9cdbff`, em `src/web/component-preview.ts:19-26`). O choque mais visível acontece quando o usuário abre "Configurações" a partir da tela limpa: surge uma janela navy/ciano por cima do preto puro (`console.tsx:1052`). A linguagem nova é a da tela limpa, generalizada.

### Paleta: monocromia com contraste medido

Os valores abaixo saem do núcleo e do protótipo (`docs/design/void-particles-prototype.html:29-111`). As razões de contraste sobre `#000` foram calculadas com a fórmula de luminância relativa do WCAG. A meta é o critério AA de 4,5:1 para texto normal ([W3C 1.4.3](https://w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)) e 3:1 para bordas de componentes e objetos gráficos ([W3C 1.4.11](https://w3.org/WAI/WCAG22/Understanding/non-text-contrast)).

| Papel | Valor | Contraste em #000 | Regra |
|---|---|---|---|
| Campo | `#000` | — | Sempre preto puro, nunca navy |
| Texto principal | `#FFFFFF` | 21:1 | Conteúdo, valores |
| Texto 2 | `#D6D6D6` | 14,5:1 | Rótulos de estado (já usado em `.focus-state`) |
| Texto 3 | `#A6A6A6` | 8,6:1 | Secundário, descrições |
| Texto 4 | `#8A8A8A` | 6,1:1 | Dicas; o tom mais escuro permitido para texto |
| Linha decorativa | branco 18% (≈`#2E2E2E`) | 1,55:1 | Só decoração, nunca a borda de um controle |
| Divisória | branco 28% (≈`#474747`) | 2,3:1 | Separadores entre blocos |
| Borda de controle | branco 44% (≈`#707070`) | 4,2:1 | Inputs, botões, abas. Abaixo de ~36% reprova o 3:1 |
| Acento gelo | `#78CDFF` | 12:1 | "Ativo/ao vivo": aba selecionada, toggle ligado, progresso, streaming |
| Alerta Ultron | `#FF4D4D` | 6,4:1 | Falha, sem conexão, orçamento estourado, ação destrutiva |
| Núcleo em erro | `#FF7373` | 7,9:1 | Tint das partículas só no estado `error` (é o tint aprovado no protótipo) |
| Foco | `#FFFFFF`, 2 px | 21:1 | Substitui o anel atual |

O acento não é inventado. O protótipo já definia tints por estado, e o de `listen` era `[120,205,255]`. Eles ficaram atrás de uma prop `tint` desligada por padrão e o app nunca os implementou (`prototype:105-111, 405`). A regra de uso é dura: o acento marca **o que está vivo agora** e não deve ocupar mais que uma fração mínima da tela. O verde de "concluído" e o âmbar de "aprovação" do workspace atual (`--complete #9bdfc2`, `--approval #edc985`) saem. Concluído vira branco com um ícone de check. "Aguardando sua decisão" vira acento gelo com colchetes, porque é exatamente o momento em que o VOID está vivo esperando o usuário. O vermelho nunca carrega significado sozinho. Ele vem sempre acompanhado de texto, ícone ou do tremor do núcleo, o que atende ao critério de não depender só de cor.

A auditoria encontrou uma falha concreta aqui. O anel de foco do botão invisível da tela limpa é `1px solid #ffffff40`, cerca de **2,0:1 sobre preto** (`styles.css:317-335`). Isso fica abaixo do 3:1 que o WCAG pede para indicadores visuais de estado ([W3C 1.4.11](https://w3.org/WAI/WCAG22/Understanding/non-text-contrast)) e do critério de aparência de foco do WCAG 2.2 ([W3C, WCAG 2.2](https://w3.org/WAI/standards-guidelines/wcag/new-in-22/)). O token `--v-focus` corrige isso no app inteiro.

### Tipografia: as duas fontes do protótipo, finalmente carregadas

O protótipo aprovado usa **Space Grotesk 400/500/600** e **JetBrains Mono 400/500** (`prototype:10-12`). Em produção nenhuma fonte é carregada. O `layout.tsx` só importa `styles.css`, o `.focus-shell` pede Space Grotesk que nunca chega e os rótulos mono caem em Consolas/Cascadia (`web/app/layout.tsx:1-10`, `styles.css:6-7, 289-292`). Para o Google Fonts não há saída, porque o CSP da página tem `font-src 'self'` (`web/proxy.ts:17`) e bloquearia o CDN. A solução é auto-hospedar: copiar os woff2 do subset `latin` dos pacotes Fontsource para `web/app/fonts/` e declarar via `next/font/local`, com `display: swap`. O subset `latin` basta para português. Uma checagem de cmap encontrou todos os `ãçéõâêíóúà` e maiúsculas acentuadas nesse subset ([npm @fontsource](https://registry.npmjs.org/@fontsource/orbitron)). A JetBrains Mono tem `latin`, `latin-ext`, cirílico, grego e vietnamita, de 100 a 800, e a Space Grotesk tem `latin`, `latin-ext` e vietnamita, de 300 a 700 ([npm @fontsource](https://registry.npmjs.org/@fontsource/orbitron)).

A divisão de papéis é simples. **Space Grotesk** vai em texto corrido, chat, legendas e descrições de configuração, com mínimo de 14 px no desktop e 16 px em inputs no Android. **JetBrains Mono** vai em rótulos em caixa-alta com tracking `.12em`, números com `tabular-nums` e a marca "VOID" com tracking `.32em`, como no protótipo. Uma terceira fonte "HUD" como Orbitron fica de fora. A própria Google Fonts a descreve como "destinada a uso display" ([Google Fonts](https://fonts.google.com/specimen/Orbitron/about)), ela só tem subset `latin` e puxaria o VOID para o clichê gamer que a tela limpa evita. Também acabam os rótulos de 8–10 px que a auditoria encontrou (`.kicker` e `.technical` em 10 px, `.field-index` em 9 px e 8 px no mobile, em `styles.css:30-32, 67, 201-203`). **O menor texto do app passa a ser 12 px**, e só para rótulos mono em caixa-alta.

### Linhas, molduras e o que nunca brilha

A estrutura é feita de **linhas de 1 px**, não de superfícies coloridas. Painéis ficam quase pretos, rótulos em mono e com divisórias finas. Os cantos de painéis usam um corte diagonal pequeno (`clip-path: polygon()` com `--v-cut`), e o painel ativo ganha **colchetes de canto**. Esse é o modelo do augmented-ui: corta o elemento, desenha a borda num pseudo-elemento com o mesmo polígono e põe o inlay no outro ([augmented-ui docs](https://augmented-ui.com/docs)). Mas vale escrever à mão. O augmented-ui está parado desde 2020–2022, cria contextos de empilhamento que mudam o z-index e quebra algumas ferramentas de CSS ([augmented-ui docs](https://augmented-ui.com/docs); [npm](https://registry.npmjs.org/augmented-ui)). Há um detalhe técnico que manda na implementação: `clip-path` também recorta `outline` e `box-shadow`, então o anel de foco precisa morar num wrapper sem recorte. As **pílulas** (`999px`) continuam para tudo que é ação primária e conversa (barra de texto, botões do Foco), porque são a assinatura da tela limpa. Os cortes angulares ficam para contêineres de dados. Assim os 13 raios atuais caem para três: pílula, corte e zero.

O brilho é estático, pequeno e raro: no máximo um `drop-shadow` de 4 px no elemento ativo, nunca em linhas de lista. Pulsar é animar a `opacity` de uma camada de brilho pré-renderizada, nunca animar blur ou sombra. O motivo vem dos números. No teste do Chrome, um blur animado levou o frame de GPU a ~90 ms contra um orçamento de 16 ms, e a técnica de cópias pré-borradas com cross-fade de opacidade chegou a 60 fps até num Moto G4 ([Chrome Developers](https://developer.chrome.com/blog/animated-blur.md.txt)). Scanlines e ruído entram, se entrarem, como uma única sobreposição estática de baixa opacidade, desligada no modo de efeitos reduzidos. A tela limpa não recebe nenhuma.

### Movimento: JARVIS no normal, Ultron no erro

O núcleo já define a curva da casa: aproximação exponencial dos parâmetros e `cubic-bezier(.2,.8,.2,1)` no encaixe de 0,7 s (`particle-core.ts:199-205`, `styles.css:272-287`). As durações já usadas na tela limpa e no protótipo (0,18 s, 0,28 s, 0,5 s, 0,7 s) viram a escala oficial. Entradas em cascata usam 40 ms por item, limitadas aos ~8 primeiros, e o resto aparece de uma vez. Só se anima `transform`, `opacity` e, para "desenhar" linhas, `stroke-dashoffset`. O "texto decifrando" fica restrito a títulos de janela, uma vez na montagem e em 300–600 ms. O texto real fica num irmão visualmente oculto e a animação roda num `span aria-hidden`, para o leitor de tela não ouvir caracteres aleatórios. Em falha entra o movimento Ultron: entrada em degraus (`steps(4)`), um deslocamento curto de 2–3 px e cortes assimétricos. O vermelho, os estilhaços e os pops ficam confinados ao `HudAlert` e ao estado `error` do núcleo, e nunca se espalham pela tela.

O boot é a batida que a Cantina chama de central ([ProVideo Coalition](https://www.provideocoalition.com/cantina-creative-on-designing-huds-for-movies-and-real-life/)). No VOID, ao logar ou acordar, a poeira do `sleep` se condensa no anel de `listen`, o wordmark "VOID" decifra uma vez e os controles entram em cascata. O núcleo já faz a metade disso com o morph poeira↔anel (`particle-core.ts:316-318`).

### Som: o que existe é bom, e os filmes não ensinam nada aqui

A pesquisa não achou nenhuma fonte sobre o som dos HUDs do Homem de Ferro ou de Era de Ultron. Qualquer "som de JARVIS" seria invenção. O VOID já tem um bom ponto de partida. `chime()` sintetiza em Web Audio, sem arquivos: dó5→sol5 para acordar e sol4→dó4 para dormir, com seno mais triângulo uma oitava abaixo e ganho mestre 0,35 (`particle-core.ts:356-380`). A proposta é estender a mesma família sintetizada com no máximo três sons novos: abrir painel, decisão necessária e erro. Os três ficam desligados por padrão sob uma opção "Sons de interface". As regras: um som por transição de estado, nunca em hover e nunca em sequência.

### Densidade: cada superfície tem um teto

| Superfície | Elementos visíveis | Movimento simultâneo | Brilho |
|---|---|---|---|
| Tela limpa | Só o núcleo; texto só em alerta, legenda sem voz ou barra (`src/web/clean-screen.ts:52-85`) | Núcleo | Nenhum fora do núcleo |
| Foco | Núcleo + marca + rótulo de estado + uma legenda | Núcleo + ≤1 transição de UI | Nenhum |
| Workspace | Conversa + Operações + trilho de sessões | ≤2 transições de UI | 1 elemento ativo |
| Configurações | Uma aba por vez | Só a troca de aba | Nenhum |
| Avançado/diagnóstico | Denso permitido, sempre em mono | Nenhum | Nenhum |

Micro-texto só existe se vier de dado real. Hansen observa que até o micro-texto minúsculo do Mark VII se relacionava com o ponto da história ([ProVideo Coalition](https://www.provideocoalition.com/marvels_the_avengers_taking_the_hud_to_new_heights/amp/)). Número decorativo é proibido.

### O conjunto de tokens

Os tokens vivem num único `web/app/tokens.css` importado pelo `layout.tsx`. Um espelho TypeScript (`src/web/design-tokens.ts`) alimenta a folha de estilo do iframe e o catálogo do renderer, e um teste unitário garante que os dois não divergem.

```css
:root {
  color-scheme: dark;
  /* cor */
  --v-bg: #000;
  --v-panel: rgb(6 6 6 / .92);          /* sobre o canvas, sem backdrop-filter */
  --v-fill-1: rgb(255 255 255 / .04);   /* hover */
  --v-fill-2: rgb(255 255 255 / .08);   /* selecionado, trilho */
  --v-fg: #fff;  --v-fg-2: #d6d6d6;  --v-fg-3: #a6a6a6;  --v-fg-4: #8a8a8a;
  --v-line-deco: rgb(255 255 255 / .18);
  --v-line: rgb(255 255 255 / .28);
  --v-line-ui: rgb(255 255 255 / .44); /* bordas de controle, ≥3:1 */
  --v-line-strong: rgb(255 255 255 / .7);
  --v-accent: #78cdff;  --v-accent-line: rgb(120 205 255 / .5);
  --v-alert: #ff4d4d;   --v-alert-fill: rgb(255 77 77 / .1);  --v-alert-core: #ff7373;
  --v-focus: #fff;
  /* geometria */
  --v-hair: 1px; --v-focus-w: 2px; --v-focus-off: 3px;
  --v-cut-s: 6px; --v-cut-m: 12px; --v-bracket: 10px;
  --v-pill: 999px;
  --v-s1: 4px; --v-s2: 8px; --v-s3: 12px; --v-s4: 16px; --v-s5: 24px; --v-s6: 32px; --v-s7: 48px;
  --v-target: 44px;
  /* tipo */
  --v-font-ui: var(--font-space-grotesk), system-ui, sans-serif;
  --v-font-mono: var(--font-jetbrains-mono), ui-monospace, monospace;
  --v-t-label: 12px; --v-t-sm: 14px; --v-t-md: 16px; --v-t-lg: 20px; --v-t-xl: 28px;
  --v-track-label: .12em; --v-track-brand: .32em;
  /* brilho (estático) */
  --v-glow: 0 0 4px rgb(255 255 255 / .35);
  --v-glow-accent: 0 0 6px rgb(120 205 255 / .35);
  /* movimento */
  --v-ease: cubic-bezier(.2,.8,.2,1);
  --v-ease-ultron: steps(4, jump-end);
  --v-d1: 120ms; --v-d2: 180ms; --v-d3: 280ms; --v-d4: 500ms; --v-d5: 700ms;
  --v-stagger: 40ms;
  /* camadas */
  --v-z-canvas: 0; --v-z-shell: 1; --v-z-orb: 15; --v-z-window: 20;
  --v-z-window-active: 30; --v-z-command: 40; --v-z-alert: 50; --v-z-debug: 60;
}
@media (prefers-reduced-motion: reduce) {
  :root { --v-d1: 0ms; --v-d2: 0ms; --v-d3: 0ms; --v-d4: 0ms; --v-d5: 0ms; --v-stagger: 0ms; }
}
:root[data-effects="low"] { --v-glow: none; --v-glow-accent: none; --v-stagger: 0ms; }
```

A escada de z-index muda de propósito. Hoje o orbe acoplado fica em z 45, acima das janelas (20/30) e do overlay de comandos (40) (`styles.css:278-286`), e cobre qualquer janela que chegue ao canto inferior direito. Com o orbe abaixo das janelas e as janelas evitando a área dele ao serem posicionadas, o foco nunca fica escondido.

## Vinte primitivas HUD servem ao app e ao renderer

O kit é escrito à mão, por uma razão objetiva. O Arwes é a referência mais completa (molduras, texto animado, bleeps, animator), mas seu README diz que o projeto "não é mais mantido". A última versão no npm é de **5 de fevereiro de 2025**, a peer dependency é **React 18** e ele "não funciona com React strict mode nem React Server Components" ([GitHub arwes](https://github.com/arwes/arwes); [npm @arwes/react](https://registry.npmjs.org/@arwes/react)). O VOID roda Next 16 com React 19.3 (`package.json`). Como a licença é MIT, dá para ler o código do Arwes como referência de design. Como dependência, não serve. Primitivas sem estado (molduras, painéis, tabelas) podem ser server components sem JavaScript. As que têm interação são client components finos.

| Primitiva | Para que serve | Regra que não se negocia |
|---|---|---|
| `HudStack` / `HudGrid` | Layout vertical e em colunas | Colunas como enum 1–4; espaçamento só por token |
| `HudFrame` | Moldura com corte de canto e colchetes opcionais | Foco desenhado num wrapper sem `clip-path` |
| `HudWindow` | Janela/folha que substitui `FloatingWindow` | `aria-modal`, focus trap, Esc devolve o foco a quem abriu, mover sem arrastar |
| `HudTabs` | Abas das configurações | Padrão ARIA de tabs, setas e Home/End; aba ativa marcada com acento |
| `HudSegmented` | Foco/Workspace, 2D/3D, níveis de efeito | `aria-pressed` ou radiogroup verdadeiro, nunca um `span` no meio |
| `HudButton` | Ações primárias (pílula), secundárias e destrutivas | Alvo ≥44 px; variante destrutiva em vermelho Ultron |
| `HudSwitch` | Liga/desliga | Rótulo em linguagem simples e estado lido em voz |
| `HudSlider` | Volume, velocidade, pausa | Sempre mostra o valor atual |
| `HudSelect` | Escolhas fechadas | Nativo estilizado; 16 px no mobile |
| `HudField` | Texto e senha | Erro em vermelho com texto, nunca só cor |
| `HudDisclosure` | "Detalhes técnicos" recolhidos | Fechado por padrão |
| `HudStat` | Número-chave com rótulo mono | `tabular-nums`; unidade separada |
| `HudMeter` | Cota, progresso, medidor radial | `role="meter"` com `aria-valuenow` e texto |
| `HudChart` | Barras e linha | Eixo zero visível; série única em branco, destaque em acento |
| `HudTable` | Dados tabulares | Cabeçalho mono; sem brilho em linhas |
| `HudList` | Memórias, pesquisas, sessões | Virtualizar acima de ~200 itens |
| `HudTimeline` | Linha do tempo de Operações | Coluna de hora mono fixa |
| `HudChip` | Estado curto (ativo, falhou, aguardando) | Ícone + texto, nunca cor sozinha |
| `HudAlert` | O "momento Ultron" | `role="alert"`, cortes assimétricos, entrada em degraus |
| `DecipherText` | Títulos com efeito de decodificação | `aria-hidden` na animação; desliga com movimento reduzido |

Esse kit é o vocabulário que o renderer vai usar. Escrever as primitivas uma vez e expô-las tanto à UI humana quanto ao agente garante coerência por construção, e não por esperança.

## Configurações viram um painel calmo de sete abas

Hoje não existem abas. São oito IDs de painel abertos um de cada vez como `FloatingWindow` arrastável (`src/web/ui-contracts.ts:3-12, 52-67`). "Configurações" é um formulário longo de cinco `fieldset`s (`console.tsx:747-890`), e o de Microfone é dominado por diagnóstico bruto: dois blocos `<dl>` com estado da escuta, barge-in, contexto seguro, política, pacote, último erro e navegador. A interface ainda expõe variáveis de ambiente ao usuário final (`VOID_BARGE_IN=off`, `VOID_DEBUG_VOICE=1`, `ELEVENLABS_MODEL_ID`, em `console.tsx:796-799, 843-858`). Nove classes usadas no TSX não têm CSS nenhum. Por causa de `.listening-diagnostics` sem estilo, cada rótulo aparece duas vezes, no `<dt>` e repetido no `<dd>` (`console.tsx:793-808`). As configurações devem ser a tela mais calma do produto. Essa também é a lição dos sci-fi que funcionam de verdade, como os menus de Destiny e os painéis automotivos da Territory: hierarquia por escala, cor semântica consistente e áreas não interativas claramente inertes ([Game Developer](https://gamedeveloper.com/design/what-to-steal-from-destiny-s-ui); [Built In](https://builtin.com/articles/sci-fi-ui)).

A proposta é uma única `HudWindow` chamada "Painel de controle", com sete abas que absorvem os painéis soltos. O `panelRegistry` continua existindo, e cada ID passa a abrir uma aba. Assim as intenções de voz atuais ("abre as configurações", "abre a memória", em `src/web/ui-intents.ts:1-60`) seguem funcionando sem mudança de contrato.

| Aba | Conteúdo | De onde vem |
|---|---|---|
| Voz | Entrada: mãos livres, "Como o VOID te escuta" (motor), "Silêncio que encerra a frase" (pausa 0,5–4 s), "Dormir depois de" (5–30 min). Saída: ativar voz, provedor, voz do sistema, volume **com leitura**, velocidade, "Ouvir exemplo" | Fieldsets Microfone e Voz de saída |
| Aparência | Tela limpa, tela cheia, núcleo 2D/3D, **Efeitos: Completo / Reduzido / Parado**, sons de acordar/dormir, sons de interface, tint de alerta no núcleo | Aparência + Núcleo |
| Respostas | "Profundidade das respostas" (hoje "Esforço"), com uma linha explicando cada opção | Respostas |
| Uso | Cotas e limites com `HudMeter` | `ProviderPanel` |
| Memória | Lista, apagar item, apagar tudo (destrutivo, com confirmação) | `MemoryPanel` |
| Pesquisas | Lista e detalhe com fontes | `ResearchPanel` |
| Avançado | Diagnóstico de escuta, perfil do dispositivo, pacote de reconhecimento, variáveis de ambiente, atalho para `?debug=voz`, tudo dentro de `HudDisclosure` fechado | O que hoje polui Microfone e Voz |

A regra de linguagem é simples: na interface só aparece o que o Joelson diria em voz alta. Nome de variável de ambiente, "barge-in" e "Diagnóstico · code" ficam em Avançado. O texto que fala em "toque no anel", resquício do anel antigo, vira "toque no núcleo" (`console.tsx:755`), e o resumo da ferramenta `ui.switchMode`, que diz "focus mostra só o anel central", é atualizado (`src/web/ui-runtime.ts:22-24`).

As correções de acessibilidade que a auditoria achou entram nesta fase. `FloatingWindow` é `role="dialog"` sem `aria-modal` e sem focus trap (`web/app/window-manager.tsx:44-47, 82`). O seletor de vista mistura um `<span>` "Workspace" entre botões, e o botão Foco tem `aria-pressed={false}` constante (`console.tsx:1127-1129`). Mover e redimensionar janelas só por arrasto viola o critério 2.5.7 (Dragging Movements, AA), que exige alternativa com um ponteiro sem arrastar ([W3C, WCAG 2.2](https://w3.org/WAI/standards-guidelines/wcag/new-in-22/)). A `HudWindow` resolve com botões de encaixe (esquerda, direita, maximizar) e movimento por teclado. No Android ela vira folha em tela cheia com as abas em rolagem horizontal, sem janelas flutuantes.

Sobre a tela limpa, o painel abre como **folha lateral preta** (`--v-panel`), com o núcleo ainda visível ao lado. Ele não usa `backdrop-filter`, porque o blur teria de ser recalculado a cada frame do canvas vivo. Fica transparente onde não há painel, para não repetir a regressão da 0.3.3. Naquela versão, uma camada opaca escondeu o núcleo, e o CSS atual registra o motivo ao lado de `.clean-shell { background: transparent }` (`styles.css:317-335`).

### O workspace troca o "Singularity OS" pelo campo preto

O workspace é um dashboard navy/ciano separado, com sidebar de 238 px, topbar de 68 px e duas colunas. Ele carrega **três metáforas de núcleo concorrentes**: o orbe de partículas no canto, o `SingularityRing` em SVG da 0.1 na boas-vindas e no cabeçalho da conversa (`web/app/singularity.tsx:1-27`), e o círculo ciano da marca (`styles.css:19-24`). A proposta tem cinco movimentos. O fundo vira `#000`, com uma grade de pontos estática opcional a ~3% de opacidade, desligada em efeitos reduzidos. O `SingularityRing` e o `brand-mark` são apagados, e o **orbe de partículas vira o único indicador de estado**. A topbar desce para uma faixa de 48 px com o wordmark "VOID", o rótulo de estado mono e um `HudSegmented` Foco/Workspace de verdade. As mensagens perdem os balões: ficam o kicker mono "VOCÊ"/"VOID", uma linha fina à esquerda (branca 28% para o usuário e acento gelo só na resposta que está sendo transmitida) e texto em Space Grotesk. O compositor passa a ser **a mesma barra em pílula do Foco**, para a conversa parecer a mesma nos dois modos. Operações vira um painel de instrumentos: `HudTimeline` para a linha do tempo, cartões de etapa em que só o passo ativo ganha colchetes, "Modelos" em `HudTable` mono e aprovação como `HudAlert` em tom de decisão (gelo, não vermelho). O kicker em inglês "Spatial workspace" e o título "VOID · Singularity OS" saem (`web/app/workspace.tsx:63`, `layout.tsx`).

Unificar o núcleo também corrige um problema semântico. Hoje o estado `research` do núcleo é *adivinhado* por uma regex sobre o rascunho (`/pesquis|research|fontes|lendo /i`, em `console.tsx:251-261`), enquanto os estados de execução vivem só no anel SVG. O núcleo deve ler um estado combinado, com prioridade erro > fala > escuta > execução (pensando/pesquisando, a partir de eventos reais) > dormindo/desligado. A partir daí o orbe no canto conta a mesma história que o anel contava, e o anel pode morrer sem perda.

## O renderer deixa de escrever estilo e passa a montar peças

O VOID gera UI em dois níveis. O primeiro é um JSON declarativo (`DisplaySchema`) com só três blocos (card, tabela, gráfico de barras), renderizado no DOM do host no estilo ciano (`web/app/runtime-panels.tsx:1-46`). O segundo é TSX livre escrito pelo "component author", compilado com esbuild e executado num Worker dentro de um iframe de origem opaca com CSP estrita (`src/web/preview-worker.mjs`, `src/web/component-preview.ts:30-34`). A segurança está bem feita. O problema é de design: os prompts não têm **nenhuma** orientação visual. O `VOID_UI_DESIGN` não menciona cores, fontes, movimento nem tom (`src/agents/AgentRenderer.ts:17-25`). O `VOID_UI_AUTHOR` convida a usar "inline styles or a style element" (`src/agents/DevAgent.ts:28-34`). As classes utilitárias que o iframe oferece (`.stack`, `.card`, `.muted`) nunca são mencionadas ao modelo. E os evals verificam o código-fonte por regex: "Componentes são compilados e inspecionados no código; não são renderizados" (`docs/model-roles-eval.md:82-85`).

A indústria convergiu, até o fim de 2026, numa taxonomia de três níveis. **Estático**: o agente escolhe um componente pronto e preenche props. **Declarativo**: o agente emite uma árvore JSON de primitivas permitidas e o host renderiza com o próprio design system. **Aberto**: o agente entrega HTML num iframe e troca "consistência e segurança por flexibilidade" ([CopilotKit](https://copilotkit.ai/blog/the-developer-s-guide-to-generative-ui-in-2026)). O declarativo amadureceu. O A2UI 1.0 saiu em 11 de novembro de 2026 com a promessa de que agentes "usam seu design system e nada mais" ([Google Developers](https://developers.googleblog.com/en/a2ui-1-0-generative-ui)). A spec 1.0 chega a declarar inválido um `createSurface` que traga `theme`, delegando o estilo inteiro ao tema nativo ([A2UI v1.0](https://a2ui.org/specification/v1.0-a2ui/)). O json-render, da Vercel, segue a mesma linha: o desenvolvedor define componentes com Zod, o LLM emite uma árvore plana que só referencia o catálogo, sem execução de código arbitrário ([InfoQ](https://www.infoq.com/news/2026/03/vercel-json-render); [README](https://cdn.jsdelivr.net/gh/vercel-labs/json-render@main/README.md)). A lição é **estrutural, não de prompt**: o jeito confiável de manter a UI gerada dentro da marca é tirar o estilo do alcance do modelo.

### Três níveis, com o declarativo como padrão

O nível estático já existe: Uso, Memória e Pesquisas são painéis fixos acionados por intenção. O salto está no nível declarativo. O `DisplaySchema` evolui para uma v2 no formato de mapa plano `{ root, elements: { id: { type, props, children } } }`, o mesmo de json-render e A2UI, que permite renderizar assim que `root` chega ([A2UI v1.0](https://a2ui.org/specification/v1.0-a2ui/)). O catálogo é o subconjunto de dados do kit: Stack, Grid, Frame, Stat, Meter, Chart, Table, List, Timeline, Chip, Alert, Disclosure, Tabs, Button e campos de formulário. As props são **enums semânticos** (`tone: neutro | acento | alerta`, `size: s | m | l`, `columns: 1–4`), sem cor, CSS ou pixel. A recomendação é escrever o catálogo no próprio repositório, sem adotar o json-render, porque o VOID hoje tem dependências mínimas (Next, React, `react-reconciler`, esbuild, pg) e nem Zod. O formato compatível mantém a porta aberta para migrar depois. O prompt do renderer passa a ser **gerado a partir do catálogo**, como o `catalog.prompt()` do json-render e o `generate_system_prompt` do A2UI ([README](https://cdn.jsdelivr.net/gh/vercel-labs/json-render@main/README.md); [A2UI v0.9](https://developers.googleblog.com/en/a2ui-v0-9-generative-ui/)), mais 5–10 exemplos few-shot no estilo VOID. A validação acontece por elemento. Nós inválidos viram placeholder em vez de derrubar a superfície, há uma rodada de reparo com códigos de erro no estilo `UNALLOWED_CHILD` do A2UI ([A2UI v1.0](https://a2ui.org/specification/v1.0-a2ui/)) e, se nada der certo, o fallback é um card de texto. Ações são nomeadas e executadas pelo host. As que têm efeito colateral exigem gesto do usuário, como os `requiresUserActivation` do A2UI ([A2UI v1.0](https://a2ui.org/specification/v1.0-a2ui/)), para que uma UI contaminada por prompt injection não consiga disparar ferramentas.

A decisão do `AgentRenderer` (`reuse | display | author | clarify`, em `AgentRenderer.ts:62-117`) muda de viés. `display` passa a ser o padrão, e `author` fica restrito a interações com estado local que o catálogo não cobre, como timer, jogo ou editor. Os dados apoiam usar modelos médios e sem raciocínio nessa função. No benchmark SchemaGUI, um modelo aberto de 27B chegou a **99,6% de viabilidade de schema**, e o modo "thinking" *piorou* a qualidade em ~10 pontos enquanto multiplicava os tokens por ~10 ([SchemaGUI](https://arxiv.org/pdf/2608.22390)). A configuração atual do VOID, com esforço `none` para o renderer e `low` para o autor (`src/models/providers/PaidRoutingProvider.ts:1-50`), está certa e deve ficar.

### O sandbox fica; o estilo livre sai

O nível aberto continua, com todo o isolamento atual intacto: Worker com APIs perigosas removidas, iframe `sandbox="allow-scripts"` de origem nula, CSP `default-src 'none'`, filtros de tags, props e eventos e watchdog de 2 s (`src/web/preview-frame.mjs:11-86`, `src/web/api.ts:855-866`). Ele segue a mesma arquitetura que o MCP Apps padronizou para HTML de terceiros: iframe isolado, CSP negando por padrão e dados só por mensagens mediadas pelo host ([MCP Apps spec](https://raw.githubusercontent.com/modelcontextprotocol/ext-apps/main/specification/2026-01-26/apps.mdx)). Shadow DOM não serve de alternativa, porque só encapsula estilo e o script continua no realm da página. O que muda é o estilo. A folha embutida do preview troca a terceira paleta pelos tokens, gerados do mesmo `design-tokens.ts`. As primitivas HUD são **injetadas no escopo do Worker**, como `Counter` e `Toggle` já são hoje. O prompt `VOID_UI_AUTHOR` lista essas primitivas e proíbe cores literais, fontes, sombras, gradientes e animações próprias. O `compileComponent` (`src/web/component-compiler.ts:1-22`) rejeita fontes com hex, `rgb()`, `hsl()`, `font-family`, `box-shadow` ou `filter` e devolve um diagnóstico ao loop de duas tentativas que já existe. Como última barreira, o frame filtra objetos `style` para uma lista de propriedades de layout com valores `var(--v-*)`. Também vale corrigir dois detalhes. A janela gerada recarrega a cada ativação porque a `key` do iframe inclui `windowActivation`, e por isso perde o estado do formulário (`console.tsx:971-975`). E a lista de tags bloqueadas contém o token `buttonlink`, duas palavras coladas por engano (`preview-frame.mjs:13`).

Há uma incerteza aqui. O CSP do preview (`default-src 'none'`) bloqueia fontes, e não está claro se `font-src 'self'` funciona num documento de origem opaca. O caminho robusto é `font-src data:` com o subset `latin` de JetBrains Mono embutido, ou aceitar o fallback mono do sistema dentro do iframe. Isso precisa ser testado antes de virar decisão.

### Evals que enxergam pixels

Os benchmarks de 2026 usam três camadas. Primeiro, uma porta dura de validade de schema (inválido vale zero). Depois, métricas estruturais. Por fim, um juiz multimodal que olha screenshot, DOM e rastros de interação, com **86,7% de concordância com humanos** ([EvoGenUI-Bench](https://arxiv.org/pdf/2608.29387)) e τ de Kendall de 0,80 contra avaliação humana cega ([SchemaGUI](https://arxiv.org/pdf/2608.22390)). O dado mais relevante para um assistente conversacional vem do EvoGenUI. A taxa de sucesso por turno superestima a confiabilidade: um modelo de ponta passou em **74,9% dos turnos, mas só em 37,3% dos episódios de cinco turnos**, e 52,7% das falhas auditadas foram regressões de algo que já funcionava ([EvoGenUI-Bench](https://arxiv.org/pdf/2608.29387)). Os dois artigos são preprints, mas apontam na mesma direção. Por isso o `npm run eval:roles` (`scripts/eval-roles.ts`) ganha um harness de renderização. Cada caso é compilado, aberto no preview real via Playwright e fotografado. Em seguida passa por axe-core, por uma auditoria de estilos computados (toda cor visível precisa pertencer à paleta) e por um juiz multimodal com rubrica HUD. Entram também episódios multi-turno de "revise este painel". As métricas acompanhadas são taxa de schema válido, conformidade de tokens, violações de acessibilidade, fidelidade de dados (sem números inventados) e nota do juiz.

## 60 fps, WCAG 2.2 e testes que enxergam o núcleo

O orçamento de frame é o limite físico de tudo isso. A 60 fps sobram ~16,7 ms por frame, divididos entre o loop do canvas (1.600 partículas por padrão, DPR limitado a 1,5 em tela cheia, em `particle-core.ts:118, 178`) e a UI. As regras de performance saem daí. Só se anima `transform` e `opacity`. Blur e sombra nunca são animados. O brilho é estático e fica num único elemento por região. Não há `backdrop-filter` sobre o canvas vivo, e isso inclui revisar o `.focus-bar` atual, que usa `backdrop-filter: blur(8px)` em cima das partículas (`styles.css:339`). Cascatas param em 8 itens. `will-change` só durante o arrasto. Three.js fica fora dos painéis. Duas otimizações aproveitam o que já existe. O núcleo já publica `data-fps` a cada 500 ms (`void-core.tsx:57-63`), então dá para reduzir a contagem de partículas quando o fps medido fica abaixo de ~45 por alguns segundos. E dá para pausar o loop quando uma folha opaca cobre a tela inteira no Android, como já acontece com a aba oculta. Teste em desktop engana: o próprio Chrome lembra que GPUs de desktop são "enganosamente poderosas" ([Chrome Developers](https://developer.chrome.com/blog/animated-blur.md.txt)). A validação final é no celular real, via `chrome://inspect`.

Na acessibilidade, o alvo é WCAG 2.2 AA com folga. Alvos de pelo menos 24×24 px (critério 2.5.8), mas 44 px na prática, como o VOID já faz no Foco. Foco nunca encoberto (2.4.11). Indicador de foco com área de perímetro de 2 px e 3:1 (2.4.13, AAA, adotado como meta). Alternativa ao arrasto (2.5.7) ([W3C, WCAG 2.2](https://w3.org/WAI/standards-guidelines/wcag/new-in-22/)). O movimento precisa de mais cuidado do que hoje. Com `prefers-reduced-motion`, o canvas não para: só desacelera para 0,35× (`void-core.tsx:39`). O web.dev lembra que ninguém consegue prever qual nível de movimento dispara vertigem e recomenda um controle de movimento no próprio site. Conteúdo que se move sozinho por mais de 5 s ao lado de outro conteúdo precisa de pausa (critério 2.2.2) ([web.dev](https://web.dev/learn/accessibility/motion.md.txt)). O orbe no workspace se encaixa exatamente nesse caso. Daí a opção **Efeitos: Completo / Reduzido / Parado**. Reduzido vira o padrão quando o sistema pede menos movimento. Parado congela o núcleo num quadro por estado e mantém a forma como sinal. Ela grava `data-effects` no `<html>`, e o CSS derruba brilho, cascata e decodificação num lugar só.

A estratégia de testes estende o que existe sem trocar de ferramenta. O VOID usa `playwright-core` com `node:test`, contextos já abertos com `reducedMotion: "reduce"` e falha em qualquer erro de console (`web/browser/singularity.test.mjs:55-84`). Hoje o único teste "visual" conta pixels acesos ao redor do núcleo (>300 com canal acima de 60) e verifica que eles se mexem (`web/browser/particle-scenarios.mjs:8-20, 216-228`). Esse teste vira cláusula pétrea, e ganha uma variante: com cada painel aberto sobre a tela limpa, o núcleo continua aceso fora da área do painel. Para fotografar sem flakiness, o núcleo precisa de um gancho de teste com PRNG semeado e relógio congelado. Com isso, baselines por tela (cada estado do Foco, tela limpa, workspace, cada aba do painel, janela gerada) ficam comparáveis via `sharp`, que já está no projeto. O axe-core entra por `addScriptTag` e reprova violações sérias ou críticas. Três testes unitários baratos fecham o cerco. O primeiro calcula o contraste de cada par de tokens. O segundo é um "ratchet" de literais: conta hex e `rgb()` fora de `tokens.css` e só deixa o número cair, partindo dos 89 atuais. O terceiro procura `VOID_` e nomes de variáveis de ambiente no texto de qualquer aba que não seja Avançado. No teclado, os testes cobrem Tab preso na janela, Esc devolvendo o foco e setas nas abas. Um cenário de performance com `Emulation.setCPUThrottlingRate` em 4× mede o `data-fps` e complementa o piso atual de ≥20 fps headless.

## Seis fases, cada uma com critério de saída mensurável

O plano foi desenhado para um agente de código executar em PRs independentes, cada um entregável e reversível. Valem algumas regras para todas as fases. Nenhuma dependência nova além dos arquivos de fonte e do axe-core (dev). Nada de Arwes, augmented-ui ou framework CSS. O `particle-core.ts` só é tocado nos pontos listados (tint de erro, semente de teste, estado combinado, contagem adaptativa). Cada PR roda `npm test`, `test:web:browser` e, a partir da fase 4, `eval:roles`, anexa as screenshots e registra a mudança no CHANGELOG. A especificação escrita é o primeiro entregável, porque a auditoria constatou que o repositório não tem guia de estilo, documento de tokens nem design system documentado.

| Fase | Escopo | Arquivos principais | Critério de saída |
|---|---|---|---|
| 0 · Fundação | `tokens.css` + `design-tokens.ts`; fontes auto-hospedadas via `next/font/local`; `docs/design/linguagem-visual.md`; testes de contraste, ratchet de literais e gancho de núcleo determinístico | `web/app/layout.tsx`, `web/app/styles.css`, `web/app/fonts/`, `docs/design/` | Fontes carregam em produção sob `font-src 'self'`; teste de pixels acesos verde; contraste de todos os pares ≥ meta |
| 1 · Kit HUD | As 20 primitivas + galeria só em dev; foco em wrapper sem recorte | `web/app/hud/*` | axe sem violações sérias na galeria; baselines da galeria aprovadas; navegação 100% por teclado |
| 2 · Painel de controle | `HudWindow` substitui `FloatingWindow`; sete abas; linguagem simples; Avançado recolhido; correções de diálogo, seletor de vista e volume | `console.tsx`, `window-manager.tsx`, `provider-panel.tsx`, `memory-panel.tsx`, `research-panel.tsx` | Nenhuma env var fora de Avançado; focus trap e Esc testados; painel sobre a tela limpa mantém o núcleo aceso; mover janela sem arrastar |
| 3 · Workspace | Campo preto; fim do `SingularityRing` e do `brand-mark`; núcleo com estado combinado; nova escada de z-index; mobile em folhas | `console.tsx`, `workspace.tsx`, `singularity.tsx` (removido), `styles.css` | Ratchet de hex ≤ 10 fora dos tokens; orbe nunca cobre foco; baselines desktop e 390 px aprovadas |
| 4 · Renderer v2 | `DisplaySchema` v2 em catálogo; prompt gerado; validação e reparo; tokens e primitivas no iframe; filtro de estilo; fim do reload por ativação; harness de eval com screenshots | `AgentRenderer.ts`, `DevAgent.ts`, `runtime-panels.tsx`, `component-preview.ts`, `component-compiler.ts`, `preview-worker.mjs`, `preview-frame.mjs`, `scripts/eval-roles*.ts` | Schema válido ≥95% após reparo; 100% das cores renderizadas na paleta; testes de CSP, origem nula e zero requisições continuam verdes; episódios multi-turno medidos |
| 5 · Acabamento | Boot, `DecipherText`, sons de interface, `HudAlert`/tint de erro no núcleo, opção Efeitos, contagem adaptativa de partículas; revisão do blur da barra; enxugar a área sob o compositor do Workspace (Permitir microfone, Detalhes de áudio, "Chat em simulação local", "Enter para enviar"), pedido na aprovação da fase 3 | `particle-core.ts`, `void-core.tsx`, `styles.css` | ≥55 fps no notebook e ≥45 fps no Android real com painel aberto; modo Parado sem movimento; nenhum som em hover |

Os riscos são concretos. O maior é estético: escorregar para o "círculos e texto aleatório" que Hansen descreve. A defesa é a regra de densidade e o ratchet de literais, que tornam decoração cara de adicionar. O segundo é repetir a regressão da 0.3.3, quando um fundo opaco apagou o núcleo. O teste de pixels acesos, agora também com painéis abertos, existe para isso. O terceiro é performance no Android. Não há números recentes de custo de `clip-path`, sombra ou `backdrop-filter` em aparelhos baratos, então a fase 5 mede no aparelho em vez de presumir. O quarto é perder expressividade no renderer: componentes que hoje o autor livre consegue fazer (pomodoro, todo) precisam continuar possíveis pelo nível aberto, agora tokenizado. O quinto são as incertezas assumidas: o comportamento de fontes no iframe opaco ainda é desconhecido, os números de SchemaGUI e EvoGenUI vêm de preprints e nada do que se publicou sobre os filmes fixa cor, fonte ou som. Portanto, qualquer "fidelidade ao MCU" além dos princípios é gosto, não fato.

## Conclusão

A descoberta mais útil da pesquisa é que o VOID já resolveu o problema difícil e só não percebeu. O núcleo de partículas faz o que a Animal Logic fez com o JARVIS: uma entidade cujo movimento é dirigido pela voz. A tela limpa aplica o princípio que Rauch aplicou em 2008: cortar tudo que não tem função. A palavra "Stark" já está no `docs/clean-screen.md`. O que falta é coragem para tratar o workspace navy, o anel SVG e a paleta do iframe como dívida e não como identidade. A outra metade do trabalho é transformar a estética em **restrição executável**: tokens únicos, primitivas compartilhadas, catálogo para o agente e testes que reprovam cor fora da paleta. Para um assistente que gera a própria interface, um design system que vive só em documento não segura nada. Ele precisa estar no código, no prompt e no CI.

Há também uma inversão de prioridade que vale guardar. O "momento Ultron" é a única hora em que o VOID deve parecer outro. Erro com vermelho, estilhaço e degrau só funciona porque o resto é branco, contínuo e calmo. Cada pixel de cor gasto fora de uma falha enfraquece o alerta que um dia vai importar. A disciplina monocromática, então, é o que mantém o alerta funcionando.

---

## Adendo (15/12/2026): decisões do Joelson que substituem partes acima

Este adendo vale **acima** de qualquer trecho anterior do relatório que o contradiga.

### A. Paleta 100% monocromática

Preto e branco, sem cor nenhuma. Saem o acento gelo (`#78CDFF`) e o vermelho Ultron (`#FF4D4D`, `#FF7373`). Estado passa a ser comunicado por **luminância, forma, linha e movimento**, nunca por matiz:

| Significado | Antes | Agora (monocromo) |
|---|---|---|
| Ativo / ao vivo / selecionado | acento gelo | branco 100% + colchetes de canto; aba ativa sublinhada 2 px; toggle ligado preenchido em branco |
| Em andamento / streaming | linha gelo | linha branca com pulso de opacidade (0,5 → 1) ou tracejado que "corre" (`stroke-dashoffset`) |
| Aguardando decisão | gelo com colchetes | colchetes + rótulo mono "DECISÃO" + linha tracejada |
| Concluído | verde → branco | branco + ícone de check |
| Erro / alerta (momento Ultron) | vermelho | **bloco invertido** (fundo branco, texto preto), rótulo "FALHA", entrada em degraus (`steps(4)`), deslocamento curto de 2–3 px; no núcleo, a forma fraturada do estado `error` sem tint |
| Destrutivo | botão vermelho | botão invertido + confirmação com texto explícito |

Tokens: remover `--v-accent*`, `--v-alert*` e `--v-alert-core`; adicionar `--v-invert-bg: #fff`, `--v-invert-fg: #000`, `--v-dash: 4px 4px`. A auditoria de cores dos evals e o "ratchet" passam a aceitar **somente cinzas** (R = G = B) e transparências de branco/preto. Imagens mostradas pelo VOID são exibidas em escala de cinza (pré-processadas ou com `filter: grayscale(1)` estático, nunca animado). O núcleo continua branco em todos os estados.

### B. Materialização por partículas

Tudo que o renderer mostrar **surge das partículas**: partículas saem do núcleo, voam até a área do elemento e se juntam no desenho dele; quando a forma fecha, o elemento real (DOM) aparece por baixo com fade de opacidade e as partículas se dissolvem de volta ao núcleo. Ao fechar, o caminho inverso (o elemento se desfaz em partículas que voltam ao núcleo).

Desenho técnico recomendado:
- **Um só sistema de partículas**, o do núcleo (`particle-core.ts`), com uma API nova do tipo `materialize(alvo)` / `dematerialize(alvo)`. As partículas são **emprestadas** do núcleo (ex.: até ~40% delas), não criadas a mais, para o custo por frame não crescer.
- **Silhueta sem rasterizar o DOM**: cada primitiva HUD expõe sua silhueta como pontos/segmentos calculados do próprio layout (contorno da moldura, linhas de texto como traços horizontais, barras do gráfico, anel do medidor). Nada de html2canvas ou captura de tela da página.
- **Imagens**: desenhar a imagem num canvas fora da tela, converter para cinza e amostrar pontos por luminância com pontilhado (dithering); as partículas formam a imagem, depois a imagem real em cinza aparece por fade.
- **Coreografia**: voo com a curva da casa (`cubic-bezier(.2,.8,.2,1)`), 400–700 ms, cascata por elemento (≤8), a forma "assenta" antes do conteúdo aparecer. Texto real só aparece quando a silhueta fecha.
- **Acessibilidade e desempenho**: o conteúdo real está no DOM desde o início (com `aria-busy` durante a animação); as partículas são decorativas. Com Efeitos "Reduzido", só um fade curto; com "Parado" ou `prefers-reduced-motion`, aparece direto. Contagem de partículas da animação cai junto com a contagem adaptativa do núcleo. No Android, medir no aparelho.
- **Testes**: semente fixa e relógio congelado para fotografar o meio da materialização; teste de que o DOM final fica visível e legível; teste de que o núcleo continua aceso; medição de fps durante a animação.
- **Iframe do nível aberto**: a materialização acontece no canvas do host, sobre a área do iframe; o iframe só fica visível (opacidade) quando a silhueta (o retângulo da janela) fecha. Nada atravessa o sandbox.

### C. Renderer fase 2 (futuro, NÃO implementar agora): modo apresentação

Visão: o VOID responde falando e, **sincronizado com a fala**, a tela vai mostrando cenas: imagens do que ele está explicando, diagramas, números, legendas. Cada trecho da fala tem a sua cena, que se materializa em partículas e se desfaz quando a próxima entra.

Esboço de arquitetura para quando chegar a hora:
- **Roteiro em batidas**: um agente "apresentador" transforma a resposta em uma sequência de batidas `{ fala, cena, legenda, duração }`, em streaming, onde `cena` é um `DisplaySchema` v2 (diagrama, stat, gráfico, lista) ou uma imagem.
- **Sincronia com a voz**: usar o alinhamento por caractere/palavra que o TTS devolve (a ElevenLabs tem endpoints com timestamps; confirmar na documentação atual) para disparar cada cena na palavra certa e gerar a legenda palavra a palavra. Sem alinhamento, estimar pelo tempo de fala.
- **Imagens**: preferir cenas montadas com as primitivas (diagramas, esquemas, números), que são grátis, instantâneas e sempre na estética. Imagens externas só de fontes com licença clara e nunca fotos de pessoas reais/figuras públicas; imagem gerada por modelo só como opção paga e com cota. Tudo em cinza, materializado por partículas.
- **Latência**: a primeira cena precisa aparecer junto com o primeiro som (meta ~1,5 s); o apresentador planeja em paralelo ao TTS e pré-carrega a próxima cena.
- **Interrupção**: barge-in pausa a linha do tempo; "volta", "repete" e "pula" viram comandos de voz.
- **Pré-requisitos**: renderer v2 (catálogo), materialização (B), estado combinado do núcleo e alinhamento do TTS. Por isso fica depois das seis fases.

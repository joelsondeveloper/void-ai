# App de PC do VOID (Tauri, Windows): especificação

Pedido e **aprovado em 24/12/2026**. Só soluções grátis.

**Ajustes do Joelson na aprovação (valem acima do resto):**

1. A reserva no Edge entra já na fase 1 e é **automática**: o app detecta a falha do reconhecimento, abre o VOID numa janela do Edge e avisa na bandeja.
2. "Void" transcrito como "Voz" **não** vira wake word por texto, porque daria falso disparo. Quem resolve é a wake word acústica (Fase 5 da missão de voz). Registro em [voice.md](../voice.md).
3. Modelos de voz só carregam com a escuta ligada. Com a janela fechada, o padrão é o **modo bandeja**: `IsVisible=false` e sem partículas. Memória e CPU em repouso são medidas no fim de cada fase.
4. PRs só de documentação podem seguir sem o preview da Vercel.

Objetivo: instalar uma vez e nunca mais abrir o terminal. O app inicia com o Windows, fica na bandeja, roda o Void Link escondido, abre a interface de produção numa janela e se atualiza sozinho.

## 1. Respostas curtas

| Pergunta | Resposta |
|---|---|
| A voz funciona na WebView2? | **Sim, com três argumentos de inicialização** (seção 2). A Web Speech transcreveu pt-BR, e AudioWorklet, onnxruntime-web, Silero, Smart Turn e CAM++ rodaram. Falta o teste com microfone real. |
| Funciona com a janela fechada na bandeja? | **Sim**, em modo bandeja: página oculta, sem animação e com os timers mantidos por três flags. A página precisa parar de desligar o microfone quando fica oculta dentro do app. |
| E se o reconhecimento quebrar? | O app percebe sozinho, abre o VOID numa janela do Edge e avisa. Whisper local fica para depois: pesa demais num PC de 8 GB. |
| Como embutir o Link? | **O mesmo código TypeScript, num `node.exe` oficial como sidecar.** Sem reescrever em Rust. |
| Tamanho do instalador | Cerca de **25 a 30 MB** (estimativa; 22,6 MB são o Node, medidos) |
| Memória em repouso | Link: **~23 MB**. A janela do VOID é o que pesa: ~240 MB, ou ~410 MB com os três modelos de voz. |
| Assinatura | **Sem certificado.** O SmartScreen avisa na primeira instalação. As atualizações são verificadas com a chave própria do Tauri. |

## 2. Voz na WebView2

### O que foi testado

Sonda descartável em 24/12/2026: um programa mínimo com a WebView2 Runtime 159.0.4402.78 (a deste PC, i5-1235U, 8 GB), carregando o código de voz real do repositório com a mesma CSP. A fala era sintética (voz Maria do Windows). **O microfone real não foi aberto.** A sonda não usou o Tauri, só a mesma WebView2 com os argumentos que ele passa.

| Peça | Resultado |
|---|---|
| Web Speech na nuvem, pt-BR | Funciona: "Voz, que horas são agora em São Paulo?" para "Void, que horas são agora em São Paulo?" |
| Web Speech local (`processLocally`) | **Não existe na WebView2** (`unavailable`). No Edge do mesmo PC: `downloadable` |
| AudioWorklet (`pcm-tap.js`) | Funciona, 48 kHz para 16 kHz |
| onnxruntime-web + Silero | Funciona: 6,8 ms por quadro de 32 ms, nenhum descartado |
| Smart Turn (worker) | Funciona: 1,8 s por julgamento |
| CAM++ (worker) | Funciona: 2,1 s por impressão, 192 dimensões |
| `getUserMedia` | Funciona com dispositivo falso; o pedido de permissão chega ao programa |

O PC estava com cerca de 565 MB livres. Os tempos dos modelos servem como pior caso: os documentados no código são ~0,3 s (Smart Turn) e ~0,5 s (CAM++).

### Os três argumentos obrigatórios

1. **`--disable-features=…,msSpeechRecognitionServiceUseCetoService`.** A partir do Runtime 153 a Microsoft está trocando o serviço de fala por outro ("Ceto"), que recusa programas com WebView2: [WebView2Feedback#5724](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5724), aberta. Neste PC a troca ainda não chegou por padrão; ao forçá-la, a falha se repetiu: HTTP 403 e erro `network`. Sem o argumento, a voz pode parar a qualquer momento, sem mudança nossa.
2. **`--autoplay-policy=no-user-gesture-required`.** Sem ele, a sonda parou no `AudioContext.resume()`, que espera um clique. Um app que inicia com o Windows não tem clique.
3. **Os padrões do wry** (`msWebOOUI,msPdfOOUI,msSmartScreenProtection`). Definir `additionalBrowserArgs` substitui a lista inteira, inclusive o item 2, então tudo precisa ser repetido.

### Janela escondida

| Estado | `document.hidden` | Reconhecimento | CPU da tela de login (% de 1 núcleo) |
|---|---|---|---|
| Visível | não | funciona | ~165 |
| Janela escondida (`Hide`) | **não** | **funciona** | **~150** |
| `IsVisible=false` | sim | a API funciona, mas o VOID para de ouvir quando a página fica oculta | ~24, caindo |

A CPU da tela visível varia com a carga do PC: outra rodada mediu ~52%.

**Modo bandeja.** Com `IsVisible=false`, o Chromium reduz os timers a um por segundo, e a escuta depende deles. Três argumentos resolvem: `--disable-background-timer-throttling`, `--disable-renderer-backgrounding` e `--disable-backgrounding-occluded-windows`. Medido com eles, página oculta: timers em ritmo normal (48 de 60), animação parada, reconhecimento funcionando e ~2% de um núcleo entre GPU e página (mais ~15% do processo principal logo após esconder).

- **Janela fechada, escuta ligada:** modo bandeja; a página continua ouvindo.
- **Janela fechada, escuta desligada:** a janela é destruída para devolver a memória. O Link não depende dela.

### Riscos que continuam

- **Não testado:** microfone real, cancelamento de eco com a fala do VOID, uso por horas, suspender e voltar.
- **Trilha própria (`trilhaUnica`):** passar ao reconhecedor uma trilha de 48 kHz devolveu texto vazio ou corrompido; em 16 kHz funcionou. O Edge também devolveu vazio com a trilha de 48 kHz. **Resolvido:** o VOID entrega a trilha em 16 kHz, e volta ao `start()` antigo se nada for reconhecido nela; a flag vem ligada também no app ([voice.md](../voice.md#calibração-passiva-e-padrões-ligados)). Falta o teste com microfone real no app.
- **Erro `network` depois do resultado:** apareceu após o texto final em várias rodadas. É preciso confirmar que o `VoiceInput` não o trata como falha.
- **O serviço antigo pode ser desligado** pela Microsoft. Por isso existe a reserva abaixo.

### Se o reconhecimento parar

| Alternativa | A favor | Contra | Decisão |
|---|---|---|---|
| **Janela do Edge** (`msedge --app=…`) | Zero download; voz de hoje; aceita o pacote de fala local | Outro login; a bandeja não controla a escuta; minimizar ou fechar a janela encerra a escuta | **Reserva automática, na fase 1** |
| **Whisper local** ([whisper.cpp](https://github.com/ggml-org/whisper.cpp), MIT) | Privado, sem depender da Microsoft; serviria ao modo privado do reator | Sem texto parcial nativo. Memória oficial: `base` ~388 MB, `small` ~852 MB. Download: 60 MB (`base-q5_1`), 190 MB (`small-q5_1`). Acerto em pt-BR e latência neste PC não medidos | Fase opcional, com medição antes |
| **Fala do Windows** (`Windows.Media.SpeechRecognition`) | Já vem no sistema | O ditado também usa serviço remoto e [exige ligar o reconhecimento online](https://learn.microsoft.com/en-us/windows/apps/design/input/speech-recognition); exige código nativo novo | Não |
| **Runtime fixo antigo** | Contorna a troca de serviço | ~180 MB a mais e sem correções de segurança | Não |
| **Groq/Cloudflare** (como no reator) | Leve | A regra de áudio só abriu exceção para o reator | Não, sem decisão sua |

**Quando o app troca para o Edge.** Só por falha do reconhecimento, nunca por falha de internet ou de permissão do microfone:

- o serviço recusa ou cai (`network`, que é como o 403 aparece, ou serviço bloqueado) e as três novas tentativas também falham, com o PC conectado;
- ou várias falas seguidas têm som e nenhum texto: 3 com o VOID acordado, 20 dormindo. Dormindo o limite é maior porque barulho e TV também contam como som.

O app desliga a própria escuta, abre o Edge uma vez e avisa. O menu ganha **Tentar a voz no app de novo**, e o app também tenta sozinho na próxima vez que abrir.

## 3. O Link embutido

### Sidecar Node ou reescrita em Rust

| | Node como sidecar | Reescrita em Rust |
|---|---|---|
| Código | O mesmo de hoje, com os testes de hoje | ~1.400 linhas de executor, cliente e catálogo a portar |
| Segurança | Um só `catalog.ts` valida no servidor e no PC | Duas validações para manter iguais, com risco de divergirem |
| Instalador | +22,6 MB (87 MB em disco) | quase nada |
| Memória | ~23 MB | menor (não medido) |

**Escolha: sidecar.** A economia de ~20 MB não paga duplicar a parte que garante a segurança.

Medido: o Link inteiro vira um arquivo de **53 KB** com o esbuild. Em repouso, no modo push, usa **23 MB** de memória privada e cerca de 1% de um núcleo ou menos. O `npm run link` de hoje usa **166 MB** em três processos (npm, tsx e o Link).

O pacote leva o **`node.exe` oficial sem modificação**, que mantém a assinatura da OpenJS Foundation (conferida). Gerar um executável único alteraria o arquivo e invalidaria essa assinatura.

### Como funciona

- O app inicia `link\node.exe link\link.mjs`, ao lado do `VOID.exe`, sem janela. Os dois conversam por stdin/stdout, uma linha JSON por mensagem: estado, modo (push ou consulta), pausar, retomar e sair. Nenhuma porta é aberta.
- **Reinício:** se cair, volta em 1, 2, 5, 15 e depois 60 s. Token recusado (401) não reinicia: o ícone fica vermelho e **Ver status** pede o código.
- **Sem processo órfão:** o Link fica num Job Object do Windows e morre com o app. Os programas que ele abriu para você ficam fora do Job e continuam abertos.
- **Um Link só:** o app e o `npm run link` usam a mesma trava, para não disputarem as ações. A trava existe desde a 0.4.36: um terminal com versão anterior não a conhece e precisa ser fechado à mão.
- **PC que dormiu:** um salto no relógio refaz a conexão, porque a antiga pode parecer aberta e estar morta.

### Ícone e menu

| Ícone | Significado |
|---|---|
| Normal | Conectado |
| Ponto amarelo | Pausado, em modo consulta ou com o Link aberto no terminal |
| Ponto vermelho | Sem conexão, reiniciando ou precisando parear |

Menu: **Abrir VOID** · **Escuta** (liga/desliga) · **Pausar/Retomar Link** · **Ver status** · **Sair**. Fechar a janela só esconde; "Sair" encerra tudo.

"Ver status" mostra a conexão, o modo, as versões, as últimas ações sem conteúdo privado e o botão de parear, que substitui o `pair` do terminal.

## 4. Segurança

As regras da [seção 5 do DesktopAgent](desktop-agent.md#5-segurança-obrigatório-desde-a-v1) não mudam, porque o servidor e o código do Link são os mesmos.

- **Origem e confirmação** continuam no servidor. O app não tem botão nem atalho que confirme uma ação: só o seu "sim".
- **Token** no Gerenciador de Credenciais do Windows, cifrado para o seu usuário. Vai ao Link por stdin, nunca por argumento, variável de ambiente ou log. Hoje fica em texto puro em `device.json`; o app importa, testa a conexão e só então apaga o arquivo. Limite honesto: um programa malicioso rodando com o seu usuário ainda conseguiria lê-lo.
- **A página não ganha poder sobre o PC.** O site remoto não recebe a API do Tauri, exceto um comando que só informa o estado da escuta. Ele não alcança o Link, o token nem os arquivos.
- **A janela só navega no VOID.** Outros endereços abrem no navegador padrão.
- **Permissões:** só microfone, e só para a origem do VOID. O resto é negado. O gancho existe desde o [Tauri 2.12](https://github.com/tauri-apps/tauri/pull/14865).
- **Sem administrador:** instalação só para o seu usuário, e o app se recusa a rodar elevado.

## 5. Instalador, SmartScreen e atualização

### Assinatura sem custo

| Opção | Serve? |
|---|---|
| **Sem assinatura** | **Sim.** Mostra "O Windows protegeu o computador"; é preciso clicar em *Mais informações → Executar assim mesmo* |
| Certificado próprio | Não: o SmartScreen trata [como sem assinatura](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) |
| Azure Artifact Signing | Não: ~US$ 9,99/mês, e [pessoa física só nos EUA e Canadá](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) |
| [SignPath Foundation](https://signpath.org/terms.html) | Grátis para código aberto, e a licença MIT atende. Mas exige reputação do projeto e aprovação manual a cada versão, e a aceitação não é garantida. Mesmo assinado, o aviso pode aparecer até acumular reputação. Fica para depois |
| Microsoft Store (MSIX) | Assina de graça, mas pede empacotamento e revisão próprios, fora das Releases do GitHub |

O aviso deve aparecer **só na primeira instalação**, porque o arquivo vem do navegador. As atualizações são baixadas pelo próprio app, sem a marca de origem da internet; isso será confirmado na fase 4. O Controle Inteligente de Aplicativos bloquearia um app sem assinatura, mas está **desligado** neste PC. Se for ligado um dia, o app para de abrir.

### Atualização

- O [atualizador do Tauri](https://v2.tauri.app/plugin/updater/) verifica ao iniciar e a cada 6 horas. Só instala um pacote assinado com a **chave do projeto**, que é grátis e independente do Windows.
- A instalação espera 30 segundos de silêncio: janelas fechadas, escuta dormindo e o Link sem ação no meio. **Atualizar agora**, na bandeja, não espera. O app encerra o Link antes, porque o Windows não substitui um `node.exe` em uso, e reabre na bandeja.
- **Endereço próprio, não o "latest".** Este repositório publica uma Release a cada versão do site, e o `releases/latest` apontaria para uma sem o app. O manifesto fica numa Release fixa, `desktop-latest`; os instaladores ficam na Release da versão.
- O instalador é gerado no GitHub Actions quando a Release é criada, só se o app mudou, grátis para repositório público. Seu PC não precisa compilar Rust.
- **Perder a chave** impede atualizar os apps já instalados: seria preciso reinstalar à mão. Ela fica nos Secrets do GitHub, com uma cópia sua fora do repositório.

## 6. Memória esperada

| Situação | Memória privada |
|---|---|
| Só bandeja e Link | ~23 MB do Link + 10 a 20 MB do app (estimativa) |
| Janela do VOID, tela de login | + ~240 MB |
| Página com os três modelos de voz (sonda) | ~410 MB no lugar dos ~240 |

A interface depois do login não foi medida. Para comparar, a sonda sem modelos usou ~130 MB.

### Fase 1: medido no app (24/12/2026)

App real (`void-desktop.exe`, 4,7 MB), interface completa num servidor local em modo MOCK, sem os modelos de voz (flags desligadas), 10 s por medição. O PC tem 12 núcleos lógicos, então 13% de um núcleo é cerca de 1% do total.

| Estado | Memória privada | CPU (% de 1 núcleo) |
|---|---|---|
| Janela aberta, escuta ligada | 264 MB | 81 a 123 |
| **Bandeja, escuta ligada** (22 s depois de fechar) | **255 MB** | **13** |
| Bandeja, escuta ligada (logo depois de fechar) | 228 MB | 30 |
| **Bandeja, escuta desligada** | **4 MB** | **0** |

A memória com a escuta ligada quase não cai na bandeja: a página continua viva, só para de desenhar. Os modelos de voz só são carregados quando o microfone abre, com as flags ligadas.

Também conferido no app real: microfone permitido, câmera e leitura da área de transferência recusadas; outro comando do Tauri recusado; segunda abertura só mostra a janela; todos os itens do menu; timers a 59 de 60 com a página oculta; frase sintética transcrita com a página oculta; reconhecimento recusado leva ao Edge em 3,6 s.

**Testado pelo Joelson com microfone real (24/12/2026):** a voz funciona na WebView2, e a escuta continua na bandeja depois de fechar no X. **A WebView2 fica.** O teste achou o app preso em "microfone desligado" e o "dorme" indo para o modelo; corrigidos na 0.4.35.

**Não testado:** a interface em produção depois do login (memória e CPU), uso por horas.

**Cuidado ao testar:** `--use-fake-device-for-media-stream` simula o microfone da página, mas não o do reconhecedor de nuvem, que abre o dispositivo padrão. Para não abrir o microfone de verdade, o teste precisa passar uma trilha ao `start()`.

### Fase 2: medido em partes (24/12/2026)

| Parte, em repouso | Memória privada | CPU (% de 1 núcleo) |
|---|---|---|
| Link embutido, sozinho, no modo push | 23,9 MB | 0,07 |
| App na bandeja, escuta desligada (fase 1) | 4 MB | 0 |
| **Soma esperada** | **~28 MB** | **~0,1** |

O conjunto ainda não foi medido neste PC: só cabe um VOID aberto por vez, e o do Joelson estava em uso. Entra no teste da fase 2.

No CI, com o app real e o executor simulado: conexão, ação, token no cofre, pausa, reinício, revogação, pareamento e fim junto com o app.

### Som na bandeja (medido em 24/12/2026, WebView2 no Windows do CI)

Com `IsVisible=false`: o `AudioContext` continua rodando; `requestAnimationFrame` para (0 quadros); um `<audio>` novo toca se a página já tocou algo antes de ser escondida, e fica pendente, sem carregar, se nunca tocou. O pendente só anda quando a página volta a ser visível. Por isso `bridge.js` toca um instante de silêncio em cada carregamento e, se a página já estiver escondida, pede ao app para deixá-la visível por esse instante, sem mostrar a janela.

## 7. Plano em fases

Uma branch e um PR por fase, com merge commit, CI e preview verdes, e a próxima versão livre na hora do merge. Trabalho no worktree `void-pc`. **Paro no fim de cada fase para o seu teste.**

| Fase | Entrega | Você testa |
|---|---|---|
| **1 · Janela, voz e bandeja** | Projeto Tauri em `desktop-app/`, janela do VOID, argumentos da seção 2, permissão do microfone, instância única, bandeja com **Escuta** liga/desliga, modo bandeja, **reserva automática no Edge** e build no Actions. Muda `web/app` o mínimo | Login e conversa com **microfone real**, com a janela aberta e fechada; simular a falha e ver o Edge abrir. **Decide se a WebView2 fica** |
| **2 · Link embutido** | Sidecar, reinício, trava, token no cofre com importação, pareamento e status na tela, ícone por estado | Um comando de cada grupo; matar o processo do Link e vê-lo voltar; uma ação que pede "sim" |
| **3 · Mini-VOID** | Janelinha redonda flutuante com o núcleo de partículas (seção 7.1) | Arrastar, clicar, esconder, abrir um vídeo em tela cheia; ver a CPU medida |
| **4 · Instalar uma vez** | Instalador, início com o Windows, atualização automática e Release `desktop-latest` | Instalar, reiniciar o PC e receber uma atualização de teste |
| *Opcional* | Whisper local, só depois de medir acerto e latência neste PC | |

As antigas fases 4 (escuta na bandeja) e 5 (reserva) entraram na 1. Cada fase termina com a memória e a CPU em repouso, medidas neste PC.

O terminal deixa de ser necessário no fim da **fase 4**.

### 7.1 Mini-VOID (fase 3)

Pedido em 24/12/2026. Fica depois do Link embutido porque a antiga fase da escuta na bandeja já entrou na fase 1.

| O que | Como |
|---|---|
| **Abrir** | Clique no ícone da bandeja ou **Mostrar mini-VOID** no menu. **Abrir VOID** continua no menu |
| **Mostrar bolinha flutuante** | Em Configurações → Aparência, ligada por padrão e salva neste PC. Ligada, o mini-VOID aparece ao abrir o app. Desligada, some na hora e nada o traz de volta: o clique na bandeja abre o VOID |
| **Janela** | Redonda, sem borda, transparente, sempre por cima e fora da barra de tarefas. Não rouba o foco do que você está digitando |
| **Clique** | Abre a janela completa |
| **Arrastar** | Muda de lugar e lembra a posição. Se o monitor sumir, volta para um canto visível |
| **Esconder** | Clique direito ou um X pequeno, que só aparece com o mouse em cima. Vale até o app abrir de novo |
| **Alça na borda** (opcional) | Faixa fina na borda da tela que revela o mini-VOID ao passar o mouse. Entra por último, se o resto ficar leve |
| **Tela cheia** | Some com jogo ou vídeo em tela cheia e volta depois |

**Estados do núcleo:** dormindo respira devagar; ouvindo fica agitado; falando pulsa com a voz; desligado fica parado. Usa o mesmo desenho de `particle-core.ts`.

**De onde vem o estado.** A página do VOID já calcula o estado e o volume. Ela passa a avisar o app com mais um tipo de `report`: o estado e um número de volume, no máximo 15 vezes por segundo e só com o mini-VOID visível. Nenhum áudio nem texto passa por aí. O mini-VOID não é uma página: é uma janela desenhada pelo app (`mini.rs`).

**CPU leve:**
- janela pequena (112 px) com menos partículas;
- no máximo 30 quadros por segundo falando ou ouvindo e 10 dormindo;
- desligado: um quadro e nada mais;
- escondido: a janela é destruída, e não só ocultada.

**Medido** no app real, no Windows do CI (24/12/2026, `mini.mjs`). CPU em parte de um núcleo:

| Mini-VOID | `VOID.exe` | App inteiro, com a página avisando |
|---|---|---|
| Escondido, janela na bandeja | 0% · 4,6 MB | 0,97% |
| Desligado | 0% · 5,1 MB | 0% |
| Dormindo | 0,19% · 5 MB | 0,19% |
| Ouvindo | 0,78% · 5 MB | 4,1% |
| Falando | 1,2% · 5 MB | 6,2% |

A página do teste é de mentira: o custo da escuta e da voz não está nesses números. O desenho nativo entrou no lugar da segunda página da WebView2 porque custa 0,5 MB.

**Ficou de fora:** a alça na borda, que era opcional.

**Testes automáticos:** o Link continua com a suíte atual. Entram testes do modo `--embedded`, do reinício, da trava, da importação do token e do bloqueio de navegação. Nada chama modelo pago nem toca o sistema real no CI.

**Fora do escopo:** macOS e Linux, atalho global de teclado, notificações nativas e o Android, que já tem o próprio app.

## 8. O que preciso de você

1. **Aceitar o aviso do SmartScreen** na primeira instalação.
2. **Na fase 4:** guardar a chave de atualização nos Secrets do GitHub. Eu passo o passo a passo; a chave nunca passa pelo chat.

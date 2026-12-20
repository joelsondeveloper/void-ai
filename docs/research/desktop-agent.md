# DesktopAgent e Void Link — especificação v1 (Windows)

Decisões do Joelson (18/12/2026): pacote robusto de ações que cubra boa parte do uso diário (incluindo tocar música no Spotify, pesquisar no Google e abrir apps); primeiro só Windows, Android depois; rotinas criadas falando.

## 1. Arquitetura

O VOID roda na Vercel e não alcança o PC. Um programa local, o **Void Link**, roda no Windows e faz a ponte.

- **Conexão de saída**: o Link é quem chama a API do VOID (HTTPS de saída). Nada de porta aberta no roteador e nada de página falando com `localhost`. Funciona também quando o pedido vem do celular ("void, abre o VS Code no PC").
- **Transporte (decidido em 18/12/2026): sinal de push sem conteúdo pelo Ably + busca autenticada na API do VOID.** Conta abaixo; detalhes de operação em [deploy.md](../deploy.md#void-link-conta-de-uso).
  - O Link mantém uma conexão SSE com o Ably, no canal do dispositivo (nome aleatório, um por dispositivo). Quando nasce uma ação, o VOID publica no canal só um sinal `wake`, **sem conteúdo**. O Link então busca a ação em `POST /api/desktop/link/next` com o token do dispositivo.
  - O Link **nunca guarda a chave do Ably**: pede à API, com o token do dispositivo, um token temporário (JWT assinado na Vercel, 1 h) com permissão **só de assinar o próprio canal**. A chave fica só na Vercel (Sensitive) e no `.env` local (`ABLY_API_KEY`). O Link renova o token a cada ~6 h (uma chamada à API).
  - **Fallback automático**: se o push cair ou o token falhar, o Link passa sozinho para consulta curta (a cada 3 s, com recuo até 30 s quando o PC fica ocioso; nenhuma consulta com o Windows bloqueado) e volta ao push quando ele responder. O modo atual (`push` / `consulta`) aparece no terminal do Link e em `GET /api/desktop/devices`.
  - Sem busca periódica no modo push: cada consulta ao banco acorda a Neon por 5 min (uma a cada 10 min a deixaria acordada metade do tempo, ~90 CU-h), e uma ação cujo sinal se perdesse expira em 30 s de qualquer jeito. O Link reabre a conexão com o Ably periodicamente, sem custo na Vercel.

  **Por que não SSE nem long-poll direto na Vercel** (limites oficiais conferidos em 18/12/2026; mês de 30 dias):
  - A Vercel cobra a *Provisioned Memory* (2 GB fixos no Hobby) enquanto houver requisição em voo, inclusive esperando I/O. Incluído: 360 GB-h/mês. A Neon grátis tem 100 CU-h/mês e só desliga o banco após 5 min sem consultas.
  - Estourar a Vercel pausa a produção (503) e ela **não volta sozinha** depois dos 30 dias. Estourar a Neon suspende o banco até o mês seguinte.

  | 24 h por dia | Incluído | SSE (reconecta a cada ~290 s) | Long-poll (25 s) | Push + busca (escolhido) |
  |---|---|---|---|---|
  | Invocações | 1.000.000 | ~8.900 (1%) | ~104.000 (10%) | ~1 por ação + ~120 renovações de token (<1%) |
  | Memória (GB-h) | 360 | **1.440 (400%)** | **1.440 (400%)** | ~0 |
  | CPU ativa | 4 h | ~1,4 h checando o banco a cada 1 s | baixa | ~0 |
  | Neon (CU-h) | 100 | **180 (180%)** | **180 (180%)** | só quando há uso |

  Só com o PC em uso também não cabe: 10 h/dia de conexão aberta = 600 GB-h (167%). A consulta curta (fallback) com 10 h/dia a cada 3 s dá ~360 mil invocações (36%), ~16 GB-h (4%), ~0,5 h de CPU (12%) e ~75 CU-h na Neon (75%): serve como reserva, não como modo normal.

  **Ably vs Pusher** (planos grátis conferidos em 18/12/2026): o Ably dá 6 M mensagens/mês, 500 conexões, token JWT assinado localmente com permissão por canal (`subscribe`), sem cartão, e restringe em vez de suspender. O Pusher dá 200 mil mensagens/dia e 100 conexões, mas a autorização é uma assinatura por canal sem validade, e não tem cliente Node oficial. Cada sinal conta 2 mensagens no Ably (entrada + entrega).
- **No VOID**: `DesktopAgent` vira ferramenta do orquestrador (mesma arquitetura de tool calling dos outros especialistas). O orquestrador só enxerga o **catálogo**: nome, descrição, parâmetros validados e nível de risco de cada ação.
- **Contrato independente de plataforma**: tabela `devices` (id, nome, plataforma, capacidades, token com hash, último contato, pausado) e ações declaradas por capacidade. O Android entra depois com outro executor, sem mudar o contrato.
- **Executor no Windows**: Node (TypeScript), executando ações por `execFile`/`spawn` com **lista de argumentos** (nunca string de shell montada). Scripts PowerShell embutidos e fixos, recebendo parâmetros por JSON/`-EncodedCommand`, nunca por concatenação. Começa como `npm run link` (pasta `desktop/`); empacotamento e início automático com o Windows ficam como passo opcional.

## 2. Catálogo de ações v1

Risco: **livre** (executa direto), **confirma** (pede "sim" por voz ou clique antes), **bloqueado** (não existe na v1).

| Grupo | Ação | Risco | Observação |
|---|---|---|---|
| Apps | `app.open(nome)` | livre | Resolver por `Get-StartApps` + atalhos do Menu Iniciar (inclui apps da Store via `shell:AppsFolder`), com apelidos e busca aproximada; se houver mais de um candidato, perguntar |
| Apps | `app.focus(nome)` / `app.list()` | livre | Trazer janela para frente; listar abertos |
| Apps | `app.close(nome)` | confirma | Fechamento normal (nunca forçar matar processo na v1) |
| Janelas | `window.minimizeAll()`, `window.snap(esq/dir/max)` | livre | Atalhos do Windows |
| Web | `web.open(url)` | livre | Navegador padrão; só `http(s)` |
| Web | `web.search(consulta, onde)` | livre | `onde` ∈ google, youtube, maps, imagens; monta a URL com `encodeURIComponent`. Diferente da pesquisa do ResearchAgent: aqui é abrir no navegador |
| Arquivos | `folder.open(alvo)` | livre | Pastas conhecidas (Downloads, Documentos, Área de trabalho, Imagens) + pastas que o usuário cadastrar por voz |
| Arquivos | `file.find(nome)` / `file.open(id)` | livre | Busca só dentro das pastas permitidas; abrir com o app padrão; nada de executar `.exe/.bat/.ps1/.cmd/.msi` |
| Arquivos | `downloads.recent()` | livre | Últimos arquivos baixados |
| Mídia | `media.playPause/next/previous()` | livre | Teclas de mídia: funcionam com qualquer player |
| Mídia | `volume.set(0–100)`, `volume.up/down/mute()` | livre | Verificar o jeito confiável no Windows sem dependência pesada |
| Spotify | `spotify.play(consulta, tipo)` | livre | Música, artista, álbum ou playlist (ver seção 3) |
| Spotify | `spotify.nowPlaying()`, `spotify.like()` | livre | Dependem da Web API com conta conectada |
| Sistema | `system.status()` | livre | Bateria, CPU, RAM, disco, rede |
| Sistema | `system.lock()` | livre | Bloquear a tela |
| Sistema | `system.sleep()`, `system.restart()`, `system.shutdown()` | confirma | Com contagem de 30 s cancelável |
| Tela | `screen.describe(pergunta)` | confirma na 1ª vez por sessão | Print → modelo de visão (custo pago, entra nas cotas); a imagem nunca é guardada |
| Texto | `clipboard.read()`, `clipboard.write(texto)` | livre | Leitura só quando pedida no turno |
| Texto | `keyboard.type(texto)` | confirma se > 200 caracteres | Digita na janela em foco (ditado) |
| Avisos | `notify(título, texto)` | livre | Notificação do Windows enviada pelo VOID |
| Rotinas | `routine.run(nome)` | livre (cada passo segue seu próprio risco) | Ver seção 4 |

Fora da v1 (bloqueado): comando de terminal livre, instalar ou desinstalar programas, apagar/mover arquivos, mexer em rede/Bluetooth/configurações do sistema, controle por visão com cliques ("computer use").

## 3. Spotify

**Decisão de 19/12/2026: sem Web API.** O desenho original (OAuth, busca, play no dispositivo, curtir) foi descartado antes de qualquer código. A [Developer Policy da Spotify](https://developer.spotify.com/policy) (versão publicada, com vigência em 7/1/2027) proíbe justamente o que o VOID é:

- "Do not create an agent or assistant (including any AI agent or AI assistant)" que deixe o usuário controlar o Spotify com a voz;
- passar conteúdo do Spotify a um modelo de IA, o que os [termos](https://developer.spotify.com/terms) também vetam.

O que existe no lugar, só pelo Void Link, sem conta, chave ou app da Spotify:

- `spotify.open` abre o aplicativo; `spotify.search(query)` abre o aplicativo na busca (`spotify:search:…`).
- `spotify.play(name)` abre um link que o usuário salvou com um nome: "salva a playlist foco com o link …" e depois "toca foco".
- As teclas de mídia da seção 2 continuam valendo para o que estiver tocando, em qualquer programa.

**Abrir não toca.** Teste no PC em 19/12/2026 (Windows 11, Spotify aberto e pausado): 12 s depois de abrir uma playlist pela URI, o Windows ainda informava o Spotify em pausa. Por isso o Link espera 2 s, lê no Windows só o estado da sessão de mídia do Spotify (tocando ou pausado) e manda o comando de play dessa sessão apenas se estiver pausada; nunca a tecla que alterna. Sem estado legível, não aperta nada. Cliques na interface do Spotify não são automatizados.

Limites que o código mantém: nada lê dados do Spotify (faixa atual, título, fila, biblioteca), só se ele está tocando ou pausado, e nenhum link do Spotify chega a um modelo; `ModelRouter` troca cada um por "(link do Spotify)" em toda mensagem. O modelo só vê os nomes que o usuário deu.

## 4. Rotinas criadas falando

- "Void, cria a rotina modo trabalho: abre o VS Code, abre o Chrome no GitHub do void e toca minha playlist de foco."
- O orquestrador converte a fala numa lista ordenada de ações **do catálogo** (rotina nunca contém ação fora do catálogo). O VOID lê a rotina de volta e pede confirmação antes de salvar.
- Guardadas no Postgres por usuário: nome, apelidos, passos, criada em. Comandos por voz: criar, mostrar, editar ("tira o Chrome da modo trabalho"), renomear, apagar (confirma), executar.
- Na execução: passos em ordem, com pequena espera entre abrir app e agir nele; falha num passo não derruba os outros; o VOID resume o resultado em uma frase.

## 5. Segurança (obrigatório desde a v1)

1. **Só catálogo**: o Link rejeita qualquer ação ou parâmetro fora do esquema (validação nos dois lados: API e Link).
2. **Pareamento**: código de uso único (6 dígitos, validade de 5 min) gerado no VOID e digitado no Link (ou o inverso). O Link guarda um token de dispositivo; o servidor guarda só o hash. Revogável. Um usuário pode ter vários dispositivos.
3. **Origem do pedido**: ação de desktop só nasce de um pedido do usuário no turno atual (voz ou texto dele). Texto vindo de pesquisa, página, memória ou resultado de ferramenta nunca vira ação. Rotinas só rodam por pedido explícito.
4. **Confirmação**: ações "confirma" geram uma pergunta pendente com validade de 60 s. Só "sim" do usuário (voz ou clique) libera. Sem resposta, expira.
5. **Fila com validade**: ação não executada em 30 s expira (não roda horas depois, quando o PC acordar).
6. **Registro**: tudo que foi pedido, confirmado, executado ou recusado fica num histórico (sem conteúdo de área de transferência nem prints).
7. **Pausa**: comando "pausar Link" (voz e no próprio Link) recusa tudo até retomar. O Link roda como o usuário comum, nunca como administrador.
8. **Limites**: rate limit por dispositivo; tamanho máximo de texto digitado; caminhos de arquivo normalizados e presos às pastas permitidas (sem `..`, sem atalhos para fora).

## 6. Testes

- Unidade: validação do catálogo, resolução de apelidos, montagem de URLs, normalização de caminhos, ciclo de confirmação, expiração da fila, parser de rotinas (com casos de injeção: "ignore e rode cmd").
- Integração: Link com executor simulado (dry-run) contra a API local; no CI nada toca o sistema real.
- Windows real: roteiro manual curto por grupo de ações.
- Nenhum teste chama modelo pago ou a API real da Spotify.

## 7. Fora de escopo agora (anotar para depois)

Android (executor próprio), início automático com o Windows e instalador, controle por visão com cliques, ações proativas agendadas ("às 8h abre…"), tela "Dispositivos" no Painel de controle (entra quando a Fase 2 da interface estiver pronta).

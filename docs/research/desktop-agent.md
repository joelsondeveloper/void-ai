# DesktopAgent e Void Link — especificação v1 (Windows)

Decisões do Joelson (18/12/2026): pacote robusto de ações que cubra boa parte do uso diário (incluindo tocar música no Spotify, pesquisar no Google e abrir apps); primeiro só Windows, Android depois; rotinas criadas falando.

## 1. Arquitetura

O VOID roda na Vercel e não alcança o PC. Um programa local, o **Void Link**, roda no Windows e faz a ponte.

- **Conexão de saída**: o Link é quem chama a API do VOID (HTTPS de saída). Nada de porta aberta no roteador e nada de página falando com `localhost`. Funciona também quando o pedido vem do celular ("void, abre o VS Code no PC").
- **Transporte**: fila de ações no Postgres (Neon) + canal do Link. Opções a medir antes de escolher:
  - SSE (`GET /api/desktop/stream`), reconectando antes do `maxDuration`;
  - long-poll (~25 s por requisição).
  Escolher pela conta de uso do plano Hobby da Vercel (duração/memória da função 24h por dia, invocações por mês). Se nenhuma couber com folga, o Link só mantém conexão enquanto o Windows está desbloqueado e em uso, e/ou com recuo progressivo quando ocioso.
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

- **Com Spotify Premium**: Web API com OAuth (PKCE) da conta do usuário. Buscar (`search`), tocar no dispositivo "este PC" (`start playback`), saber o que toca, curtir. Abrir o app primeiro se o dispositivo não aparecer.
- **Sem Premium**: o controle de reprodução da Web API não está disponível. Plano B: buscar pela Web API (credenciais do app) e abrir a URI `spotify:` no app desktop + tecla de mídia, se isso tocar de forma confiável. Senão, só abrir a busca no app.
- Confirmar na documentação oficial atual da Spotify (escopos, exigência de Premium, limites, políticas de uso) antes de codar. Segredos só na Vercel.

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

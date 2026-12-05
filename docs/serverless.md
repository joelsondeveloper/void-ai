# A API no serverless

A mesma API atende o computador local e a Vercel. As rotas ficam em `src/web/api.ts`, escritas sobre `Request` e `Response`. O Next as serve por um único Route Handler (`web/app/api/[...path]/route.ts`, runtime Node, `maxDuration` 300), e `web/server.mjs` é só o Next preso ao endereço local. `src/web/app.ts` monta o processo a partir do ambiente.

Uma função só: o turno, o canal de eventos e o botão de parar costumam cair na mesma instância. Quando não caem, o banco resolve.

## Local e hospedado

| | Local | Hospedado (`VERCEL` ou `VOID_HOSTED=1`) |
| --- | --- | --- |
| Modo | MOCK; `--live` (`VOID_LIVE=1`) para LIVE | LIVE; `VOID_LIVE=0` para MOCK |
| Banco | SQLite em `.data/` (ou `DATABASE_URL`) | `DATABASE_URL` obrigatória |
| Host aceito | `127.0.0.1` e `localhost` na porta configurada | o do próprio site |
| `Origin` nas escritas | `http://<host>` | `https://<host>` |
| Limite por turno | nenhum | 240 s (`VOID_TURN_LIMIT_SECONDS`, até 280) |
| Canal de eventos | fica aberto | fecha ocioso (30 s) ou aos 280 s; o navegador reabre |
| Login | desligado (`VOID_AUTH=on` liga) | obrigatório ([auth.md](auth.md)) |
| Limpeza do cofre | ao iniciar, a cada 6 h e ao listar | a cada partida fria, ao listar e pelo cron |

## Canal de eventos

Cada evento é o snapshot inteiro da sessão, e o `id` identifica o conteúdo. Uma reconexão, com ou sem `Last-Event-ID`, recebe o estado atual, então nada se perde. O navegador ignora o que já tem.

No hospedado, a instância do canal pode não ser a do turno. Ela consulta a revisão da sessão no banco a cada segundo e relê o snapshot quando muda. Sem turno rodando por 30 s, envia `idle` e fecha: um canal aberto o tempo todo manteria a função e o banco acordados. A página reabre o canal ao enviar algo, ao ganhar foco ou ao voltar a ficar visível. Antes do limite da função, envia `bye` e a página reconecta na hora.

Consequência: uma segunda aba ou o celular, parados, só veem o que foi feito no outro aparelho quando voltam ao foco.

## Limite de tempo

- Um plano delegado é **pausado** com folga (aos 195 s), e pode ser retomado.
- A pesquisa lê o tempo restante: guarda 45 s para a resposta, deixa de abrir novas rodadas quando o tempo aperta e, se o seu orçamento acabar, responde com as fontes consultadas.
- No limite, o que ainda roda é interrompido e o turno termina com o texto já escrito e a nota "Resposta parcial: o limite de … por turno neste servidor acabou antes de eu terminar."

O turno roda depois do `202` da mensagem, mantido vivo por `after()`. A captura de memória, o resumo e os registros de uso também.

## Estado que estava em memória

| Estado | Onde estava | Destino |
| --- | --- | --- |
| Turno em andamento (trava da sessão, execução, rascunho, frase para falar) | `api.ts`, `jobs` | tabela `web_turns`, com lease de 15 s renovado a cada segundo; o `AbortController` continua na instância dona |
| Parar, pausar e cancelar um turno de outra instância | não existia | `web_turns.control`, lido pela dona a cada segundo |
| Avisos da sessão (até 80) | `api.ts`, `notices` | tabela `web_notices`; os avisos de memória são apagados quando a memória é apagada pela API |
| Última ação de interface | `ui-runtime.ts` | tabela `web_ui` |
| Sequência e época dos eventos | `api.ts` | substituídas pelo hash do snapshot; mudanças entre instâncias, `web_revisions` |
| Assinantes do canal de eventos e fila de envio | `api.ts` | continuam em memória: são conexões abertas daquela instância |
| Ids da ElevenLabs para emendar as partes da fala | `api.ts`, `stitches` | tabela `web_stitches` (24 h) |
| Voz tocando (a nova supera a anterior) | `api.ts`, `speaking` | em memória na instância; entre instâncias, tabela `web_voice` |
| Execuções pausadas e aprovações | banco desde a etapa 2 | `executions` |
| Cotas de uso, orçamento pago, reservas de voz, cofre, memória, conversas, componentes | banco desde a etapa 2 | sem mudança |
| Limpeza do cofre a cada 6 h | `setInterval` em `runtime.ts` | cron diário em `/api/cron/purge`, mais limpeza ao listar; o `setInterval` fica só no modo local |
| Trava de sessão do `MainAgent` | `activeSessions` | em memória; entre instâncias vale `web_turns` |
| Captura de memória pendente | `MainAgent.pendingMemory` | em memória, aguardada por `after()`. Outra instância não espera por ela: uma mensagem enviada nos segundos seguintes pode ainda não ver o que acabou de ser dito |
| Resumo em andamento, falhas de resumo, desvio de estilo, avisos de modelo | `MainAgent` | em memória: cada instância recomeça; o pior caso é repetir uma tentativa |
| Aviso de cota esgotada | `runtime.ts` | em memória: nasce e é lido no mesmo turno |
| Cache de áudio | `voice.ts` | em memória: uma instância nova pode sintetizar de novo a mesma frase |
| Concorrência de passos e chamadas, execuções ativas | `ExecutionGovernance` | em memória: valem para o turno da instância |
| Caches (saldo da chave, contas dos provedores, catálogo gratuito, pausas por limite, pesquisa, prévias, persona) | vários | em memória: reconstruídos quando preciso |

## Arquivos lidos em tempo de execução

`outputFileTracingIncludes` em `web/next.config.mjs` leva para a função a persona (`personality.md`), os dois programas da prévia de componentes, as migrações, o `esbuild` e o React que a prévia empacota. `src/projectFiles.ts` os encontra tanto no repositório quanto na função.

## Voz

A síntese da ElevenLabs continua sendo um stream pela API. A voz do sistema (`speechSynthesis`) e o reconhecimento de fala continuam no navegador (`web/app/voice-controller.ts` e `voice-input.ts`): nada deles passa pelo servidor.

## Cron

`GET /api/cron/purge` com `Authorization: Bearer $CRON_SECRET`. Apaga pesquisas vencidas e sobras de instâncias que morreram. Sem `CRON_SECRET`, a rota recusa tudo.

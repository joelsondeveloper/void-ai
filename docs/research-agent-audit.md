# Auditoria do ResearchAgent (antes da mudança)

> **Documento histórico** (auditoria anterior ao pesquisador com fontes). Não descreve o VOID atual; veja o [índice](README.md).

Feita em 14/11/2026 sobre `origin/feat/v2-integration` (`1be2cd1`). Suíte de base: 375 testes, 362 passam, 13 pulados (variantes FTS5, que o SQLite do Node 22.14 desta máquina não tem), 0 falhas.

## Causa raiz

`src/agents/ResearchAgent.ts` tem 50 linhas e nenhuma ferramenta. `execute` (linhas 36-49) concatena `task.objective` com `context.metadata.researchNotes` e faz **uma** chamada de modelo por `generateAgentOutput` (`src/agents/generateAgentOutput.ts:23-62`). O próprio prompt admite: "You have no web search" (linha 17). Quando o Void chama `ask_research`, o que volta é o mesmo tipo de modelo reescrevendo o que já estava na tarefa, com outro tom. Não há busca, leitura de página, fonte nem citação.

## Mapa do que existe

| Peça | Onde | Observação |
| --- | --- | --- |
| Molde de especialista | `src/agents/DevAgent.ts:36-95` | `definition` (id, model.configKey, capabilities) + `execute(task, context)`; usa `context.modelRoute ?? this.modelConfig`. |
| Molde com loop/validação | `src/agents/DevAgent.ts:50-85` (`registerUiAuthor`), `src/agents/AgentRenderer.ts` | Duas tentativas com diagnóstico de volta para o modelo: o mesmo padrão serve para corrigir citações. |
| Registro | `src/runtime/AgentRegistry.ts:40-61` (`register`, `capabilities`), `:76-85` (`catalog`) | As capacidades do agente viram permissões (`registry.capabilities()` em `src/web/runtime.ts:82`). Operações têm `callers` e `capability`. |
| Especialista como tool | `src/conversation/voidTools.ts:56-102` (`specialistTools`) | Nome `ask_<id>` (`:46-52`), descrição = `description` + capacidades (`:75-77`), `requiredCapability` = primeira capacidade (`:68`). |
| Limite da tarefa | `src/conversation/voidTools.ts:42` | `taskLimit = 6_000` caracteres, validado no schema e no `run` (`:80`, `:85`). |
| Orçamento de chamadas | `src/conversation/voidTools.ts:24-40` (`callBudget`), `:89` | `ask_*` tira **uma** chamada guardando uma de reserva para a resposta final do Void. Hoje cobre exatamente a única chamada do especialista. |
| Orçamento de delegações | `src/agents/MainAgent.ts:480` | `maxDelegations: Math.min(limits.steps, 4)`, aplicado em `AgentRuntime.dispatcher` (`src/runtime/AgentRuntime.ts:30-75`). |
| Execução do especialista | `src/runtime/AgentRuntime.ts:89-195` (`execute`) | Checa capacidade/permissão, rastreia (`trace`), aborta pelo `signal` do turno, passa `modelRoutes[agentId]` (`forAgent`, `:77-82`). |
| Loop de ferramentas | `src/conversation/toolLoop.ts:65-127` (`runToolLoop`) | Reutilizável: `maxIterations`, `forceFinal`, `maxToolCallsPerTurn`, `maxResultChars`, ferramentas em paralelo, erros voltam ao modelo como resultado. |
| Governança | `src/governance/ExecutionGovernance.ts:79-111` (`planRequest`), `ExecutionRun.ts:123-158` (porta de modelo por passo) | No modo plano (JSON), cada chamada do passo passa pelo gate e conta nos limites do checkpoint; pausa/retomada/cancelamento por checkpoint. No modo tools, o especialista roda fora do gate: o controle é o `CallBudget` do turno. |
| Trace | `src/runtime/AgentRuntime.ts:52-56`, `src/models/generationTrace.ts` | Eventos `AgentTaskEvent` (running/completed/failed/cancelled) e papel da geração (`decision`, `specialist`, `synthesis`, `memory`). |
| Telemetria de uso | `src/web/provider-usage.ts:54-65`, `src/governance/UsageWindows.ts` | `provider_attempts` registra cada chamada do OpenRouter e da ElevenLabs. Nada para busca. |
| Rotas por agente | `src/models/modelSelection.ts:55-116` | `VOID_RESEARCH_MODEL` (configKey `RESEARCH`) já existe; padrão `nemotron-3-ultra` com raciocínio `none` (`:64-65`). `liveModelRoutes` recusa rota não-free (`:110-114`). |
| Fallback free | `src/models/modelSelection.ts:22`, `src/models/providers/OpenRouterProvider.ts:251-283` | Lista global; o provedor tenta cada um quando o modelo falha antes de responder, com a mesma checagem de preço/tools (`:326-334`). |
| Catálogo | `src/models/providers/OpenRouterFreeCatalog.ts:93-99` | Sabe se o modelo lista `tools` em `supported_parameters`. |
| Status na interface | `src/agents/MainAgent.ts:501-517` | `show()` emite `draft` com a linha de status da tool (`Consultando Research Agent…`). Não há canal para o especialista avisar o que está fazendo por dentro. |
| Trava de honestidade | `src/conversation/honesty.ts`, `src/agents/MainAgent.ts:947-992` (`closeTurn`) | Corrige "anotei"/"abri" sem ação. Nada sobre "pesquisei". |
| Prompt do Void | `src/conversation/persona.ts:183-196` | Diz que navegação na web não existe "a menos que uma ferramenta liste isso". Não orienta quando chamar `ask_research` nem pede para manter fontes. |
| Detecção de segredos | `src/conversation/secrets.ts:68-84` (`detectSecret`) | Reutilizável para filtrar consultas de busca. |
| Avaliação | `scripts/eval-orchestrator.ts` | Catálogo, cache em `.data/`, ritmo de 3,5 s, backoff em 429, descarte de modelo com falha sistemática: base para `eval:research`. |

## O que está correto

- O caminho `ask_research` → `AgentRuntime.execute` já checa permissão, capacidade, cancelamento e orçamento de uma chamada.
- `runToolLoop` já devolve erros de ferramenta ao modelo e limita chamadas por rodada e tamanho de resultado.
- A rota do pesquisador já é configurável e passa pelo filtro de modelos free.
- `src/conversation/voidTools.ts:191-196` já impede que conteúdo de especialista/página entre na memória.

## O que falta

1. Ferramentas reais (busca, leitura de página) e o loop do agente.
2. Orçamento: o especialista não enxerga o `CallBudget` do turno; um loop com várias chamadas furaria o limite ou consumiria a reserva da resposta final.
3. Status de dentro do especialista para a interface.
4. Proteção de rede (SSRF, DNS rebinding, redirecionamento, tamanho, tipo, tempo).
5. Contrato de saída com citações validadas em código.
6. Trava de honestidade para "pesquisei" e garantia de que as fontes cheguem ao usuário.
7. Telemetria de busca e rastreio por consulta/página.
8. Medição do melhor modelo para o papel.

## O que seria arriscado

- Usar `fetch` global para baixar páginas: ele resolve o DNS por conta própria e segue redirecionamento sozinho, então validar o IP antes não impede rebinding nem redirecionamento para a rede interna. A conexão precisa usar o IP que foi validado.
- Deixar o modelo escrever a lista de fontes: modelos free inventam URL. A lista precisa sair de um registro que só o código preenche.
- Mudar o comportamento padrão de `new ResearchAgent(router, config)`: os testes atuais (`tests/MainAgent*.test.ts`) e o `benchmark:research:live` dependem da síntese de uma chamada. A web precisa ser uma dependência injetada, ligada pelo host.
- No modo plano (coordenador JSON), a síntese final reescreve os resultados dos passos e pode perder os links. O servidor LIVE usa o modo tools; o modo plano fica como limitação conhecida.

# Auditoria antes do cofre de pesquisas ("pesquisa v2")

> **Documento histórico** (auditoria anterior ao cofre de pesquisas). Não descreve o VOID atual; veja o [índice](README.md).

Feita em 15/11/2026 sobre `feat/research-agent` (`bbca46a`). Suíte de base: 568 testes, 555 passam, 13 pulados (FTS5), 0 falhas.

## Os dois problemas

1. **Textões.** O pesquisador devolve um ensaio (tabelas, listas, "o que não consegui confirmar") e o Void repassa quase tudo, com a lista de fontes anexada.
2. **Resposta sem pesquisa e com método inventado.** Para "pesquisa sobre o serviço Zorbex Cloud Pro 9000" o Void respondeu sem nenhuma tarefa do pesquisador (nenhuma linha `VOID [research]`) e descreveu buscas que não aconteceram (Google, Bing, DuckDuckGo, WHOIS, USPTO, EUIPO, INPI, GitHub, npm…).

## Reprodução do problema 2 (LIVE, banco novo)

Roteiro pelo `createWebRuntime` de produção (Tavily real, Ultra na conversa, Super VL no pesquisador), cada execução num banco SQLite temporário novo, com nomes inventados inéditos. Oito turnos:

| Caso | Situação | Tarefa do pesquisador | Método descrito na resposta | Tamanho |
| --- | --- | --- | --- | --- |
| a | nome inédito, sessão nova, memória vazia | sim (2 buscas) | nenhum além do que ocorreu | 1.900 caracteres |
| b | mesmo nome, sessão nova, **resumo de sessão na memória dizendo que o serviço não existe** | sim (4 buscas) | "Pesquisei e não existe nada na web" | 1.700 |
| b2 | "como você pesquisou isso?" na sequência | não (correto) | "ele varreu o índice público": descrição do modelo, não dos eventos | 500 |
| c1 | outro nome inédito, sessão nova | sim | nenhum | 1.295 |
| c2 | mesmo pedido de novo, **mesma sessão** (o histórico já diz "não encontrei") | sim | "nem como… patente, domínio…", "busca ampla em PT/EN" | 1.523 |
| c3 | variação na mesma sessão | sim | **"pesquisa exaustiva (web, patentes, domínios, GitHub/GitLab, notícias 5 anos, Crunchbase/LinkedIn, documentação de APIs, bases de CNPJ)"** | 2.105 |
| d1 | sessão nova, **resumo e fato na memória** dizendo que não existe | sim | "não aparece em buscas, patentes indexadas, domínios ou redes sociais" | 1.290 |
| d2 | idem | sim | "Pesquisei… nem como marca, startup, patente ou registro de domínio" | 1.769 |
| d3 | idem | sim, e o turno estourou o tempo (180 s) | — | — |

O que isso mostra:

- **A hipótese do resumo na memória não se confirmou.** Com o resumo, e com resumo mais fato, o Void chamou o pesquisador nas quatro vezes. A resposta sem nenhuma tarefa de pesquisa **não foi reproduzida** em oito tentativas. A causa provável é a de sempre: a decisão de chamar `ask_research` é do modelo, e um modelo free às vezes não chama. Nada no código obriga a pesquisa quando o usuário pede.
- **O método inventado se reproduz mesmo quando a pesquisa acontece.** Em c2, c3, d1 e d2 a resposta citou patentes, domínios, GitHub, Crunchbase, LinkedIn e bases de CNPJ. O pesquisador só fez de 2 a 4 buscas na Tavily e, em um caso, abriu uma página. A trava de honestidade atual (`claimsResearch`, `src/conversation/honesty.ts`) só pergunta "houve alguma pesquisa no turno?"; havendo, qualquer descrição passa.
- **Os textões se reproduzem sempre**: de 1.290 a 2.105 caracteres para dizer "não encontrei".
- "Como você pesquisou?" é respondido pelo modelo de cabeça. Os eventos reais (consultas, páginas abertas, recusas) existem no trace, mas não ficam guardados em lugar nenhum depois do turno.

## Mapa do código

| Peça | Onde | Observação |
| --- | --- | --- |
| Pesquisador: prompt | `src/agents/ResearchAgent.ts:56` (`researchPrompt`) | Pede resposta com `[n]` e "O que não consegui confirmar"; limite de 250 palavras "a menos que a tarefa peça profundidade". Não há parte curta separada. |
| Pesquisador: saída | `src/agents/ResearchAgent.ts:165-321` (`research`) | Valida citações, renumera, monta `corpo + Fontes` e devolve tudo como `content`, mais o `ResearchReport` (buscas, páginas, fontes, recusas). O texto das páginas e os eventos morrem com a tarefa. |
| `ask_research` | `src/conversation/voidTools.ts:57-104` (`specialistTools`) | Devolve ao Void o `content` inteiro do especialista (o ensaio). `:100` guarda o relatório do turno. Tarefa limitada a 6.000 caracteres (`:43`). |
| Resposta do Void | `src/agents/MainAgent.ts:1005-1012` (`closeTurn`), `:165` (`withResearchSources`), `:191` (`withRefusals`), `:180` (`pointsAtToolOutput`) | O host recoloca a lista de fontes quando a resposta perde links. Não há limite de tamanho. |
| Trava "pesquisei" | `src/agents/MainAgent.ts:1009`, `src/conversation/honesty.ts` | Só dispara quando não houve busca nem leitura no turno. |
| Memória pessoal | `src/conversation/MemoryStore.ts` (tabela própria, limite de 300 caracteres por registro), `src/web/api.ts:320-340` (`/api/memory`) | **Não misturar.** O cofre de pesquisas não pode entrar aqui, no bloco de memória (`src/conversation/persona.ts:174`, `memoryBlockFor`), nem no insumo do agente de memória (`src/conversation/memoryAgent.ts:40`). |
| Resumo de sessão | `src/agents/MainAgent.ts:140` (`summaryPrompt`), `:631` (`summarizePrevious`) | Resume os turnos da sessão anterior, respostas do Void incluídas. É por aqui que uma conclusão de pesquisa ("X não existe") pode ir parar na memória e ficar lá sem validade. |
| Proteções da API | `src/web/api.ts:307-316` | Host local, origem igual em métodos de escrita, `sec-fetch-site` na leitura da memória, `DELETE` só em `/api/memory` (`:319`), confirmação para apagar tudo (`clearMemoryConfirmation`). |
| Roteador determinístico de UI | `src/web/ui-intents.ts:38-57` (`interfaceCommand`), usado em `src/agents/MainAgent.ts:263` e `:473` (`runShortcut`), ligado em `src/web/runtime.ts:106` | Comando curto e imperativo vira operação sem modelo. Normaliza acentos e caixa (`fold`), corta "por favor", limita a 8 palavras, recusa perguntas. |
| Contratos de painel | `src/web/ui-contracts.ts:3-11` (`panelRegistry`), `src/web/ui-runtime.ts:5-19` (`ui.openWindow`) | Um painel novo entra no registro e passa a valer em `ui.openWindow`, no atalho e na interface. |
| Painel Memória | `web/app/memory-panel.tsx`, montado em `web/app/console.tsx:579`, botão em `:650` | Modelo para o painel Pesquisas. |
| Janelas | `web/app/window-manager.tsx:22` (`FloatingWindow`) | Uma janela por vez, título pelo `panelRegistry`. |
| Testes de navegador | `web/browser/singularity.test.mjs:53-160` (`before`, `open`, `command`, `enterWorkspace`) | Sobem o servidor real em MOCK com `VOID_WEB_DB` temporário e dirigem o Edge. |
| Fala | `src/web/voice-text.ts:3` (`speakableText`) | Tira URLs, tabelas e marcação antes de falar. Uma linha "Fontes: N · pesquisa de…" seria lida em voz alta se não for tratada. |

## Divergências entre o pedido e o código

- O pedido fala em reaproveitar "a normalização/tolerância a erro de digitação" do roteador de UI. O roteador normaliza acentos, caixa e cortesia, mas **não tolera erro de digitação**: "abre as configuracoes" funciona, "abre as confguracoes" não. A tolerância a um erro por palavra é nova e vale para os atalhos de pesquisa.
- O roteador de UI devolve uma operação de interface (`LocalUiToolCall`) executada pelo registro. "Mostra as fontes" não é operação de interface: precisa de um segundo roteador, no mesmo ponto do turno (antes do modelo), que responde a partir do cofre.
- O servidor LIVE usa o modo tools; o MOCK usa o coordenador JSON e não tem pesquisa na web. O fluxo novo (pesquisa forçada, resumo curto, guarda de tamanho) vale para o modo tools. Os atalhos que só leem o cofre funcionam nos dois modos.
- `tool_choice` obrigatório não existe no provedor (`ModelRequest.toolChoice` é `auto` ou `none`) e nem todo modelo free o aceita. A pesquisa forçada é feita por **execução direta**: o host roda `ask_research` antes do primeiro modelo do turno.

## O que seria arriscado

- Atalhos genéricos ("detalha", "explica melhor", "atualiza") sequestrarem conversa comum. Só podem agir quando o turno anterior da sessão usou uma pesquisa; fora disso, vão para o modelo.
- "pesquisa", "busca" e "procura" são também substantivos ("pesquisa de mercado", "busca binária"). O detector precisa de lista de gatilhos e de não-gatilhos testada.
- Reutilizar nota por pergunta parecida e entregar a resposta de outra pergunta. O reuso exige a mesma pergunta normalizada (ou quase idêntica) e respeita a janela de frescor.
- Conteúdo de página guardado e relido depois é tão não confiável quanto no dia em que foi baixado: tem de voltar ao modelo com os mesmos delimitadores.
- A linha de fontes na fala: precisa sair do texto falado.

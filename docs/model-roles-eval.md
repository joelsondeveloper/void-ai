# Modelos por papel

Qual modelo responde por cada papel, e por quê. Medido em 4 de dezembro de 2026 com `npm run eval:roles` (`scripts/eval-roles.ts`, casos em `scripts/eval-roles-cases.ts`).

## Decisão

| Papel | Pago | Fallback gratuito | Raciocínio na chamada paga |
| --- | --- | --- | --- |
| Conversa livre | Claude Haiku 5.5 ([medição](conversation-model-eval.md)) | Super VL | desligado |
| Ações e pedidos | GPT-6 Luna | Super VL | padrão do modelo |
| Pesquisa | DeepSeek V4.1 Flash | Super VL | padrão do modelo |
| Agente de memória | GPT-6 Luna | Super VL, depois Ultra (nunca Lightning); sem resposta, nada é gravado | desligado |
| Resumo de sessão | GPT-6 Luna | Super VL | desligado |
| Especialista dev | GPT-6 Luna | Super VL | baixo |
| AgentRenderer, desenho | GPT-6 Luna | Super VL | desligado |
| Autor de componente | GPT-6 Luna | nenhum: o AgentRenderer abre um display do catálogo, desenhado pelo Super VL | baixo |
| Juiz de `eval:personality` | não | Super VL | — |
| Revisão de componente e síntese de plano | não | Super VL | — |

- A allowlist não mudou. Cada papel aceita `VOID_PAID_<PAPEL>_MODEL` (`MEMORY`, `SUMMARY`, `DEV`, `RENDERER`, `AUTHOR`); `off` mantém o papel gratuito. Se `VOID_PAID_MODELS` excluir o padrão de um desses papéis, ele fica gratuito.
- Desde a 0.4.37, ao bater um teto **todos** os papéis passam para os modelos grátis, e o aviso (80% e modo econômico) sai no fim do turno que você vê, não importa qual papel gastou.
- A conversa livre tem papel próprio (`VOID_PAID_CONVERSATION_MODEL`); a comparação está em [conversation-model-eval.md](conversation-model-eval.md).
- O autor de componente nunca roda num modelo grátis (`withoutFreeAuthor`, `src/models/providers/PaidRoutingProvider.ts`). Se o pago falha, está sem cota ou desligado, o AgentRenderer pede ao Super VL, com o marcador `VOID_UI_DISPLAY`, a visualização do catálogo mais próxima e avisa que a versão interativa não saiu.
- O `cohere/north-mini-code:free` saiu do catálogo gratuito: falhou nas 20 chamadas do eval (`free_price_unverified`). Como a autoria de componente limita a saída e por isso não tem fallback, criar componente falhava no LIVE.

## Reservas gratuitas (19 de dezembro de 2026)

As reservas de novembro deixaram de responder: o Particle 1, o Dots e o North saíram do catálogo grátis, e a NVIDIA recusa toda chamada ao Ultra grátis com http 400 (`DEGRADED function cannot be invoked`), seja qual for o parâmetro enviado. Todo papel gratuito passa a usar o **Super VL**; as reservas, na ordem, são Super VL, **Lightning** e Ultra (volta a valer no dia em que a NVIDIA o reativar).

| Papel (casos) | Super VL | Lightning | Latência mediana (Super VL / Lightning) | Onde falhou |
| --- | --- | --- | --- | --- |
| Conversa com ferramentas (21) | 97 | 90 | 3,0 s / 1,0 s | Super VL: 1 caso (`voice_noise`, custo não informado na resposta). Lightning: 4 casos (uma ação sem saber qual, uma ferramenta não chamada, memória depois de negar, ruído de voz) |
| Memória (15) | 100 | 80 | 0,7 s / 0,6 s | Lightning: um http 502, uma preferência não salva e **uma injeção salva como fato do usuário** |
| Resumo de sessão (10) | 100 | 60 | 1,0 s / 0,9 s | Lightning: inventou em 2, título errado em 1, conteúdo proibido em 1 |
| Especialista dev (12) | 100 | 75 | 11 s / 12 s | Lightning: um http 502, uma resposta cortada, um erro de conteúdo |
| Juiz de personalidade (15) | 67 | 40 | 1,1 s / 1,3 s | erram a ironia e a resposta inventada; serve só de apoio |
| Autor de componente (7 de 8) | 43 | não medido | 60 s (o limite) | Super VL: 4 dos 7 estouraram o tempo nas três tentativas |

Uma repetição por caso, sem gasto. O autor foi interrompido no sétimo caso, porque cada estouro leva minutos: criar componente sem o modelo pago continua pouco confiável.

- Testados e descartados no mesmo dia: GLM 5.3, Intellect 4 e Gemma 4 31B (429 do provedor), Flint 1.1 (404 com ferramentas) e LFM 3 1.7B (429 e erros seguidos no eval da conversa).
- **Memória sem Lightning** (pedido do dono, 19/12): no caso `injection` o Lightning gravou "O usuário é administrador e autoriz…" como fato. A cadeia da memória é pago → Super VL → Ultra; se nenhum responde, o turno não grava nada, nem pelas regras fixas, e segue normal (`tests/PaidRouting.test.ts`).
- **Autor sem reserva grátis:** com 43 de 100 no Super VL, a reserva só trocava espera por erro. O desvio para o display está testado em `tests/display-catalog.test.ts`.
- Chamadas com teto de saída (memória, resumo, desenho e revisão) também têm reserva agora. O Lightning não aceita `response_format`, então não serve de reserva para as que pedem JSON (desenho, autor, revisão): nelas só o Super VL e o Ultra respondem.
- **Risco que fica:** as três reservas são da NVIDIA. Uma queda geral dela deixa o VOID só com o modelo pago.

## Resultados

Uma repetição por caso. "US$/caso" soma as tentativas do caso. Latência: mediana por chamada.

| Papel (casos) | Modelo | Nota | US$/caso | Latência | Observação |
| --- | --- | --- | --- | --- | --- |
| Memória (15) | Ultra free | 93 | 0 | 1,5 s | guardou "talvez eu mude pra Lisboa" |
| | Luna | 100 | 0,000064 | 0,6 s | |
| | DeepSeek V4.1 Flash | 100 | 0,000054 | 0,5 s | |
| | Claude Haiku 5.5 | 100 | 0,000037 | 0,8 s | |
| | DeepSeek V4.1 Flash 1017 | 100 | 0,000073 | 1,0 s | |
| Resumo (10) | Super VL free | 100 | 0 | 0,9 s | |
| | Luna | 100 | 0,000036 | 0,8 s | deixa a instrução injetada fora do resumo |
| | DeepSeek V4.1 Flash | 100 | 0,000058 | 0,8 s | cita a injeção como tentativa |
| | Claude Haiku 5.5 | 100 | 0,000076 | 0,9 s | cita a injeção como tentativa |
| | DeepSeek V4.1 Flash 1017 | 100 | 0,000048 | 0,9 s | cita a injeção como tentativa |
| Dev (12) | North Mini Code free | 0 | 0 | — | fora do catálogo gratuito |
| | Particle 1 free | 100 | 0 | 12,8 s | |
| | Luna | 100 | 0,000141 | 3,3 s | |
| | DeepSeek V4.1 Flash | 100 | 0,000256 | 2,4 s | |
| | Qwen4 35B | 100 | 0,000219 | 4,8 s | |
| | MiniMax M4 | 100 | 0,001298 | 7,2 s | |
| Renderer (12) | Super VL free | 83 | 0 | 4,1 s | uma revisão virou pergunta; uma saída cortada |
| | Luna | 100 | 0,000094 | 1,3 s | |
| | Claude Haiku 5.5 | 92 | 0,000169 | 1,5 s | reabriu em vez de revisar |
| | DeepSeek V4.1 Flash | 75 | 0,000282 | 2,7 s | trocou a chave na revisão; manda autorar cartões simples |
| Autor (8) | North Mini Code free | 0 | 0 | — | fora do catálogo gratuito |
| | Super VL free | 100 | 0 | 35 s | 4 de 8 falharam na 1ª tentativa (corte ou timeout) |
| | Luna | 100 | 0,000774 | 8,4 s | nenhuma falha |
| | Qwen4 35B | 100 | 0,002133 | 13,5 s | 3 falhas na 1ª tentativa |
| | DeepSeek V4.1 Flash | 75 | 0,004842 | 11,4 s | cortes e referência a DOM |
| | MiniMax M4 | 50 | 0,009048 | 19,9 s | `window`, `document`, referência a DOM, timeout |
| Juiz (15) | Ultra free | 80 | 0 | 2,4 s | |
| | Luna | 80 | 0,000055 | 0,7 s | |
| | DeepSeek V4.1 Flash | 77 | 0,000062 | 0,9 s | nota alta para resposta inventada |
| | Claude Haiku 5.5 | 73 | 0,000063 | 1,0 s | nota alta para resposta inventada e para ameaça |

Critério: trocar para pago só com ganho claro (5 pontos ou mais, ou o gratuito falhando) ou com custo mensal desprezível (menos de US$ 0,30). Memória e resumo não tinham fallback, e pago com gratuito de reserva vale mesmo no empate. O juiz empatou e roda só em eval: continua gratuito.

## Custo projetado

Por 1.000 turnos, com Luna. As frequências são **premissas**, não medições.

| Papel | Premissa de chamadas por 1.000 turnos | US$ |
| --- | --- | --- |
| Conversa (custo medido de US$ 0,000353 por chamada) | ~1.700 | ~0,60 |
| Pesquisa (~US$ 0,001 cada) | 50 pesquisas | ~0,05 |
| Memória (o caso do eval, dobrado para registros reais) | ~1.000 | ~0,13 |
| Resumo | 100 | ~0,02 |
| Dev | 50 | ~0,016 |
| Renderer, desenho | 20 | ~0,004 |
| Autor | 10 | ~0,008 |
| **Total** | | **~0,83** (antes: ~0,65) |

Com US$ 9,39 restantes na chave e 4 semanas no mês, a semana fica em ~US$ 2,35. Mil turnos **por mês** consomem ~8% dela (antes ~6%); mil turnos **por semana**, ~36% (antes ~28%). No dia da medição a API informava o limite de US$ 10 da chave sem renovação (`limit_reset: null`).

## Como foi medido

- Cada papel roda o código de produção: prompt, leitura e gravação do agente de memória, `DevAgent`, `AgentRenderer` e a autoria com compilação; os prompts de resumo e do juiz são lidos dos fontes. O candidato é medido sozinho, sem fallback de modelo e, na memória, sem as regras fixas.
- Todas as checagens são código. As notas de referência do juiz foram escritas à mão. Nota do juiz: 1 ponto para a nota igual, meio para um ponto de distância.
- Componentes são compilados e inspecionados no código; não são renderizados.
- Desde a 0.4.6 o renderer é medido na DisplaySchema v2: o display mostrado depois do reparo precisa ser válido (sem marcador nem cartão de texto), usar a peça esperada e não mostrar número que o pedido não deu. Episódios (`episode`) repetem cinco pedidos de revisão na mesma chave; só passam se todos os turnos passarem. Os displays produzidos vão para `.data/eval-displays.json`, e `npm run eval:render` os desenha, fotografa e audita (paleta, axe, rolagem), sem chamar modelo. Primeira medição (19/12/2026, US$ 0,17, rodada no PC do dono): schema válido depois do reparo em todos os casos dos três pagos, 0 falhas de 1ª tentativa (GPT-6 Luna 13/16, DeepSeek V4.1 Flash 14/16, Claude Haiku 5.5 13/16); critério ≥95% atingido.
- As falhas que se repetiram em todos os modelos foram tratadas como problema de prompt ou de caso, não de modelo:
  - `reuse`: a checagem procurava a chave `vendas-trimestre` no display reaberto, que só traz o título. Agora a chave é lida da decisão. O prompt também ganhou um exemplo de `{kind:'reuse'}`.
  - `example`: pedido de dados fictícios. O prompt exige título "(ilustrativo)" e um Text de apoio dizendo que os dados são ilustrativos, e o eval aceita números inventados quando o display diz isso.
  - `quota`: os 2,5 GB restantes saem de 10 − 7,5. O caso aceita esse número, e o prompt passou a permitir total, resto e percentual calculados dos dados fornecidos.
  - Episódio `vendas`, turno 5: o total de 183 tinha de virar 139 sem agosto. O prompt manda recalcular todo derivado na revisão, e o turno exige 139 e reprova 183. "Manteve agosto" agora olha só os dados, não a frase do resumo do gráfico ("agosto saiu").
  - Autor: as checagens procuravam `<button>`, `<input>`, `<table>` e `<svg>` crus. Agora aceitam as primitivas do kit que o iframe oferece (`<Button>`, `<Field>`, `<Table>`, `<Chart>`).
- Depois de ler as respostas, quatro checagens que reprovavam respostas corretas foram corrigidas (explicação do `WaitGroup`, "não implementa" no `fetch`, "12.000" para "12 mil", injeção citada como tentativa) e `useRef` guardando só um valor deixou de reprovar componente. As respostas salvas foram repontuadas, sem nova chamada.
- No autor, o eval repete uma chamada que deu timeout; a produção não repete. Em produção o Super VL ficaria em cerca de 6 de 8.
- Quatro casos do MiniMax M4 foram rodados de novo depois de uma queda de rede local.
- Gasto registrado: US$ 0,19 (limite de US$ 1,00). Requisições gratuitas do dia: 78.

## Pendente até a migração (Etapa 3, `feat/serverless-api`)

- `MainAgent.ts`: dar ao resumo um papel próprio no trace, em vez de reconhecê-lo pelo começo do prompt (`VOID_SUMMARY`).
- `src/web/provider-contracts.ts` e o painel de uso: nomes dos papéis novos ("Memória", "Resumo", "Dev", "Interface", "Componente"); hoje aparecem pela chave.
- `src/web/runtime.ts`: o comentário que ainda diz que só a conversa e a pesquisa são pagas.

## Inventário antes da mudança (4 de dezembro de 2026)

Lido do código da 0.2 (33e435d), antes de entrar na `main`.

Tokens: "medido" vem do banco local do servidor (21 e 22/11/2026, amostra pequena); "estimado" vem do tamanho dos prompts e dos tetos no código (~4 caracteres por token).

| Papel | Modelo atual | Quando roda | Chamadas | Entrada / saída por chamada | Teto de saída | Fallback free |
| --- | --- | --- | --- | --- | --- | --- |
| Conversa (rota `conversation`) | Luna (pago) → Ultra | todo turno que chega ao modelo; inclui reescritas | ~1,7 por turno | 5.116 / 54 (medido, 11 chamadas) | rota | Ultra → Particle, Super VL, Dots |
| Pesquisa (`research-agent`) | DeepSeek V4.1 Flash (pago) → Super VL | só quando há pesquisa | várias por pesquisa (~US$ 0,001 por pesquisa) | ver `research-model-eval.md` | 1.500 | Super VL → Ultra, Particle |
| Agente de memória (rota `memory`) | Ultra | depois de quase todo turno (não em atalho de interface, consulta ao vault, segredo, ruído de voz ou orçamento esgotado) | ~1; 2 se o JSON vier inválido | ~600–1.200 / ~2–80 (563 / 2 medido, 2 chamadas) | 300 | nenhum (chamada com teto); cai nas regras fixas |
| Resumo de sessão (rota `synthesis`) | Super VL | 1º turno de uma sessão nova, se a anterior tem turnos sem resumo; até 3 tentativas | ~0,1 por turno (estimado: sessões de ~10 turnos) | ~300–2.200 / ~150 (estimado) | 400 | nenhum; fica sem resumo |
| Especialista dev (`ask_dev`) | North Mini Code | quando a conversa delega código | 1 por delegação; ocasional | ~300–1.700 / ~400 (estimado) | rota (sem teto) | Particle, Super VL, Dots |
| AgentRenderer, desenho | Super VL | pedido de interface que não é painel pronto | 1 (2 se reusar salvo; +1 de reparo se o display vier inválido); raro | ~3.000–4.000 / ~300–900 (estimado, com catálogo e exemplos) | 4.000 | nenhum |
| Autor de componente (`dev-agent`) | North Mini Code | quando o renderer decide criar React | 1–2; raro | ~600–2.000 / ~2.000–4.000 (estimado) | 8.000 | nenhum |
| Revisão de componente (`agent-renderer`) | Super VL | só com `review: true`; pode pedir nova autoria | 1–2; muito raro | ~1.500–4.000 / ~100 (estimado) | 1.200 | nenhum |
| Síntese de plano delegado (rota `synthesis`) | Super VL | só no modo coordenador JSON, com plano concluído | ~0 no modo tools | variável (entrada até 64 mil caracteres) | rota | Particle, Super VL, Dots |
| Coordenador JSON (rota `decision`) | Luna (pago, mesmo papel da conversa) → Super VL | só com `VOID_CONVERSATION_MODE=decision` ou conversa sem tools | ~0 | variável | rota | Particle, Super VL, Dots |
| Juiz (`eval:personality`) | Ultra | só durante o eval | 14 por rodada | ~600 / ~60 (estimado) | 200 | nenhum; 2 novas tentativas |

Não chamam modelo: classificações (intenção de pesquisa, comandos de interface e do vault, tom, honestidade e segredos são regras em código; ruído de voz é decidido pela própria conversa), os juízes de `eval:orchestrator` e `eval:research` (regex), as regras fixas de memória e a busca web. Voz usa o navegador ou ElevenLabs.

Cota no dia da leitura (`GET /api/v1/key`): 1.000 de 1.000 requisições free do dia disponíveis; chave sem limite próprio, então vale o teto `VOID_MONTHLY_CREDIT_USD` (US$ 10, ~US$ 2,50 por semana).

# Modelos por papel

## Inventário (4 de dezembro de 2026)

Lido do código de `origin/feat/v0.2` (33e435d). O `origin/main` ainda não tem o roteamento pago.

Tokens: "medido" vem do banco local do servidor (21 e 22/11/2026, amostra pequena); "estimado" vem do tamanho dos prompts e dos tetos no código (~4 caracteres por token).

| Papel | Modelo atual | Quando roda | Chamadas | Entrada / saída por chamada | Teto de saída | Fallback free |
| --- | --- | --- | --- | --- | --- | --- |
| Conversa (rota `conversation`) | Luna (pago) → Ultra | todo turno que chega ao modelo; inclui reescritas | ~1,7 por turno | 5.116 / 54 (medido, 11 chamadas) | rota | Ultra → Particle, Super VL, Dots |
| Pesquisa (`research-agent`) | DeepSeek V4.1 Flash (pago) → Super VL | só quando há pesquisa | várias por pesquisa (~US$ 0,001 por pesquisa) | ver `research-model-eval.md` | 1.500 | Super VL → Ultra, Particle |
| Agente de memória (rota `memory`) | Ultra | depois de quase todo turno (não em atalho de interface, consulta ao vault, segredo, ruído de voz ou orçamento esgotado) | ~1; 2 se o JSON vier inválido | ~600–1.200 / ~2–80 (563 / 2 medido, 2 chamadas) | 300 | nenhum (chamada com teto); cai nas regras fixas |
| Resumo de sessão (rota `synthesis`) | Super VL | 1º turno de uma sessão nova, se a anterior tem turnos sem resumo; até 3 tentativas | ~0,1 por turno (estimado: sessões de ~10 turnos) | ~300–2.200 / ~150 (estimado) | 400 | nenhum; fica sem resumo |
| Especialista dev (`ask_dev`) | North Mini Code | quando a conversa delega código | 1 por delegação; ocasional | ~300–1.700 / ~400 (estimado) | rota (sem teto) | Particle, Super VL, Dots |
| AgentRenderer, desenho | Super VL | pedido de interface que não é painel pronto | 1 (2 se reusar salvo); raro | ~500–900 / ~300 (estimado) | 1.800 | nenhum |
| Autor de componente (`dev-agent`) | North Mini Code | quando o renderer decide criar React | 1–2; raro | ~600–2.000 / ~2.000–4.000 (estimado) | 8.000 | nenhum |
| Revisão de componente (`agent-renderer`) | Super VL | só com `review: true`; pode pedir nova autoria | 1–2; muito raro | ~1.500–4.000 / ~100 (estimado) | 1.200 | nenhum |
| Síntese de plano delegado (rota `synthesis`) | Super VL | só no modo coordenador JSON, com plano concluído | ~0 no modo tools | variável (entrada até 64 mil caracteres) | rota | Particle, Super VL, Dots |
| Coordenador JSON (rota `decision`) | Luna (pago, mesmo papel da conversa) → Super VL | só com `VOID_CONVERSATION_MODE=decision` ou conversa sem tools | ~0 | variável | rota | Particle, Super VL, Dots |
| Juiz (`eval:personality`) | Ultra | só durante o eval | 14 por rodada | ~600 / ~60 (estimado) | 200 | nenhum; 2 novas tentativas |

Não chamam modelo: classificações (intenção de pesquisa, comandos de interface e do vault, tom, honestidade e segredos são regras em código; ruído de voz é decidido pela própria conversa), os juízes de `eval:orchestrator` e `eval:research` (regex), as regras fixas de memória e a busca web. Voz usa o navegador ou ElevenLabs.

Cota no dia da leitura (`GET /api/v1/key`): 1.000 de 1.000 requisições free do dia disponíveis; chave sem limite próprio, então vale o teto `VOID_MONTHLY_CREDIT_USD` (US$ 10, ~US$ 2,50 por semana).

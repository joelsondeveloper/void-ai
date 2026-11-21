# Changelog

## 0.2.0 — em andamento

### Base

- **Banco no lugar certo.** O servidor web grava em `.data/void-live.sqlite` (ou `void-mock.sqlite`) na raiz do projeto, calculado a partir do próprio código, não da pasta de onde foi iniciado. Na 0.1 o padrão era `web/.data`, relativo à pasta atual: copiar só a `.data` da raiz (que guarda os caches dos evals) deixava o banco para trás, e o servidor criava um novo, vazio. Um banco antigo em `web/.data` é avisado no terminal e nunca migrado. `VOID_WEB_DB` relativo é lido a partir da raiz.
- **Turno misto aparece e é falado** (item 10 da 0.1). "abre o workspace e me diz que horas são" abre o workspace e responde a hora. Só fica como turno "de interface" (fora da conversa e da fala) a resposta que apenas confirma a ação.
- O teste de barge-in roda com relógio falso e deixou de ser `todo`.
- CI no GitHub Actions: `npm ci`, testes, typecheck, typecheck:web, lint e build:web em cada PR e push na main, Node 22.

### Modelos pagos, econômicos

- No servidor web LIVE, **GPT-6 Luna** responde a conversa e **DeepSeek V4.1 Flash** faz a pesquisa inteira. Os dois estão na allowlist (`src/models/paidModels.ts`), e nenhum fallback troca para outro modelo pago. O agente de memória, os resumos de sessão e os outros especialistas continuam nos modelos free.
- **Cotas em dólar**, com o custo real de cada chamada gravado no banco:
  - semana móvel de 7 dias, com o saldo da chave dividido pelas semanas até a renovação;
  - sessão de 5 horas, com 1/6 do que resta da semana (`VOID_SESSION_SHARE`).
- Saldo e renovação vêm de `GET /api/v1/key`, consultado no máximo a cada 5 minutos. Sem limite na chave, vale o teto `VOID_MONTHLY_CREDIT_USD` (padrão 10). Uma recarga recalcula as cotas na hora.
- Ao estourar a sessão, a semana ou o crédito, o VOID volta para os modelos free e avisa uma vez, embaixo da resposta. Uma chamada paga que falha é respondida pela rota free.
- O painel **Uso** mostra a sessão (% usada e quando renova), a semana, o saldo do mês, o custo médio por turno e por papel e os tokens de entrada.
- Cache de prompt: o system prompt é o prefixo estável de cada turno. Nos modelos Anthropic, ele recebe um marcador explícito de cache.
- `VOID_PAID=off` desliga tudo. `VOID_PAID_ORCHESTRATOR_MODEL`, `VOID_PAID_RESEARCH_MODEL` e `VOID_PAID_MODELS` escolhem modelos e restringem a allowlist, mas nunca a ampliam.
- `eval:orchestrator` e `eval:research` ganharam o modo `VOID_EVAL_PAID=1`, que mede custo real, latência até a primeira palavra e tokens de entrada, e para em `VOID_EVAL_MAX_USD`. Os números da escolha estão em `docs/orchestrator-model-eval.md` e `docs/research-model-eval.md`; a comparação custou US$ 0,25.

## 0.1.0 — VOID protótipo

Primeira versão fechada do VOID: um assistente pessoal em português, com conversa por texto e por voz, memória e pesquisa na web. Roda só com modelos gratuitos do OpenRouter.

### Memória

- O VOID guarda o que você pede para lembrar ("lembra que meu projeto prioritário é o Meiva"). Também guarda o que é durável, se você concordar.
- Lembra entre sessões e responde sem anunciar que lembrou.
- Recusa senhas, chaves e números de documento, sem repetir o dado.
- "esquece …" apaga o registro. O painel **Memória** mostra o que está guardado.

### Orquestrador com ferramentas

- A conversa usa chamadas de ferramenta, com modelos gratuitos e fallback entre eles: memória, pesquisa, especialistas e interface.
- A trava de honestidade impede que o VOID diga que mexeu na interface sem que a ferramenta tenha funcionado.
- O VOID sabe a data e a hora pelo relógio do computador.

### Pesquisa com cofre e fontes

- Agente de pesquisa com busca real na web, leitura de páginas e citações conferidas contra as fontes.
- Bloqueia endereços privados e resiste a instruções escondidas nas páginas.
- Cada pesquisa vira uma nota no cofre, com resumo, detalhes, fontes e data. "quais as fontes?" responde do cofre, sem pesquisar de novo.
- O painel **Pesquisas** lista as notas guardadas.

### Voz v2

- Wake word "Void" no começo ou no meio da frase (`VOID_WAKE_MODE`), tolerante a erros de reconhecimento.
- Janela acordada: depois de chamado, o VOID ouve sem repetir o nome até 5 minutos sem fala.
- Fim de fala adaptativo. Interrupção por palavras durante a resposta (barge-in); um som sozinho só abaixa a voz.
- Fala em streaming, com a voz da ElevenLabs. Se a ElevenLabs falhar, fica sem cota ou é desligada, a resposta sai na voz do sistema e o motivo aparece na tela.
- "valeu void, pode descansar" desliga a escuta contínua pelo sentido da frase, não por palavras fixas.

### Workspace e painéis

- Modo Focus (o anel) e modo Workspace, com painéis de sessões, configurações, uso e limites, operações, memória e pesquisas.
- Pedidos de interface em linguagem natural, por texto ou por voz: "abre o workspace", "workspace", "muda pro workspace", "abre ai o worksapce pfv", "me mostra as sessões", "fecha isso", "volta pro modo foco".
- Atalho rápido no host para comandos curtos, tolerante a erros de digitação, como "worksapce" ou "work space".
- Rede de segurança: se o modelo responde um pedido claro de interface sem chamar a ferramenta, o host pede uma vez mais, agora exigindo a chamada. Se ainda assim não der, diz que não conseguiu.

### Qualidade

- 712 testes automáticos: 698 passam, 13 são pulados (sem FTS5 no Node 22.14) e 1 está marcado como `todo` (o barge-in, abaixo). Mais 32 cenários de navegador.
- Avaliações com modelos reais, em 20/11/2026: orquestrador (Ultra) com nota 96 e pesquisa (Super VL) com nota 93.
- Roteiro manual com microfone e alto-falante (`docs/manual-test-v0.1.md`): 19 de 20 itens ok.

### Limitações conhecidas

- **Pedido misto (interface + pergunta) às vezes só executa a interface.** Em "abre o workspace e me diz que horas são", o workspace abre, mas a hora não aparece nem é falada. A interface perde a resposta quando o modo muda no meio do turno; o modelo respondeu certo, e a resposta com a hora está gravada no banco. Causa: no modo ferramentas, o turno com uma ação de layout é gravado inteiro como "de interface" (`src/agents/MainAgent.ts:792`), e o cliente esconde esses turnos da conversa (`chatTurns`, em `web/app/console.tsx`) e da fala (`finalReply`, em `src/web/voice-text.ts`). A frase tem 9 palavras, então não passou pelo atalho rápido, que aceita até 8. A correção fica para a 0.2.
- **Teste de barge-in sensível a carga (timers reais); será migrado para relógio falso na 0.2.** Ele passa sozinho e com a suíte inteira num worktree fora do OneDrive. Na pasta de trabalho, com a suíte inteira, estoura o prazo em "second duck", em série ou em paralelo. Até lá, ele está marcado como `todo` em `tests/voice-barge.test.ts`: continua rodando, mas não derruba a suíte.
- **ElevenLabs não verificada com áudio real nesta versão**, por falta de créditos na conta. O fallback para a voz do sistema, com o motivo na tela, foi verificado.
- **Pesquisa quando não precisa** (`no_research`): o pesquisador às vezes busca na web uma pergunta que ele já sabia responder.
- **O orquestrador às vezes responde sem chamar a ferramenta** (`code_review`, `research`, `voice_noise`): responde sozinho onde deveria chamar o especialista ou a pesquisa.
- **Fidelidade de números nas respostas resumidas:** o resumo da pesquisa pode arredondar ou omitir um número que está nos detalhes. Os detalhes e as fontes ficam no cofre.
- **Ruído de fundo na voz:** conversa alta perto do microfone pode atrasar o fim de fala ou gerar uma transcrição errada.
- **Só modelos gratuitos:** sujeito ao limite diário do OpenRouter (1000 pedidos) e à disponibilidade dos modelos free. Com o limite atingido, o VOID avisa e o painel **Uso** mostra até quando.

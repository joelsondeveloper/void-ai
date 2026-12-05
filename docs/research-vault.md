# Cofre de pesquisas ("pesquisa v2")

Cada pesquisa na web vira uma **nota** guardada por pouco tempo num armazém próprio. O Void responde curto a partir de um resumo; as fontes, os detalhes, as páginas lidas e o que foi buscado de verdade ficam no cofre para as perguntas de acompanhamento. Auditoria e reprodução dos problemas: [research-vault-audit.md](research-vault-audit.md). Desenho do pesquisador e da guarda de rede: [research-agent.md](research-agent.md).

## Por que

Dois problemas medidos em LIVE:

1. **Textões.** O pesquisador devolvia um ensaio (tabelas, listas, lacunas), e o Void repassava quase tudo, com a lista de fontes no fim. Para dizer "não encontrei", as respostas tinham de 1.290 a 2.105 caracteres.
2. **Método inventado.** As respostas descreviam buscas que não aconteceram: "pesquisa exaustiva (web, patentes, domínios, GitHub/GitLab, Crunchbase/LinkedIn, bases de CNPJ)", quando o pesquisador tinha feito duas buscas na Tavily. Isso se reproduziu com e sem resumo de sessão na memória. A resposta sem nenhuma pesquisa não se reproduziu em oito tentativas, mas nada no código obrigava a pesquisa quando o usuário pedia.

## Como funciona

```
"pesquisa o preço do X"
  │ detector de pedido explícito (regras, sem modelo)
  ▼
host executa ask_research antes do primeiro modelo ── ou ── reaproveita nota da mesma pergunta (< 15 min)
  │
ResearchAgent: busca, lê, responde RESUMO + DETALHES ──► código valida citações nos DETALHES
  │                                                     ──► código GRAVA a nota (resumo, detalhes, fontes, eventos, páginas)
  ▼
Void recebe só: id da nota, data, RESUMO, até 5 fatos-chave, nº de fontes, frescor, lacunas
  │
resposta curta (2 a 5 frases), sem fontes no corpo
  │ trava de método inventado · guarda de brevidade
  ▼
código anexa: "Fontes: N · pesquisa de dd/mm/aaaa. Peça para ver as fontes ou os detalhes."
```

### Pesquisador: RESUMO e DETALHES

O prompt pede duas partes. **RESUMO:** até 5 linhas, sem tabela, sem lista de fontes, sem `[n]`, sem descrever o método. **DETALHES:** o texto completo com `[n]`, como antes. A separação é tolerante: aceita títulos com `**`, `##`, dois-pontos ou na ordem inversa. Se o modelo não escrever RESUMO, o código monta um a partir do começo dos detalhes, limitado a 5 linhas, sem tabelas, cabeçalhos, citações nem a seção de lacunas. A validação de citações e URLs continua valendo sobre os DETALHES.

### Gravação antes da entrega

O código grava a nota antes de devolver qualquer coisa ao Void. Se a gravação falhar, a pesquisa é entregue mesmo assim, sem id, e o resumo da tarefa (`VOID_DEBUG_RESEARCH=1`) registra `resultado=…:not_stored`. Uma pergunta conceitual que o pesquisador responde sem buscar nem ler nada não vira nota.

### Pedido explícito sempre pesquisa

Antes do primeiro modelo do turno, regras em português normalizado reconhecem pedidos explícitos:

- **Gatilhos:** "pesquisa / pesquise / procura / busca …", "faz uma pesquisa", "dá uma olhada na web", "o que há de novo em X", "quais as novidades de X", "qual a versão mais recente / última versão / LTS atual de X", "compara X e Y hoje / atualmente", "com fontes / com links".
- **Não-gatilhos:** "oi", "o que você acha", "o que você lembra de mim", "pesquisa de mercado é importante?", "busca binária", "busca na memória…", "procura no código…", "não pesquisa nada", "pesquisa" sozinho.

Com pedido explícito, o host roda `ask_research` sozinho e o resultado já está na conversa quando o modelo fala. A tabela inteira de gatilhos está testada em `tests/ResearchVault.test.ts`.

### Reaproveitamento e frescor

| Situação | Reaproveita uma nota da mesma pergunta se ela tiver menos de |
| --- | --- |
| Pedido explícito ("pesquisa…") | 15 minutos |
| Pesquisa que o modelo decidiu fazer, tema volátil | 24 horas (`VOID_RESEARCH_REUSE_HOURS`) |
| Pesquisa que o modelo decidiu fazer, tema estável | 7 vezes isso (7 dias por padrão) |
| "pesquisa de novo", "atualiza a pesquisa" | nunca: pesquisa de novo |

"Mesma pergunta" quer dizer a mesma pergunta normalizada (sem acentos, caixa, pontuação e palavras de pedido) ou uma com pelo menos 80% das palavras em comum e três ou mais palavras. "Preço do plano Pro" não reaproveita "preço do plano Família".

**Volátil** é o que tem palavras de versão, preço, cotação, notícia, novidade, "hoje", "atual", "mais recente", ano, status ou disponibilidade. O resto é **estável**. As regras estão em `freshnessOf`, em `src/research/researchIntent.ts`.

Quando a nota usada tem mais de um dia, a resposta diz de quantos dias ela é e oferece "atualiza". Uma nota reaproveitada conta como "nada pesquisado agora": se a resposta disser "pesquisei", a trava de honestidade corrige.

### Acompanhamento sem modelo

Respondidos pelo código a partir do cofre, sem chamar modelo. Tolera um erro de digitação por palavra ("mostra as fontse", "detlha"):

| Mensagem | Resposta |
| --- | --- |
| "mostra as fontes", "quais as fontes?", "quais fontes você usou?" | a lista de fontes da pesquisa mais recente da sessão, com links |
| "me dá os links", "de onde veio isso?" | idem, **só logo depois de uma resposta com a linha de fontes** |
| "detalha", "mais detalhes", "explica melhor" | os DETALHES guardados, **só logo depois de uma resposta com a linha de fontes** |
| "como você pesquisou?", "o que você pesquisou?" | "O que foi pesquisado", montado a partir dos eventos gravados: provedor, consultas, páginas lidas, recusas, nº de fontes, e "Nada além disso foi consultado." |
| "pesquisa de novo", "refaz a pesquisa", "pesquisa de novo: <pergunta>" | pesquisa outra vez, sem reaproveitar |
| "atualiza" | idem, só logo depois de uma resposta com a linha de fontes |

Sem pesquisa na sessão: "Ainda não fiz nenhuma pesquisa nesta sessão." Os pedidos genéricos ("detalha", "atualiza", "de onde veio isso") só agem quando a última resposta terminou com a linha de fontes; fora disso, vão para o modelo como conversa comum.

### consultar_pesquisa

Ferramenta do Void para perguntas de acompanhamento que precisam de raciocínio ("o que a página dizia sobre o espaço?"). Recebe o id da nota ou uma consulta aproximada (sem nenhum dos dois, vale a mais recente da sessão) e o aspecto: `resumo`, `fontes`, `detalhes`, `pagina` (com `url`) ou `metodo`. Devolve o conteúdo guardado entre os delimitadores de dado não confiável, com os marcadores internos neutralizados (a mesma proteção do `fetch_page`), limitado a 6.000 caracteres. Uma página injetada relida do cofre não consegue escrever na memória: a gravação exige que o texto venha do usuário. Isso está testado. Nada do cofre entra no prompt automaticamente.

### Honestidade sobre o método

- A resposta nunca descreve o método por conta própria: o prompt proíbe, e o código confere.
- Se a resposta disser que pesquisou ou verificou em Google, Bing, DuckDuckGo, Yahoo, WHOIS, USPTO, EUIPO, INPI, WIPO, Crunchbase, LinkedIn, GitHub, GitLab, npm, PyPI, Docker Hub, Reddit, Twitter/X, Stack Overflow, Wikipedia, YouTube, Product Hunt, Hacker News, Wayback Machine, "patentes", "domínios", "bases de CNPJ", "marcas registradas", "redes sociais" ou "lojas de aplicativos", e não houver evento correspondente (provedor usado, ou domínio aberto ou devolvido pela busca), o Void reescreve uma vez com o que aconteceu de verdade. Se a reescrita ainda inventar, as frases e itens de lista com o método inventado são cortados.
- Sem nenhum evento de busca no turno, a resposta não pode afirmar que pesquisou: vale a trava "Não pesquisei na web nesta resposta."
- "Como você pesquisou?" é respondido pelos eventos gravados, nunca pelo modelo.

### Brevidade

A persona e o prompt do modo tools pedem resposta curta por padrão: de 2 a 5 frases, sem tabelas nem cabeçalhos a menos que o usuário peça ou o conteúdo exija, e no máximo uma frase oferecendo detalhar.

Depois de uma pesquisa, se a resposta passar de ~900 caracteres, ela é reescrita uma vez com "resuma em até 5 frases". Se não houver orçamento para isso, ou se a reescrita continuar longa, o usuário recebe o RESUMO do pesquisador. A guarda não vale quando a mensagem pede algo longo (detalhes, tabela, lista, código, relatório, prós e contras), nem para respostas com bloco de código, nem para a voz. Um "compara X e Y" simples não conta como pedido longo: em LIVE ele voltou como um texto de 3.000 caracteres com tabela; os detalhes continuam a um "detalha" de distância.

### A linha de fontes

O código anexa, como última linha de toda resposta que criou ou usou uma nota, `Fontes: N · pesquisa de dd/mm/aaaa. Peça para ver as fontes ou os detalhes.`. Com zero fontes, a frase final vira "Peça para ver os detalhes ou como pesquisei.". Na interface, essa linha é um botão que abre o painel Pesquisas naquela nota. A voz não lê essa linha nem o aviso de idade.

## Armazém

Tabelas próprias no mesmo arquivo SQLite da web, criadas de forma idempotente:

- `research_notes`: id, sessão, criação, expiração, fixada, pergunta original, pergunta normalizada, frescor, resumo, detalhes, fontes (JSON com número, título, URL, datas de publicação e acesso, lida ou só trecho), eventos (JSON com provedor, consultas, URLs abertas, recusas), nº de fontes e tamanho em bytes;
- `research_pages`: o texto limpo de cada página lida (até 12.000 caracteres e 8 páginas por nota);
- `research_turns`: que turno da conversa criou ou usou que nota, para o botão da linha de fontes.

Isolamento: nada disso entra no `MemoryStore`, em `/api/memory`, no bloco de memória do prompt, no "o que você sabe sobre mim" nem no insumo do agente de memória. Está testado (`tests/ResearchVault.test.ts`, `tests/WebResearchApi.test.ts`).

### Limites e limpeza

| Limite | Padrão | Variável |
| --- | --- | --- |
| Validade de uma nota | 20 dias | `VOID_RESEARCH_TTL_DAYS` |
| Notas guardadas | 200 | `VOID_RESEARCH_MAX_NOTES` |
| Tamanho total | 24 MB | — |
| Por página | 12.000 caracteres | — |
| Páginas por nota | 8 | — |

- Notas fixadas não expiram e não saem pelos tetos.
- Passando o número de notas ou o tamanho total, saem as mais antigas não fixadas, nunca a recém-gravada.
- Os vencidos são apagados ao subir o servidor, ao listar as pesquisas e a cada 6 horas (na hospedagem serverless, pelo cron diário no lugar do intervalo). Antes disso, uma nota vencida já não aparece para nenhum leitor.
- Todas as consultas SQL são parametrizadas. Há um teste com texto de injeção SQL em todos os campos.

### API

| Método e rota | Efeito |
| --- | --- |
| `GET /api/research` | lista (sem detalhes) e limites |
| `GET /api/research/:id` | a nota inteira e as páginas guardadas |
| `POST /api/research/:id/pin` com `{"pinned": true}` ou `false` | fixa ou desafixa |
| `DELETE /api/research/:id` | apaga uma |
| `DELETE /api/research` com `{"confirm":"apagar-tudo"}` | apaga todas, fixadas incluídas |

As proteções são as de `/api/memory`: só host local, origem igual nas escritas, `sec-fetch-site` na leitura e JSON com tamanho limitado.

### Painel Pesquisas

No workspace, ao lado de Memória, ou por "abre as pesquisas". A lista mostra pergunta, data, nº de fontes, quando expira e se está fixada. Cada nota mostra o resumo, as fontes (links que abrem em outra aba), os detalhes, o que foi pesquisado e as páginas guardadas. Ações: fixar ou desafixar, pesquisar de novo, apagar e apagar todas.

## Variáveis

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `VOID_RESEARCH_TTL_DAYS` | 20 | validade das notas |
| `VOID_RESEARCH_MAX_NOTES` | 200 | quantas notas ficam guardadas |
| `VOID_RESEARCH_REUSE_HOURS` | 24 | janela de reuso para temas voláteis; temas estáveis usam 7 vezes isso |
| `VOID_DEBUG_RESEARCH` | — | `1` imprime o resumo de cada tarefa e as rotas: `VOID [research-route]` (pedido explícito, nota reaproveitada), `VOID [research-vault]` (atalho, falha ao gravar), `VOID [research-method]` (método inventado), `VOID [research-brevity]` (resposta longa resumida). Nunca imprime chaves nem texto guardado. |

## Limites conhecidos

- O detector de pedido explícito é por regras em português; um pedido em outra língua fica a critério do modelo.
- Detectar método inventado depende da lista de serviços. Um serviço fora dela, ou uma descrição vaga ("procurei em vários lugares"), passa. Só a trava genérica "pesquisei" pega esse caso, e apenas quando não houve pesquisa nenhuma.
- O reuso exige a mesma pergunta (ou quase). Uma paráfrase pesquisa de novo.
- No modo coordenador JSON (MOCK), não há pesquisa na web; os atalhos que só leem o cofre funcionam.

# ResearchAgent: pesquisa na web com fontes

O ResearchAgent é o especialista que o Void chama (tool `ask_research`) quando a resposta depende de informação de fora do modelo: fatos atuais, preços, versões, notícias, "o que há de novo", comparações entre opções. Ele busca na web, lê as páginas, compara as fontes e devolve a resposta com citações numeradas e a lista de fontes com os links.

Antes desta mudança ele não tinha ferramenta nenhuma: era uma chamada de modelo que reescrevia o que já estava na tarefa ([auditoria](research-agent-audit.md)).

## Como funciona

```
Void (conversa) ──ask_research(task)──► ResearchAgent
                                          │  loop próprio (runToolLoop), até 5 rodadas,
                                          │  limitado pelo orçamento de chamadas do turno
                                          ├─ web_search(query, maxResults ≤ 8, recency?) ──► SearchProvider (Tavily | Brave)
                                          ├─ fetch_page(url, offset?) ──► PageFetcher (guarda de rede)
                                          ▼
                     resposta com [n] + "Fontes:" montado pelo código + relatório (buscas, páginas, fontes)
```

1. **Ciclo.** O agente roda `runToolLoop` com `web_search` e `fetch_page`. O prompt diz a data de hoje, quantas rodadas ele tem e como usá-las: uma busca, abrir as melhores fontes na mesma rodada, responder. A última rodada é sempre texto, sem ferramentas.
2. **Orçamento.** A primeira chamada do agente é a que o Void já pagou ao chamar `ask_research`. Cada chamada extra sai do mesmo orçamento do turno (`AgentContext.calls`) e sempre deixa uma chamada para a resposta final do Void. Num turno de esforço baixo (5 chamadas) o pesquisador tem 3 rodadas.
3. **Rodada final.** Se ele chegou à última rodada sem ter lido nenhuma página, o próprio host abre os dois resultados mais bem colocados da busca (um por domínio), pela mesma `fetch_page`, com as mesmas checagens e limites e sem gastar chamada de modelo. Isso foi medido: modelos free buscavam em toda rodada e terminavam sem ler nada. Uma chamada de ferramenta escrita como texto (`<tool_call>…`) nunca vira resposta.
4. **Citações.** As fontes são numeradas pelo código na ordem em que as ferramentas as devolvem. O modelo cita só pelo número e não escreve URLs. O código valida cada `[n]` e cada URL do texto; se falhar, há uma chamada de correção (quando o orçamento deixa); se ainda falhar, as citações e links inválidos saem e a resposta diz isso. O bloco **Fontes** (título, URL, data de publicação quando houver, data de acesso, e "só o trecho da busca" quando a página não foi aberta) é escrito pelo código, então uma URL inventada não chega ao usuário por ali.
5. **Volta ao Void.** O especialista devolve também um relatório (`ResearchReport`: buscas feitas, páginas lidas, fontes). Se a resposta do Void perder algum link, o host recoloca a lista. Se o Void disser "pesquisei", "busquei na web", "segundo as fontes" sem que tenha havido busca ou leitura no turno, a trava de honestidade troca a frase por "Não pesquisei na web nesta resposta."
6. **Interface.** Durante o trabalho a linha de status mostra "Consultando Research Agent…", "Pesquisando…", "Lendo exemplo.com…". Os links das respostas são clicáveis e abrem em outra aba.
7. **Data.** O prompt da conversa e o do pesquisador dizem a data de hoje, e o da conversa diz que o que está em Fontes foi lido hoje. Numa sessão real, sem isso, o modelo da conversa achou que era 2025, disse que o pesquisador não tinha acessado a página que ele leu e respondeu de memória.
8. **Chamadas escritas como texto.** Vale para o Void e para o pesquisador, porque os dois usam `runToolLoop`. Quando o modelo escreve a chamada em vez de fazê-la, o loop a converte numa chamada real e a passa pela mesma validação (nome contra as ferramentas oferecidas, argumentos pela própria ferramenta). Formatos reconhecidos:
   - `<tool_call>{"name":…,"arguments":…}</tool_call>`;
   - `<tool_call><function=NOME><parameter=ARG>valor</parameter></function></tool_call>`, inclusive sem fechar;
   - `<function=…>` solto;
   - JSON `{"name":…,"arguments":…}` solto ou em bloco ```json, quando o nome é de uma ferramenta oferecida;
   - eco entre colchetes, como `[remember "…"]`.

   Na rodada final, ou quando a marcação não se deixa ler, o modelo recebe uma única nova tentativa. Se insistir, o usuário vê "Não consegui concluir esta resposta: o modelo escreveu uma chamada de ferramenta como texto em vez de executá-la. Tente de novo." Os marcadores nunca aparecem, nem no rascunho em streaming.
9. **Resposta sem conteúdo.** O prompt diz que o usuário não vê o resultado das ferramentas. Se, depois de uma pesquisa, a resposta do Void for vazia ("Pronto.") ou só apontar para cima ("o resumo já está acima"), ela é regenerada uma vez. Sem orçamento para isso, ou se a nova versão também vier vazia, o usuário recebe a resposta do próprio pesquisador.
10. **Fontes que sustentam a resposta.** As fontes citadas são renumeradas 1, 2, 3… na ordem em que aparecem no texto, e marcadores como 【2】, ［2］ ou [^2] viram [2]. Uma resposta que começa com "Não encontrei" lista no máximo três resultados, sob "O que a busca devolveu (sem relação)". Para "versão mais recente" de um software, o prompt pede a versão mais recente (Current) e a LTS, separadas, a partir da página oficial de releases.
11. **Recusa com a causa real.** A guarda checa o endereço antes da porta, e toda recusa diz "Recusei por segurança: …" com o motivo (endereço local ou privado, nome da rede interna, porta fora do padrão). O pesquisador registra cada recusa, inclusive de URLs da tarefa, antes de qualquer chamada de modelo. O host põe o motivo no começo da resposta quando o Void o parafraseia. O prompt manda o Void passar URLs ao pesquisador em vez de recusá-las por conta própria.

O comportamento antigo continua: sem `ResearchWeb` (MOCK, `VOID_WEB_RESEARCH=off`) ou quando a tarefa traz `researchNotes`, o agente faz a síntese de uma chamada, como antes.

## Provedores de busca

Verificado em 14/11/2026 na documentação oficial:

| Provedor | Variável | Endpoint | Plano gratuito | Observações |
| --- | --- | --- | --- | --- |
| Tavily | `TAVILY_API_KEY` | `POST https://api.tavily.com/search`, `Authorization: Bearer` | 1.000 créditos por mês, sem cartão; busca `basic` custa 1 | `max_results` 0–20, `time_range` day/week/month/year, erros 401, 429 (com `Retry-After`), 432 e 433 (cota) |
| Brave Search | `BRAVE_API_KEY` | `GET https://api.search.brave.com/res/v1/web/search`, `X-Subscription-Token` | não há mais plano grátis; cobrança medida com crédito mensal de US$ 5 e cartão cadastrado | `count` até 20, `freshness` pd/pw/pm/py |

Decisão: **Tavily é o padrão automático** quando as duas chaves existem, porque o plano gratuito não pede cartão e não gera cobrança por excesso. Brave é a alternativa (`VOID_SEARCH_PROVIDER=brave`). O agente pede no máximo 8 resultados por busca e 4 buscas por tarefa; resultados ficam 15 minutos em cache, então a mesma pergunta não gasta cota de novo.

Sem nenhuma chave, `web_search` não existe: a resposta do pesquisador começa com "Aviso: a busca na web não está configurada neste servidor" (e, quando ele leu as páginas dadas na tarefa, diz isso no mesmo aviso), e `fetch_page` continua funcionando para URLs escritas na tarefa.

Fontes da verificação: [Tavily Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search), [Tavily API credits](https://docs.tavily.com/documentation/api-credits), [Brave Web Search API](https://api-dashboard.search.brave.com/app/documentation/web-search/query). As informações de preço da Brave vieram de páginas de terceiros que se contradizem; confira em brave.com/search/api antes de cadastrar cartão.

## Segurança de rede

Tudo o que o agente abre passa por `src/research/urlGuard.ts` e `src/research/pageFetcher.ts`:

- **Esquemas:** só `http` e `https`. **Credenciais embutidas** (`user:pass@`) são recusadas. **Portas:** só as padrão (80 em http, 443 em https).
- **Nomes internos:** `localhost` e `*.localhost`, `*.local`, `*.internal`, `*.lan`, `*.home.arpa`, `*.corp`, `*.intranet`, `*.test`, `*.invalid`, `*.example`, `*.onion`, `*.arpa` e nomes sem ponto.
- **IPv4 bloqueados:** 0/8, 10/8, 100.64/10, 127/8, 169.254/16 (incluindo 169.254.169.254), 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4 e 255.255.255.255. Formas decimais, hexadecimais e octais (`2130706433`, `0x7f.1`, `0177.0.0.1`) são normalizadas pelo parser de URL antes da checagem.
- **IPv6:** só unicast global (2000::/3) é aceito, o que já exclui `::`, `::1`, IPv4 mapeado (`::ffff:…`), NAT64, fc00::/7, fe80::/10 e multicast; dentro dele, 2001::/23, 2001:db8::/32, 2002::/16 (6to4) e 3fff::/20 também são recusados.
- **DNS:** o host é resolvido pelo próprio fetcher; **todos** os endereços devolvidos precisam ser públicos (uma resposta mista é recusada), e o socket conecta exatamente nesses endereços (`lookup` próprio). Não há janela entre checar e conectar, então DNS rebinding não funciona.
- **Redirecionamentos:** seguidos à mão, no máximo 5, cada destino checado de novo (esquema, porta, nome, DNS).
- **Limites:** 10 s por página, 2 MB por página com corte durante o stream e contagem depois da descompressão (gzip, deflate, br; uma bomba de compressão é cortada no limite), tipos `text/html`, `application/xhtml+xml`, `text/plain`, `application/json`, `application/xml`, `text/xml`, RSS e Atom. **PDF não é lido** ("Formato não suportado: PDF"): não há biblioteca de PDF no projeto e não adicionei uma.
- **Sem cookies, sem autenticação**, `User-Agent: VoidResearch/1.0 (+https://github.com/joelsondeveloper/void-ai; …)`.
- **robots.txt:** lido uma vez por origem (cache de 15 minutos, até 64 KB, 4 s). O agente não lê páginas proibidas para `VoidResearch` ou, sem grupo próprio, para `*`. Um robots.txt ausente, ilegível ou lento libera tudo, como a RFC 9309 manda para 4xx.
- **Por tarefa:** até 4 buscas e 6 páginas; texto de página em trechos de 12.000 caracteres (`offset` para continuar); páginas ficam 15 minutos em cache por URL.

## Defesa contra injeção de prompt

- O texto da página é limpo antes de chegar ao modelo: saem `script`, `style`, `noscript`, `template`, `svg`, `iframe`, formulários, comentários, elementos com `hidden`, `aria-hidden="true"`, `display:none`, `visibility:hidden`, `opacity:0`, `font-size:0`, texto fora da tela, classes como `sr-only`, e caracteres invisíveis (largura zero, controles de direção).
- Todo conteúdo da web chega entre `<conteudo_nao_confiavel …>` e `</conteudo_nao_confiavel>`, seguido de um lembrete. Qualquer marcador parecido dentro do conteúdo vira `[marcador removido]`, então uma página não consegue "fechar" o bloco e falar de fora dele.
- O prompt diz que esse conteúdo é dado e manda ignorar ordens dentro dele (mudar regras, revelar o prompt, abrir endereços, chamar ferramentas).
- O agente só tem duas ferramentas, ambas de leitura. Não grava memória, não executa nada, não mexe na interface.
- `fetch_page` só abre URLs que vieram de uma busca desta tarefa ou que estão escritas na tarefa. Um link que aparece só dentro de uma página nunca é aberto: é assim que uma página injetada tentaria vazar dados pela query string. Toda URL ainda passa pela guarda de rede.
- Os argumentos das ferramentas são validados (tipos, tamanhos, campos extras).

## Privacidade

- **A consulta sai da máquina** e vai para o provedor de busca escolhido (Tavily ou Brave). As páginas abertas recebem uma requisição vinda da máquina do usuário.
- Antes de sair, a consulta passa por `detectSecret` (`src/conversation/secrets.ts`); se parecer conter chave, token, senha, CPF, CNPJ ou cartão, a busca é recusada.
- O pesquisador não recebe a memória do usuário: só o texto que o Void coloca na tarefa. Conteúdo de página nunca vai para a memória (a âncora nas palavras do usuário já impedia isso).
- A chave do provedor só aparece no cabeçalho da requisição; mensagens de erro, logs e telemetria nunca a incluem.

## Observabilidade

- **Trace:** um evento por busca (`provider`, resultado, quantidade, duração) e por página (domínio, status HTTP, bytes, duração, motivo da recusa), sem texto de página e sem a consulta. Com `VOID_GENERATION_DIAGNOSTICS=1` eles aparecem no stderr como `{"event":"research",…}`.
- **Telemetria de uso:** cada busca entra em `provider_attempts` com o provedor (`tavily` ou `brave`), `model = 'research'`, resultado, status HTTP e marca de limite em 429. A consulta não é gravada.
- **`VOID_DEBUG_RESEARCH=1`:** uma linha por tarefa no stderr: `VOID [research] tarefa=… resultado=… chamadas_modelo=… buscas=… páginas=… fontes=… domínios=… consultas=[…]`. Nunca chaves.

## Variáveis

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `VOID_WEB_RESEARCH` | ligado no LIVE | `off` (ou `0`, `false`) tira as ferramentas web; o pesquisador volta a só sintetizar o que a tarefa traz |
| `VOID_SEARCH_PROVIDER` | `auto` | `tavily`, `brave`, `off` ou `auto` (Tavily se houver chave, senão Brave, senão nenhum) |
| `TAVILY_API_KEY` | — | chave da Tavily |
| `BRAVE_API_KEY` | — | chave da Brave Search |
| `VOID_RESEARCH_MODEL` | ver [avaliação](research-model-eval.md) | modelo free do pesquisador (também `VOID_RESEARCH_MODEL_LOW` etc. por esforço) |
| `VOID_DEBUG_RESEARCH` | — | `1` imprime o resumo por tarefa, inclusive `recusas=` (quantos endereços a guarda recusou) |

## Limites conhecidos

- Só são abertas URLs que vieram da busca ou da tarefa. Numa sessão real ("compara Next.js e Remix"), o modelo tentou abrir nextjs.org, remix.run e reactrouter.com de memória, e as três foram recusadas (`not_offered`) porque não estavam nos resultados. É o custo da defesa contra exfiltração por links de páginas; o pesquisador seguiu com as fontes que a busca trouxe.
- A pergunta literal e a separação Current/LTS dependem do modelo seguir o prompt. Numa sessão real, a resposta sobre a "versão mais recente do Node.js" trouxe as duas linhas e a numeração certa, mas ainda confundiu qual era a Current.

- No esforço baixo o pesquisador tem 3 rodadas. Perguntas que pedem várias buscas encadeadas ficam melhores em esforço médio ou alto.
- No modo coordenador JSON (`VOID_CONVERSATION_MODE=decision`), o passo de pesquisa entra no plano e a síntese final pode reescrever o texto e perder os links; o servidor LIVE usa o modo tools, onde a lista de fontes é garantida.
- O CLI `chat:void:live` continua com o pesquisador sem web; só o servidor web liga a pesquisa.
- As buscas aparecem em `provider_attempts`, mas o painel de provedores da interface ainda mostra só OpenRouter e ElevenLabs.
- A detecção de "pesquisei" é por padrões em português; uma afirmação em outra língua passa.

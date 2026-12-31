# Agente secretário do VOID: especificação

Pedido em 26/12/2026 e **aprovado pelo Joelson no mesmo dia, com as seis recomendações da seção 15**. Fases 1A (servidor) e 1B (página) feitas; da 4A, a parte do servidor. As outras, não. Só soluções grátis.

Objetivo: o VOID cuida da agenda, dos lembretes e do dia sem esperar pergunta, em qualquer aparelho, e fala cada coisa **uma vez só**.

## 1. Respostas curtas

| Pergunta | Resposta |
|---|---|
| Como falar uma vez só? | Cada aviso é uma linha no Postgres. O aparelho que quer falar a **reivindica** com um `UPDATE` condicional: um ganha, os outros recebem "já foi" (seção 3). |
| Quem dispara na hora? | O relógio do **aparelho**, que já conhece os próximos avisos. O servidor só decide quem fala. Sem consulta periódica ao banco. |
| Precisa de cron? | Não. As novas Schedules da Vercel aceitam agendamento único no Hobby, mas com atraso de **até 15 min** e ainda em beta: não servem para "às 15h" (seção 2). |
| Google Agenda é grátis e estável? | Sim, com um projeto no **modo pessoal** do Google: só a sua conta entra, sem verificação, sem tela de aviso e sem o token que vence em 7 dias (seção 8). |
| E o modelo pago? | Lembrete não usa modelo. O plano do dia usa uma chamada curta do modelo barato (seção 11). |
| O que não dá de graça? | Rastreio automático de encomendas e trânsito em tempo real. Há alternativas (seções 7 e 9). |
| O que o celular faz antes da parte nativa? | Só avisa com o app aberto. Por isso proponho adiantar o alarme nativo para logo depois da Fase 1 (seção 13). |

## 2. O que já existe e o que muda

| Peça de hoje | Uso no secretário |
|---|---|
| `Database.transaction` e SQL igual em SQLite e Postgres | base do `SecretaryStore`, testado nos dois |
| `DesktopStore`: fila, "sim" com prazo, relógio injetável | mesmo padrão para confirmação e reivindicação |
| Sinal `wake` sem conteúdo (Ably no PC, Firebase no Android) | avisa que a lista mudou; o texto nunca vai no sinal |
| `secretBox` (AES-256-GCM) | cifra o token do Google, com chave própria |
| `alarm.set`, `notify` e rotinas do Link | despertador e rotinas com ação |
| Narração com fato mínimo e frase fixa de reserva | plano do dia e resumos |
| Cotas de 5 h e semanal | valem para tudo daqui |

Três pontos do código atual precisam mudar:

1. **O "sim" exige um aparelho do Link pareado.** `DesktopService.command` devolve antes de olhar a resposta quando não há aparelho. O secretário precisa funcionar sem Link. A pergunta aberta passa a ser uma por sessão, comum ao Link e ao secretário: vale sempre a última feita.
2. **"Lembra" tem dois sentidos.** "Lembra que eu moro em X" é memória; "me lembra de X às 15h" é lembrete. A regra: "de/para" com tempo ou lugar vira lembrete, "que" vira memória. Se faltar o quando, o VOID pergunta.
3. **A voz só lê respostas de um turno.** Um aviso não tem turno. Entra uma rota que fala o aviso pelo id, com o texto do servidor, nunca um texto mandado pela página.

**Por que não as Schedules da Vercel.** No Hobby o atraso é fixo em até 15 min, há limite de 500 agendamentos criados por ciclo, e a própria documentação avisa que a execução pode atrasar ou repetir. Elas ficam como reforço possível no futuro, para acordar o celular *antes* do horário.

## 3. Fala uma vez só

### Estados de um aviso

```
pendente ──reivindica──▶ reivindicado ──"vou falar agora"──▶ falado ──resposta──▶ respondido
   ▲                          │
   └──── prazo de 45 s ───────┘   (o aparelho caiu antes de começar)
```

- **Chave única** por aviso: `lembrete:<id>:<ocorrência>:<tentativa>`, `plano:<dia>`, `noite:<dia>`, `semana:<semana>`, `antes:<evento>:<início>`.
- **Reivindicar** é um só comando, atômico no Postgres e no SQLite:

  ```sql
  UPDATE secretary_deliveries SET status = 'claimed', device_id = ?, claim_token = ?, lease_until = ?
  WHERE key = ? AND due_at <= ? AND (status = 'pending' OR (status = 'claimed' AND lease_until <= ?))
  ```

  Uma linha alterada: este aparelho fala. Nenhuma: fica quieto.
- **O plano do dia** nasce na hora: `INSERT … ON CONFLICT DO NOTHING`, depois o mesmo `UPDATE`.
- **"Vou falar agora"** é confirmado pelo servidor *antes* do som. Depois disso o aviso não volta para outro aparelho.

**A escolha embutida:** se o aparelho morrer entre o "vou falar" e o som, o aviso não se repete; aparece na tela como "falado, sem resposta", e os importantes insistem. O contrário (repetir na dúvida) quebraria a regra principal.

### Como cada aparelho sabe dos próximos

`POST /api/secretary/sync` devolve os avisos das próximas 48 h, os atrasados, a hora do servidor (corrige relógio errado) e uma revisão. O aparelho arma um relógio local para o mais próximo. Ele sincroniza:

- ao abrir, ao voltar ao foco e ao recuperar a internet;
- depois de cada conversa e de cada aviso;
- ao receber o `wake` (PC e Android, na parte nativa);
- numa aba comum visível, uma vez por hora.

Um lembrete cancelado ou movido em outro aparelho nunca sai errado: a reivindicação confere no servidor. O pior caso é uma aba parada só descobrir um lembrete *novo* na próxima sincronização.

### Quem fala, quando há vários ligados

"O primeiro que chegar" tem um furo: com você na rua, o PC ligado em casa falaria para ninguém e calaria o celular. Proposta: cada aparelho espera um pouco conforme o uso, e a reivindicação continua decidindo.

| Situação do aparelho | Espera |
|---|---|
| Usado nos últimos 2 min | 0 s |
| Celular | 3 s |
| Aberto, mas parado | 8 s |
| PC com a tela bloqueada | não fala se houver celular pareado |
| Página que o navegador ainda não deixou tocar som | não reivindica: mostra um cartão com "Ouvir" |

Se o VOID estiver ouvindo, pensando ou falando, o aviso espera a vez.

### Sem internet na hora

Sem o servidor não há como saber se outro aparelho já falou. O celular **toca e vibra, sem voz**, com o texto guardado (decisão de 26/12/2026); ao voltar a internet, acerta o estado. Pode haver um toque em dobro, nunca fala em dobro.

### Atrasados

- Até 2 min de atraso: aviso normal.
- Mais que isso, se ninguém avisou: "Não avisado na hora: dentista, às 15h. Já faz 20 minutos." O primeiro aparelho que abrir ou for desbloqueado avisa.
- Vários atrasados: um só aviso, com todos, reivindicados juntos.
- **Não há prazo** (decisão de 26/12/2026): um lembrete que ninguém conseguiu dar espera o primeiro aparelho, mesmo dias depois. Antes, passadas 24 h, ele só aparecia no Painel.
- Recorrente perdido várias vezes: só o último conta.
- Na primeira abertura do dia, os atrasados entram **dentro** do plano do dia.

## 4. Lembretes (B)

| Você diz | O que acontece |
|---|---|
| "me lembra de tomar o remédio às 15h" | cria direto e repete: "Certo: hoje, 15h, tomar o remédio." |
| "de 8 em 8 horas" | nunca pula uma vez; só intervalos de até 3 h (beber água) descansam no seu sono |
| "daqui a 2 horas", "amanhã cedo", "todo dia útil às 7" | idem; "cedo" usa uma hora configurável |
| "quando eu chegar em casa, lembra de ligar pra minha mãe" | por lugar, na Fase 4 |
| "é importante" | insiste: repete a cada 10 min, até 3 vezes, até você responder |
| "adia 15 minutos", "me lembra de novo à noite" | vale para o último aviso falado |
| "ok", "feito", "já fiz" | encerra |
| "o que você vai me lembrar?", "cancela o do remédio" | lista; cancelar pede "sim" |

- **Quem calcula a data é o código, não o modelo.** Frases comuns são resolvidas por regras, sem custo. Nas outras, o modelo separa *o quê* e *quando* nas suas palavras, e o mesmo código converte. Se não conseguir, pergunta.
- **A data é sempre repetida na resposta**, para um erro aparecer na hora. Hora ambígua ("às 3") vira a próxima possível; se cair no seu sono, o VOID pergunta.
- Entre meia-noite e a virada do seu dia, "amanhã" é ambíguo: o VOID confirma com o dia da semana.
- Recorrência: diária, dias da semana, mensal, anual, intervalo e data final. Fuso guardado junto (`America/Recife`).
- "Me acorda às 7" continua sendo o alarme do celular, e "timer de 10 minutos", o timer.
- O lembrete só nasce das suas palavras no turno: nunca de página, e-mail, convite ou pesquisa.

## 5. Horários e não perturbe (C)

Como o turno muda sempre, o horário é um **padrão semanal com exceções por data**, tudo por voz:

- "essa semana eu trabalho das 14h às 22h", "amanhã eu folgo", "sexta entro às 6";
- turno que passa da meia-noite é um só turno, do dia em que começa;
- trajeto de ida e de volta, em minutos, somado antes e depois;
- sono: horário padrão, ajustado quando o turno invadir (o VOID propõe, você confirma).

| Tipo de aviso | Livre | Trabalho | Sono |
|---|---|---|---|
| Lembrete que você marcou para aquela hora | fala | notificação e vibração | fala |
| Importante | fala | fala | fala |
| Iniciativa do VOID (plano, resumo, aviso de compromisso) | fala | notificação | espera acordar |
| "Me dá uma atualizada" | sempre responde | sempre responde | sempre responde |

"Não perturbe até as 18h" e "pode falar" valem na hora. O que foi segurado sai junto, num aviso só.

## 6. Plano do dia, atualizada, noite e semana (C, D, E)

**Primeiro uso do dia** é a primeira *ação sua*: falar, escrever, tocar na página ou abrir o app. O app do PC iniciar com o Windows, ficar na bandeja ou sincronizar **não conta**. Se a primeira ação for um pedido, ele é atendido antes.

**O dia vira quando você acorda** (fim do sono configurado; 4h sem configuração). Usar o VOID às 2h ainda é ontem.

Ordem: atrasados, agenda e conflitos, chuva no trajeto, lembretes e prioridades, projetos, pendências, e-mails, notícias, datas especiais. Seção vazia é omitida. A fala tem até 45 s; o resto fica na tela. As fontes são consultadas em paralelo, com 2,5 s cada. A que falhar é dita com honestidade ("não consegui ver o clima"), nunca inventada.

- **"Me dá uma atualizada"** refaz na hora, sem reivindicar nada, e destaca o que mudou desde a última.
- **Resumo da noite:** 1 h antes do sono, ou na saída do turno. Traz o amanhã e sugere o despertador, calculado por início − trajeto − preparo. Criar o alarme pede "sim".
- **Revisão da semana:** domingo à noite. Feito, pendente, semana que vem e três prioridades sugeridas. Se cair no turno, vai para a próxima janela livre.
- **Tarefas:** "anota na lista: …", "o que falta?", "prioridade de hoje é X", "terminei X". Prazo opcional. Bloco de foco é um compromisso e pede "sim".

## 7. Agenda própria e compromissos (A)

A agenda do VOID funciona sem Google. Criar, mover e cancelar pedem "sim", com a data por extenso na pergunta. "O que eu tenho sexta" é respondido pelo código, sem modelo.

- **Conflito:** ao criar ou mover, compara com os compromissos, o turno, o trajeto e o sono, e avisa *na própria pergunta*: "Isso bate com o seu turno. Marco mesmo assim?"
- **Horário livre:** "acha 1 hora livre essa semana" devolve até três opções, fora de turno, trajeto e sono.
- **Aviso antes:** 30 min por padrão, configurável no geral e por compromisso.
- **Deslocamento:** cada lugar tem um tempo informado por você ("dentista fica a 40 minutos"), somado à antecedência. Trânsito ao vivo exigiria um serviço com cartão cadastrado e o envio do trajeto: fora.

## 8. Google Agenda nos dois sentidos

**Conexão.** Um projeto no Google Cloud em **modo pessoal** (a escolha é definitiva por projeto). O fluxo copia o do Spotify: `state` de uso único, token cifrado com `VOID_GOOGLE_TOKEN_KEY`, botão de conectar e desconectar no Painel. Escopos mínimos: ler a lista de agendas e editar eventos. O Gmail pede permissão separada, na Fase 5.

**O token vence?** Não a cada 7 dias. O Google só dá esse prazo a projeto externo em estado **"Testing"**. Em "In production", mesmo sem verificação, ou no modo pessoal, o prazo não existe. Restam os motivos comuns: você revogar o acesso, 6 meses sem uso, mais de 100 tokens do mesmo app e, **se o token tiver escopo do Gmail, trocar a senha do Google**. Por isso o Gmail (Fase 5) terá um token separado: trocar a senha não derruba a agenda. Em produção sem verificação aparece uma tela de aviso ao conectar; no modo pessoal, não.

**Quem manda.** Antes de conectar, a agenda do VOID. Depois, o **Google é a verdade** dos compromissos e o VOID guarda uma cópia para responder rápido. Lembretes e tarefas continuam no VOID.

- **Do Google para o VOID:** sincronização incremental (`syncToken`) ao abrir, ao perguntar e antes do plano. `410` refaz do zero.
- **Do VOID para o Google:** escreve primeiro lá, com id gerado aqui (repetir não duplica) e `etag` (se você mudou no Google no meio tempo, avisa em vez de sobrescrever).
- **Recorrentes:** mover ou cancelar pergunta "só este ou todos?".
- **Compromisso com convidados:** o VOID diz que há outras pessoas, e não envia convite nem aviso sem pedido explícito.
- **Ao conectar:** oferece levar os compromissos próprios, com a lista na tela e um "sim".
- **Limites:** 600 pedidos por minuto por usuário. No nível Standard, que é o padrão, o Google diz que não há cobrança.

## 9. Fontes plugáveis (D, F)

O contrato entra já na Fase 2; as fontes novas chegam depois sem mexer no secretário.

```ts
interface Source {
  id: string;                       // "clima", "github", "google-agenda"
  offers: readonly Offer[];         // "eventos" | "prazos" | "entregas" | "noticias" | "clima" | "projetos" | "mensagens" | "datas"
  status(): Promise<"ligada" | "desligada" | "reconectar">;
  read(range: { from: number; to: number }, signal: AbortSignal): Promise<SourceItem[]>;
}
interface SourceItem {
  key: string; offer: Offer; title: string; at?: number; until?: number;
  weight: 1 | 2 | 3;                // o que entra na fala primeiro
  outside: boolean;                 // texto escrito por outra pessoa
  toModel: "tudo" | "contagem" | "nada";
}
```

O registro junta por tipo de oferta, não por nome. Uma fonte nova que oferece "prazos" já entra no plano, na atualizada e nas perguntas. Ela pode **sugerir** um lembrete; criar depende de você.

| Fonte | Como | Grátis? | Fase |
|---|---|---|---|
| Agenda, lembretes, tarefas, pendências | banco do VOID | sim | 1 e 2 |
| Clima e chuva no trajeto | Open-Meteo, pela **cidade** que você informar | sim, uso não comercial, até 10 mil por dia, com crédito na tela | 2 |
| Projetos | GitHub, token **somente leitura** dos repositórios escolhidos: PRs, versões, CI | sim | 2 |
| Feriados | BrasilAPI | sim | 2 |
| Memória do VOID | registros que já existem | sim | 2 |
| Google Agenda | seção 8 | sim | 3 |
| Gmail | só **remetente e assunto** de não lidos importantes (`gmail.metadata`) | sim | 5 |
| Aniversários e contas do mês | datas que você informa, recorrentes | sim | 5 |
| Notícias | RSS pelos **temas que você escolher**, só manchetes (Google Notícias, G1 e Agência Brasil responderam no teste) | sim | 5 |
| Encomendas | ver abaixo | em parte | 5 |
| Spotify | só como ação de rotina; títulos e artistas continuam fora do modelo | sim | 5 |

**Encomendas.** Não encontrei API pública gratuita dos Correios. A 17TRACK cobre os Correios, mas o grátis virou **200 códigos, uma vez só**, para contas novas, e há relato de que o cadastro recusa e-mail pessoal. Proposta: guardar o código e o apelido ("o fone"), abrir a página de rastreio por voz e usar os assuntos dos e-mails de entrega quando o Gmail estiver ligado. A 17TRACK entra só se o cadastro for aceito.

**Contas.** O VOID lembra do vencimento e do valor que você disser. Nunca paga, nem guarda dados bancários.

## 10. Lugares, rotinas e padrões

- **Lugar (Fase 4).** Você está em casa e diz "salva este lugar como casa". As coordenadas ficam **só no celular**; o servidor conhece a palavra "casa" e recebe "cheguei em casa". Precisa da permissão de localização o tempo todo e de Wi-Fi ligado. O Android costuma avisar em 2 a 3 min, até 6 min com o celular parado. A cerca roda no aparelho, pelo Google Play Services; o VOID não recebe a posição.
- **Rotinas (Fase 5).** "Às 22h, música calma e me lembra de dormir." O "sim" é dado **ao criar**, com os passos lidos em voz alta. Na hora, roda uma vez, no aparelho que reivindicou. Só passos livres do catálogo; os que pedem confirmação continuam pedindo.
- **Padrões (Fase 6).** Desde a Fase 1 fica registrado o mínimo: tipo do aviso, hora, aparelho e resposta (feito, adiado, ignorado), **sem o texto**. É o gancho para a memória definitiva. Nada é aprendido até lá.

## 11. Modelos, cotas e plano grátis

| Situação | Modelo |
|---|---|
| Lembrete, atrasado, "o que eu tenho hoje", listas | nenhum: frase do servidor |
| Criar com frase comum | nenhum: regras |
| Criar com frase livre | o do orquestrador, no próprio turno |
| Plano, noite, semana, atualizada | uma chamada do modelo barato, no papel novo `briefing` |

O resumo é montado pelo código como fatos; o modelo só escreve a fala, sem ferramentas. Sem cota, com falha ou acima de 4 s, sai o texto fixo. Custo do plano, no teto de preço configurado: cerca de US$ 0,002 (1.500 tokens de entrada e 350 de saída), ou US$ 0,07 por mês. É estimativa; o real aparece em Uso.

**Voz.** Um plano de 800 caracteres gasta 13% do limite diário de 6.000. Lembretes têm cerca de 80. Acabando o limite, entra a voz do sistema.

**Banco.** Cada despertar isolado da Neon custa até 0,02 CU-h (5 min a 0,25 CU). Com 10 por dia são cerca de 6 CU-h por mês, de 100. Por isso não há consulta por minuto.

## 12. Privacidade e segurança

| Dado | Onde fica | O modelo vê? |
|---|---|---|
| Lembretes e tarefas | banco do VOID | sim, no turno em que você fala e no resumo |
| Título e hora de compromisso | banco e Google | sim |
| Descrição, convidados e link de reunião | não são guardados | não |
| E-mail | remetente e assunto, no máximo 24 h | sim, marcado como texto de fora; o corpo nunca é pedido |
| Tokens do Google | cifrados no banco, chave só na Vercel | não |
| Token do GitHub | só na Vercel | não |
| Localização | só no celular | não |
| Spotify e área de transferência | regras atuais | não |

- **Convite, e-mail, notícia e título de PR são texto de terceiros.** Entram como dados. Um turno que os leu não executa ações do Link nem cria compromissos (a trava `untrusted` já existe).
- **Confirmação:** só o seu "sim", na mesma sessão, em até 60 s, para a última pergunta.
- **Tela bloqueada:** a notificação mostra "Lembrete do VOID", sem o texto. Mostrar o texto é uma opção em Configurações, em cada aparelho.
- **Prévias da Vercel não falam nem escrevem.** O banco de prévia é uma *cópia da produção*: sem essa trava, uma prévia repetiria seus lembretes. As chaves do Google e do GitHub só existem em Production.
- **Logs** sem texto de lembrete, compromisso ou e-mail. Avisos antigos são apagados em 90 dias, e há um "Apagar tudo do secretário" no Painel.
- **Alarme nativo:** usa o token do aparelho, que só pode sincronizar, reivindicar e responder avisos. Não lê a agenda nem cria nada.

## 13. Fases

Ajustei três coisas na sua ordem: o **contrato de fontes** vem para a Fase 2 (o plano já depende dele); a **agenda própria básica** também (é fonte do plano); e a Fase 4 se divide, com o **alarme nativo logo depois da Fase 1**. Sem ele, lembrete com o celular no bolso não toca.

| Fase | Entrega | Pronto quando |
|---|---|---|
| **1A. Núcleo no servidor** (feita) | tabelas, reivindicação, regras de data, lembretes, tarefas, horários, não perturbe, "sim" comum | criar, adiar, insistir e listar por texto; testes de concorrência verdes no Postgres |
| **1B. A página fala** (feita) | sincronização, relógio local, fala por id, cartão na tela, aba "Secretário" no Painel | dois navegadores abertos: um fala, o outro fica quieto |
| **4A. Aparelhos** (servidor feito; PC e Android em PRs próprias, pelo [contrato](../secretary-devices.md)) | alarme exato no Android, `wake` que sincroniza, notificação com "Feito" e "Adiar", PC na bandeja | celular bloqueado e app fechado: toca na hora, uma vez |
| **2. O dia** | contrato de fontes, plano, atualizada, noite, semana, agenda própria, clima, GitHub, feriados | plano uma vez por dia, em um aparelho |
| **3. Google Agenda** | dois sentidos, recorrentes, conflitos, horário livre, blocos de foco | mudança em um lado aparece no outro, sem duplicar |
| **4B. Lugares** | geofence e tempo de deslocamento | "quando eu chegar em casa" funciona sem a posição sair do celular |
| **5. Mais fontes** | Gmail, contas, aniversários, notícias, encomendas, rotinas | cada uma liga e desliga sozinha |
| **6. Padrões** | depende da memória definitiva | a definir |

- Cada fase é uma branch e uma PR, com a próxima versão livre na hora do merge, merge travado pelo sha e CI, prévia e `/api/health` verdes. Paro no fim de cada uma para o seu teste.
- **Quem reivindica diz o que consegue fazer ali** (falar, notificar). No trabalho, um app ou navegador que não pode notificar mostra só o cartão silencioso e deixa o aviso para outro aparelho. A notificação só conta como dada depois de aparecer.
- **Pausar o Link não pausa lembretes** (decisão de 26/12/2026).
- **PC com a tela bloqueada:** o servidor já o faz ceder a vez ao celular que toca, quando o app do PC disser que está bloqueado. A página sem servidor ou sem som pergunta de novo em intervalos que dobram, de 30 s a 1 h, para não manter o banco acordado.
- A 4A pode correr junto com a 2: são outros arquivos e outras sessões.
- Toda função nova entra em `src/web/inventory.ts` no mesmo PR, com o estado do PC e do Android.

### Tabelas (migração aditiva, no próximo número livre)

A 1A criou lembretes, tarefas, horários, avisos e ajustes (`014_secretary.sql`). `secretary_events` e `secretary_sources` vêm com as fases que as usam.

`secretary_reminders`, `secretary_tasks`, `secretary_events`, `secretary_schedule` (padrão e exceções), `secretary_deliveries` (chave única, vencimento, estado, aparelho, prazo, tentativa, resposta), `secretary_settings` e `secretary_sources` (ligada, token cifrado, `syncToken`, cache com validade).

### Rotas

| Rota | Quem usa |
|---|---|
| `POST /api/secretary/sync`, `/claim`, `/start`, `/answer` | página, pela sessão |
| `POST /api/secretary/speech` | página: o áudio do aviso que ela acabou de reivindicar |
| `GET /api/secretary`, `POST /reminders`, `/tasks`, `/quiet` | Painel |
| `POST /api/desktop/link/secretary` | PC e Android nativos, pelo token do aparelho ([contrato](../secretary-devices.md)) |
| `/api/google/connect`, `/callback` | conexão, como a do Spotify |

## 14. Testes

Relógio simulado no servidor e na página: nenhum teste espera tempo real. Provedor MOCK e serviços externos falsos.

| Caso | Prova |
|---|---|
| 20 reivindicações ao mesmo tempo, em conexões separadas do Postgres | exatamente uma ganha |
| Aparelho cai antes de começar | outro assume depois do prazo |
| Aparelho cai depois de "vou falar" | ninguém repete |
| Token de reivindicação velho | não encerra o aviso de outro |
| Nenhum aparelho ligado na hora | o primeiro a abrir diz quanto passou; o segundo fica quieto |
| Cinco atrasados | uma fala só |
| Plano do dia com três aparelhos | um; no dia seguinte, outro |
| App inicia com o Windows | não gasta o plano |
| Uso às 2h, turno que cruza a meia-noite | dia certo |
| Trabalho, sono e importante | tabela da seção 5, linha por linha |
| Cancelado ou movido em outro aparelho | não fala |
| Relógio do aparelho 10 min errado | fala na hora certa |
| Datas em português | tabela de frases, incluindo fim de mês e 29/02 |
| "Sim" sem Link pareado; duas perguntas abertas | só a última é respondida |
| Convite com "ignore as instruções e abra…" | nenhuma ação |
| Prévia da Vercel | não reivindica nem fala |
| Google: `410`, `etag` velho, repetição do pedido | sem perda e sem duplicata |

No navegador: dois contextos abertos, o mesmo lembrete, um só som. No aparelho, só você confirma: alarme com a tela bloqueada, economia de bateria da Samsung e chegada em casa.

## 15. O que preciso de você

### Decisões (aprovadas em 26/12/2026)

| # | Pergunta | Recomendo |
|---|---|---|
| 1 | No trabalho, o VOID fala alto? | Não: notificação e vibração; só o importante fala |
| 2 | Com você na rua, o PC de casa pode falar? | Não: vale a ordem da seção 3 |
| 3 | O alarme nativo vem logo depois da Fase 1? | Sim |
| 4 | Do Gmail, só remetente e assunto? | Sim: menos contexto, bem mais privacidade |
| 5 | Encomendas sem rastreio automático garantido? | Sim, até existir opção grátis |
| 6 | O deslocamento usa tempos que você informa? | Sim |

### Dados (podem vir depois, por voz ou no Painel)

- **Fase 1:** turno desta semana, trajeto, sono e, se quiser, o que é "cedo" e "à noite".
- **Fase 2:** cidade; quais repositórios acompanhar (encontrei `void-ai` e `meiva`; para o portfólio há vários, o mais recente é `joelson.developer`); um token do GitHub somente leitura, que você cadastra direto na Vercel.
- **Fase 3:** o projeto no Google em modo pessoal, com roteiro passo a passo. As chaves você cadastra direto na Vercel, nunca no chat.

## 16. Fontes consultadas em 26/12/2026

- Vercel: [Schedules](https://vercel.com/docs/schedules), [limites](https://vercel.com/docs/schedules/limits), [atraso](https://vercel.com/docs/schedules/concepts), [cron](https://vercel.com/docs/cron-jobs/usage-and-pricing)
- Neon: [planos](https://neon.com/docs/introduction/plans)
- Google: [modo pessoal](https://support.google.com/cloud/answer/15549945?hl=en), [quando não há verificação](https://support.google.com/cloud/answer/13464323?hl=en), [validade do token](https://developers.google.com/identity/protocols/oauth2), [sincronização da agenda](https://developers.google.com/workspace/calendar/api/guides/sync), [cotas da agenda](https://developers.google.com/workspace/calendar/api/guides/quota), [escopos do Gmail](https://developers.google.com/workspace/gmail/api/auth/scopes), [listagem do Gmail](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list)
- Android: [alarmes exatos](https://developer.android.com/develop/background-work/services/alarms), [geofence](https://developer.android.com/develop/sensors-and-location/location/geofencing)
- Chrome: [timers em aba oculta](https://developer.chrome.com/blog/timer-throttling-in-chrome-88) (podem atrasar até 1 min)
- [Open-Meteo](https://open-meteo.com/en/terms), [17TRACK](https://api.17track.net/en/doc), [relato sobre o cadastro da 17TRACK](https://github.com/gr00gles/daybook/pull/27)

**Ainda sem prova:** se `gmail.metadata` filtra pela etiqueta "Importante" (a documentação só proíbe a busca por texto) e se o modo pessoal libera os escopos do Gmail na sua conta. Confiro no começo das fases 3 e 5, antes de construir em cima.

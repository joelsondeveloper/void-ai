# Secretário nos aparelhos: contrato da Fase 4A

O que o app do PC e o do Android precisam fazer para um lembrete tocar com o VOID fechado, uma vez só. O servidor já tem tudo daqui; os apps, ainda não. A especificação é [research/secretary.md](research/secretary.md).

## Como o aparelho se apresenta

`hello` ganha um campo próprio, fora das capacidades (que são ações): `"secretary": 1`. Todo `hello` do app precisa trazê-lo; sem ele, o VOID entende que o app não avisa.

**Só mandar `1` quando o app consegue avisar de fato:** permissão de notificação dada e canal ligado. Se isso mudar, novo `hello`. Senão o PC bloqueado cede a vez a um celular mudo.

Só um aparelho que se apresentou assim recebe o sinal. Só um celular assim, com o token do Firebase em dia, conta como "celular que toca".

## O sinal

Não tem conteúdo: diz apenas que a lista dos próximos avisos mudou. O aparelho responde com um `sync`.

| Aparelho | Sinal |
|---|---|
| Android | Firebase, só dados: `wake: "secretary"`. O das ações continua `wake: "1"` |
| PC com push | Ably, evento com nome `secretary`. O das ações continua `wake` |
| PC em consulta | `next` devolve `secretary: <revisão>`, mesmo pausado. Sincronizar só quando o número mudar |

No Firebase ele vale por um dia. É urgente quando há um horário **novo** nas próximas 24 h, porque o Google não diz quanto uma mensagem normal pode atrasar num celular parado. O resto vai com prioridade normal: um horário mais distante, que o `sync` diário também traz, e cancelamentos e mudanças de turno, que o `claim` confere na hora.

O Google [rebaixa mensagens urgentes que não mostram nada](https://firebase.google.com/docs/cloud-messaging/android-message-priority), o que atrasaria também as ações do Link. O app pode medir isso comparando `getPriority()` com `getOriginalPriority()`.

O sinal pode se perder. O aparelho também sincroniza ao abrir, ao voltar a internet, depois de cada aviso e uma vez por dia.

Um aviso falado ou respondido em outro aparelho não gera sinal. Quem mostra uma notificação a retira quando a chave some de `open`, no `sync` seguinte.

## A rota

`POST /api/desktop/link/secretary`, com `Authorization: Bearer <token do aparelho>`. O corpo tem `op` e os campos dela; `mode` e `paused` são aceitos em todas. **A pausa do Link não muda nada aqui** (decisão do dono): ela pausa ações, não lembretes. O `sync`, o alarme e os avisos continuam.

| `op` | Campos | Resposta |
|---|---|---|
| `sync` | | `{ enabled, now, revision, open, notices: [{ key, text, at, manner, important }] }`, das próximas 48 h e os atrasados |
| `claim` | `can`: `["speak"]`, `["notify"]` ou os dois; `locked`: verdadeiro no PC com a tela bloqueada | `{ claim: { token, manner, text, keys, more, leaseMs } }` ou `{ claim: null }` |
| `start` | `token` | `{ speak: { text, keys } }` ou `{ speak: null }` |
| `answer` | `key`, `answer`: `done`, `snoozed` ou `ignored`; `minutes` (padrão 10); `at` | `{ ok }`; falso se já tinha sido respondido |
| `told` | `keys` (até 20), `at` | `{ ok, changed }` |

**Lembrete que se repete:** o `sync` do aparelho traz todas as vezes das próximas 48 h, cada uma com a sua chave, até 200 avisos. Assim ele toca mais de uma vez seguida sem internet. A página recebe só a próxima, porque não fala sem o servidor. Vezes seguradas até o mesmo momento (o fim do "não perturbe") vêm como uma só, a última.

Horas em milissegundos, sempre na hora do servidor: o aparelho guarda `now − relógio dele` e corrige. `enabled` falso é uma prévia: não armar nada.

`manner`: `speak` toca; `notify` é notificação com vibração, sem som (trabalho e trajeto).

## Quanto esperar antes do `claim`

A mesma regra da página, para o aparelho em uso ganhar do celular no bolso:

| Aparelho | Espera |
|---|---|
| usado nos últimos 2 min | 0 s |
| celular | 3 s |
| ligado, mas parado | 8 s |

Tocar na tela, digitar ou falar com o VOID é uso; receber o sinal ou sincronizar, não.

## Na hora, com internet

1. `claim`. **Se vier `null`, não mostrar nada**: outro aparelho pegou, foi cancelado, ou este PC está bloqueado. Sincronizar de novo depois de 50 s (PC bloqueado: ver abaixo).
2. Mostrar a notificação, com o `text` do `claim`.
3. `start` só depois de ela aparecer. Se ela falhar, não chamar `start`: em 45 s o aviso volta a ficar livre para outro. Se `start` vier `null`, retirar a notificação. Se `start` falhar por falta de rede, guardar `told` e enviar depois.
4. Quem vai **falar em voz alta** faz `start` antes do som, como a página, e fica quieto se vier `null`.
5. "Feito" e "Adiar 10 min" mandam `answer` para cada chave.

Esperar o `claim` por até 8 s. Sem resposta, ou com erro do servidor (5xx), seguir o caminho sem internet: se o servidor tinha concedido, o `told` deste aparelho vale assim mesmo. Com 401, o aparelho foi removido: não mostrar nada.

Com `more` verdadeiro, repetir desde o passo 1.

## Na hora, sem internet

1. Mostrar a notificação com "Lembrete: " e o `text` guardado do último `sync`. **O celular toca e vibra, sem voz** (decisão do dono, 26/12/2026: melhor um toque repetido em outro aparelho do que um lembrete perdido). Se `manner` for `notify`, só vibra, como no trabalho com internet.
2. Guardar `told`, com as chaves e a hora em que apareceu, e a resposta, com a hora do toque em `at`.
3. Quando a internet voltar, enviar nesta ordem: `told`, `answer`, `sync`. Repetir o envio não faz mal. Se várias vezes do mesmo lembrete tocaram, enviar da mais antiga para a mais nova.

**Várias vezes vencidas do mesmo lembrete** (o aparelho ficou desligado): tocar só a mais recente, e só ela vai no `told`. As anteriores são descartadas em silêncio, e o servidor as marca como puladas, como ele mesmo faz com internet. O lembrete é a segunda parte da chave (ver "A chave").

**No PC**, sem internet, a notificação aparece sem som.

`told` só muda o que ninguém deu ainda. Sem ele, "Feito" num aviso pendente não teria efeito e o lembrete tocaria de novo.

## A chave, e "Adiar" sem internet

A chave é `lembrete:<id>:<ocorrência>:<tentativa>`. "Adiar" cria a mesma ocorrência com a tentativa seguinte, e o retorno de um lembrete importante também. O app do Android depende disso; mudar o formato exige mudar o app:

- "Adiar" sem internet arma no celular um aviso próprio, com a chave respondida e um `+` no fim, que nunca vai ao servidor. Quando a internet volta, depois do `answer`, o app acha no `sync` a mesma ocorrência com a tentativa maior e usa a chave dela.
- De cada lembrete fica uma notificação só, a do último toque. De um importante, a resposta vai para as chaves de todos os toques da mesma ocorrência, da mais antiga para a mais nova. Outra ocorrência é outra tarefa: fica sem resposta no Painel.

## Quem avisa em cada aparelho

| Situação | Quem |
|---|---|
| Android, app fechado ou tela bloqueada | o nativo |
| Android, app aberto | a página e o nativo disputam o `claim`; um ganha |
| PC, página viva | a página fala; o Link pede `can: ["notify"]` |
| PC, sem página | o Link pede `can: ["speak", "notify"]` |
| PC bloqueado, com celular que toca | só o celular. O PC pega o que sobrar quando for desbloqueado |

O PC bloqueado não assume depois de um prazo: falaria para uma casa vazia, e o aviso contaria como dado. Um celular que estava desligado avisa, atrasado, assim que voltar.

**Bloqueado e com `claim` nulo, o PC não repete a cada 50 s:** o aviso pode ficar dias à espera do celular, e cada tentativa acorda o banco. Ele tenta de novo ao desbloquear e, no máximo, uma vez por hora. Ao desbloquear, `sync` e `claim` na hora: um lembrete que ninguém deu aparece ali como "Não avisado na hora" (condição do dono, 26/12/2026). Vale também para a página do app do PC.

A página do PC precisa saber do bloqueio pelo app, para mandar `locked` no `claim` dela (`/api/secretary/claim` aceita o mesmo campo).

## Privacidade

- Com a tela bloqueada, a notificação mostra "Lembrete do VOID", sem o texto. É o padrão. Em Configurações, "Mostrar o texto na tela bloqueada" muda isso, guardado em cada aparelho (decisão do dono).
- O texto fica guardado no aparelho junto do pareamento e sai com ele. Nunca vai para o log nem para o sinal.
- O token do aparelho não lê tarefas nem horários e não cria lembretes.

## Pronto quando

- celular bloqueado e app fechado: avisa na hora, uma vez; idem depois de reiniciar o celular e desbloqueá-lo uma vez (antes disso o Android não abre os dados do app, e não toca);
- sem internet: toca e vibra, sem voz, e, quando ela volta, não repete em lugar nenhum;
- cancelado em outro aparelho, com internet: não aparece;
- PC bloqueado com celular que toca: só o celular;
- tela bloqueada: sem o texto, a não ser que a opção esteja ligada;
- Link pausado: o lembrete chega do mesmo jeito;
- a linha `secretario-aviso` de `src/web/inventory.ts` atualizada na mesma PR.

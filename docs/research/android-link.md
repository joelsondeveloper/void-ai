# Void Link para Android — especificação v1

Decisões do Joelson (20/12/2026): app em **Capacitor (TypeScript)**; push pelo **Firebase Cloud Messaging** (projeto grátis); o aparelho que recebe o comando é **o aparelho de onde o usuário está falando**, a não ser que ele diga "no PC" ou "no celular". Pareamento **uma única vez** por QR code.

## 1. Arquitetura

- **Mesmo contrato do PC.** O Android é mais um `device` (plataforma `android`, capacidades próprias) usando a mesma fila, catálogo validado, confirmação, registro, pausa e expiração de 30 s do DesktopAgent. Nada de canal paralelo.
- **App instalado por APK (sideload)**, fora da Play Store: uso pessoal; a Play Store restringe apps que controlam o aparelho.
- **Capacitor + TypeScript** para a interface do app (pareamento, status, pausa, histórico curto, permissões).
- **Executor nativo (Kotlin) para o segundo plano.** Com o app fechado o JavaScript do Capacitor não roda. O sinal de push acorda um `FirebaseMessagingService` nativo, que busca a ação na API com o token do aparelho, executa e devolve o resultado. Toda a lógica de execução fica nesse módulo nativo pequeno, exposto ao TypeScript como plugin do Capacitor para os testes manuais.
- **Push pelo FCM (mensagem só de dados, prioridade alta)**, sem conteúdo: o sinal só diz "acorde". A ação vem da nossa API, autenticada pelo token. Sem notificação fixa nem serviço rodando o tempo todo.
  - Servidor envia pela API HTTP v1 do FCM com uma conta de serviço do Firebase (credencial só na Vercel, Sensitive).
  - O token FCM do aparelho é registrado na nossa API e atualizado quando o Firebase o renova.
  - Ao abrir o app ou reconectar, ele busca a fila pendente uma vez.
- **Pareamento uma única vez por QR code**: o Painel de controle mostra um QR com código de uso único (validade 5 min); o app escaneia, troca pelo token do aparelho e guarda no **Android Keystore** (EncryptedSharedPreferences ou equivalente atual). Sobrevive a reinício; só some se o usuário revogar ou desinstalar. Servidor guarda só o hash.
- **Abrir apps com o app em segundo plano**: o Android 10+ bloqueia abrir telas a partir do segundo plano. Na primeira execução, o app guia o usuário a conceder **"Exibir sobre outros apps"** (SYSTEM_ALERT_WINDOW), que é uma das exceções oficiais. Sem ela, a ação vira uma notificação "Toque para abrir o X". Confirmar na documentação atual do Android.

## 2. Qual aparelho age

- O cliente web informa de que tipo de aparelho vem a conversa (perfil touch/Android ou computador).
- Regra: falando do celular → age no Android pareado; falando do PC → age no PC. "No PC"/"no celular" na frase sempre manda.
- Alvo offline ou pausado → o VOID diz isso e oferece o outro, sem executar no outro sozinho.
- Mais de um aparelho do mesmo tipo → pergunta qual.

## 3. Catálogo v1 (Android)

| Ação | Risco | Observação |
|---|---|---|
| `app.open(nome)` | livre | Lista de apps instalados com apelidos e busca aproximada (mesma regra do PC); precisa de permissão de consulta de pacotes |
| `web.open(url)`, `web.search(consulta, onde)` | livre | Google, YouTube, Maps; abre no navegador/app padrão |
| `media.playPause/next/previous()` | livre | Eventos de mídia do sistema |
| `volume.set/up/down/mute()` | livre | Volume de mídia |
| `flashlight.on/off()` | livre | Lanterna |
| `alarm.set(hora, rótulo)`, `timer.set(duração, rótulo)` | livre | Pelas intents do relógio do sistema |
| `phone.ring()` | livre | "Cadê meu celular?": toca alto por até 30 s, mesmo no silencioso, com botão de parar |
| `system.status()` | livre | Bateria, carregando, rede |
| `notify(título, texto)` | livre | Notificação enviada pelo VOID |
| `clipboard.write(texto)` | livre | Só escrita (a leitura em segundo plano é bloqueada pelo Android) |
| `routine.run(nome)` | livre (cada passo com seu risco) | Mesmas rotinas, filtradas pelas capacidades do aparelho |
| Spotify | — | O Spotify pela Web API já funciona em qualquer aparelho ("passa pro celular"); o Link não precisa de nada extra |

Fora da v1 (bloqueado): SMS e ligações, ler notificações, digitar/controlar outros apps (Acessibilidade), instalar/desinstalar, mexer em configurações do sistema, localização.

## 4. Segurança

As mesmas regras da seção 5 de `desktop-agent.md`, mais:
- Permissões pedidas só quando a ação que precisa delas for usada pela primeira vez, com explicação.
- O app nunca roda como serviço persistente; só acorda com o push.
- "Pausar Link" no próprio app e por voz; revogação no Painel apaga o token no servidor e o app volta à tela de pareamento.
- `google-services.json` fora do Git (arquivo de exemplo no repositório); credencial de serviço do Firebase só na Vercel.

## 5. Testes

- Unidade: regra de aparelho-alvo, catálogo Android, envio FCM (cliente falso), pareamento por QR.
- Integração: executor simulado no lado do servidor; nada toca um aparelho real no CI.
- Aparelho real: roteiro manual por ação, com o app fechado (deslizado para fora dos recentes) e com a tela bloqueada.

## 6. Pré-requisitos no PC do Joelson

Android Studio (com SDK e JDK), depuração USB no celular, projeto no Firebase com app Android registrado. O APK é gerado no PC e instalado por USB ou arquivo.

## 7. Fora de escopo agora

Play Store, wake word com a tela desligada, Acessibilidade, iPhone.

## 8. Como ficou o servidor (etapa 2, 0.4.13)

- **Contrato.** `desktop_devices` ganha a plataforma `android` e a coluna `fcm_token` (migração 009). O app só pode declarar `apps`, `web`, `media`, `system` e `text`, e o servidor só manda a ele as ações da seção 3 que já existem no catálogo (`androidActions` em `src/desktop/catalog.ts`), sejam quais forem as capacidades declaradas. As ações novas do Android (lanterna, alarme, timer, `phone.ring`, `notify`) entram na etapa 4.
- **Pareamento por QR.** Painel de controle → Avançado → Parear celular pede `POST /api/desktop/pairing {"qr": true}`. O servidor cria um código de 32 caracteres aleatórios (uso único, 5 min, guardado só como hash) e devolve o link `voidlink://pair?server=<endereço>&code=<código>` e o QR dele, desenhado pela página como SVG. O app troca o código em `POST /api/desktop/link/pair` com `platform: "android"`, as capacidades e, se já tiver, o token do Firebase. O PC continua com os seis dígitos.
- **Token do Firebase.** `POST /api/desktop/link/fcm {"token": …}` com o token do aparelho, no pareamento e sempre que o Firebase renovar. Nunca vai ao log nem à lista de aparelhos (que mostra só `pushReady`). É apagado ao revogar e quando o FCM responde que ele morreu (`UNREGISTERED`, 404 ou `INVALID_ARGUMENT`, já que a mensagem é fixa).
- **Sinal.** `src/desktop/fcm.ts`: JWT RS256 assinado no próprio Node com a conta de serviço (escopo `firebase.messaging`), trocado por um token de acesso guardado até vencer; envio pela API HTTP v1 com `data: {wake: "1"}`, `priority: HIGH` e `ttl: 30s`, sem notificação e sem conteúdo. O app então busca a ação em `/api/desktop/link/next` com o token do aparelho, como o Link do PC. Nunca lança erro; uma falha vira frase.
- **Qual aparelho age** (`src/desktop/targets.ts`). A página manda o pedido e o servidor lê o tipo de aparelho pelo `Sec-CH-UA-Mobile` do Chromium ou, sem ele, pelo user agent. "no PC", "no celular", "pelo telefone" ou o nome de um aparelho, no começo ou no fim da frase, mandam sempre e saem do comando. Sem aparelho daquele tipo que faça a ação, vale o outro (como antes do Android: do celular, "abre a pasta downloads" vai ao PC). Alvo pausado no app, sem token do Firebase ou que o FCM não alcança: o VOID diz isso e oferece o outro ("peça de novo terminando com no PC"), sem executar sozinho, e retira a ação da fila. Dois celulares: pergunta qual. Vários PCs: o visto por último, como antes.
- **"pareia o celular"** por voz responde onde fica o QR.
- **Previews:** a variável está só em Production, então o push do celular só funciona em produção, como o Spotify.

## 9. Como ficou o app (etapa 3, 0.4.15)

O app fica em [`android-link/`](../../android-link/README.md): Capacitor 9.2 para as telas e Kotlin para o resto. Pacote `com.voidai.link`, minSdk 26, alvo 37.

- **Telas** (`android-link/src/`, TypeScript sem framework). Sem pareamento, o app mostra o passo a passo e o botão **Ler QR** (`@capacitor/barcode-scanner` 4.0.1). Depois de pareado, mostra estado, aparelho, endereço do VOID, se o Firebase já está registrado, **Pausar/Retomar**, as permissões que faltam, as últimas 10 ações e **Esquecer este pareamento**. As telas nunca recebem o token do aparelho.
- **O QR** é conferido duas vezes antes de qualquer requisição: no TypeScript (`parsePairingLink`) e de novo no Kotlin. Só passa `voidlink://pair` com servidor `https://` sem usuário, senha, caminho ou consulta, e um código de 32 caracteres. Um QR de outro lugar não consegue mandar o token para outro servidor. O VOID local (`http://localhost`) não serve: o celular não o alcança.
- **Token do aparelho.** Fica cifrado com AES-GCM, com uma chave que mora no Android Keystore e não sai do hardware seguro. O backup do app está desligado. Se a chave sumir, o app pede um novo pareamento. Um 401 do servidor (aparelho revogado) apaga o pareamento e o app volta à tela do QR.
- **Acordar com o app fechado.** `VoidMessagingService` (um `FirebaseMessagingService`) recebe a mensagem só de dados `wake=1`, busca até 5 ações em `/api/desktop/link/next`, confere cada uma no catálogo local (`Catalog.kt`) e devolve o resultado em `/result`. O token do Firebase é enviado no pareamento, sempre que o Firebase o renova (`onNewToken`) e, ao abrir o app, se tiver mais de 30 dias. Não fica nenhum serviço rodando. Ao abrir, o app também esvazia a fila uma vez.
- **Ações desta etapa:** `app.open`, `web.open` e `web.search`. O catálogo local recusa qualquer outra ação ou parâmetro. `web.search` monta as mesmas URLs do PC. O app declara só as capacidades `apps` e `web`, então o servidor não oferece ao modelo o resto da seção 3 para o celular até a etapa 4.
- **Achar o app pelo nome.** O app lista só os apps com ícone na tela inicial (`<queries>` com MAIN/LAUNCHER, sem `QUERY_ALL_PACKAGES`). Vence o nome exato, depois o nome que começa com o pedido, depois o nome que tem todas as palavras, sem diferença de acento e maiúscula. Dois apps igualmente bons fazem o VOID perguntar ("YouTube" abre o YouTube, não o YouTube Music).
- **Abrir em segundo plano.** Com **Exibir sobre outros apps** ligada, o app abre direto. Sem ela, ou se o Android recusar, vira a notificação "Toque para abrir…", e o VOID diz isso na resposta. Sem notificações também, a ação falha com a frase de como ligar a permissão. A tela de status mostra as duas permissões e leva aos ajustes.
- **Pausa.** É guardada no aparelho e avisada ao servidor pelo `hello`. Enquanto o app está pausado, o VOID responde que o Link está pausado e oferece o PC.
- **Testes.** `tests/AndroidApp.test.ts` (o QR e o nome do aparelho, na suíte do CI) e `android-link/android/app/src/test` (catálogo, URLs e busca de apps, em JUnit sem aparelho: `npm run test:native` em `android-link/`). O CI não compila o APK, porque precisaria do SDK do Android e do `google-services.json`, que fica fora do Git.
- **Token do Firebase: transição para FID.** O Firebase Messaging 25.1+ marca `getToken()`/`onNewToken()` como obsoletos e troca por `register()`/`onRegistered()`, que entregam um ID de instalação (FID); o servidor passaria a mandar `message.fid` em vez de `message.token` ([guia oficial de migração](https://firebase.google.com/docs/cloud-messaging/migrate/tokens-to-fids)). Durante a transição os dois padrões são aceitos e o campo `token` recebe os dois, então esta etapa usa o token, que chega na hora do pareamento. A migração mexe nos dois lados: o app passa a esperar o `onRegistered`, e o servidor passa a usar `fid` e a aceitar o identificador como texto opaco (hoje `fcmTokenPattern` exige 32 caracteres ou mais). Fica para quando o Firebase der data para remover o token.

## 10. O catálogo inteiro e as rotinas (etapa 4, 0.4.19)

- **Catálogo.** O celular faz agora toda a seção 3. `media.*` usa as teclas de mídia do sistema (o player que estiver tocando responde). `volume.*` mexe no volume de mídia. `system.status` diz bateria, se está carregando, e se a rede é Wi-Fi, dados móveis ou nenhuma. `clipboard.write` só escreve: o VOID nunca pede para ler a área de transferência do celular, que o Android bloqueia em segundo plano.
- **Só do celular** (`androidOnly` em `src/desktop/catalog.ts`): `flashlight.on/off`, `alarm.set(time, label)`, `timer.set(seconds, label)`, `phone.ring()` e `notify(title, text)`. O PC nunca recebe essas ações, nem como ferramenta do modelo. Como nenhum PC as faz, "cadê meu celular" dito no PC vai ao celular pela regra de aparelho-alvo que já existia.
  - O alarme e o timer usam as intents do relógio (`ACTION_SET_ALARM`/`ACTION_SET_TIMER` com `EXTRA_SKIP_UI` e a permissão `SET_ALARM`). Como abrem uma tela do relógio, seguem a mesma regra de segundo plano de `app.open`: direto com "Exibir sobre outros apps", ou a notificação "Toque para abrir…".
  - `phone.ring` toca o som de alarme no volume máximo de alarme, que soa no silencioso, e vibra, por até 30 s. É um serviço em primeiro plano curto (`mediaPlayback`), que o Android deixa iniciar a partir de uma mensagem de prioridade alta do FCM. Para parar: "Parar" na notificação, abrir o app, ou esperar os 30 s. O volume de alarme volta ao que era.
  - O alarme e o timer só valem se a hora ou a duração estiverem nas palavras do usuário ("7" pode ser 07:00 ou 19:00). A notificação só vale com o texto que ele ditou.
- **Comandos diretos** (`src/desktop/intents.ts`): lanterna, "alarme às 7 e meia (da noite)", "me acorda às 6h15", "timer de 5 minutos / 1 hora e meia", "cadê meu celular", "como está o celular". O resto passa pelo modelo com as mesmas checagens.
- **Rotinas filtradas por capacidade.** Uma rotina escolhe um aparelho só: o nomeado, ou o de onde o usuário fala, desde que ele faça pelo menos um passo; senão, o outro. Os passos que o aparelho escolhido não faz são pulados e ditos no relatório ("O Celular não faz: minimizar tudo"), com a oferta do outro ("Para isso no PC, peça de novo terminando com \"no PC\""). Nada roda sozinho no outro aparelho.
- **Capacidades.** O app declara `apps`, `web`, `media`, `system` e `text`. Ele repete isso no `hello` toda vez que abre, então um celular pareado com o app da 0.4.15 passa a receber as ações novas assim que o app novo for aberto. Antes disso, o VOID pede para atualizar o app.
- **Fala das ações** (da 0.4.17, [desktop-link.md](../desktop-link.md)): as ações novas registram o fato estruturado como as outras, com palavras fixas e sem o texto do usuário (rótulo do alarme, título e texto da notificação, o que foi copiado). O estado do celular vai ao modelo pela `note` (bateria e rede); o do PC continua com a frase fixa. Na rotina, os passos pulados entram na `note` do fato da rotina.
- **Testes.** `tests/AndroidCatalog.test.ts` (catálogo, aterramento, comandos diretos, celular simulado pela API, rotinas pelos dois aparelhos, fatos narrados) e o JUnit do catálogo do celular (`npm run test:native`).

## 11. O que falhou no celular de verdade (0.4.21)

Teste da 0.4.19 num celular real, app fechado. Os registros de execução da Vercel guardam só 1 hora no plano Hobby e o celular não estava no cabo, então as causas vieram do código e foram reproduzidas nos testes (`tests/AndroidRetest.test.ts` e o JUnit do app).

| Falha | Causa | Correção |
|---|---|---|
| Dois aparelhos com o mesmo nome depois de desconectar e reconectar | "Esquecer" só apagava o token no celular; o servidor guardava o registro antigo, que seguia pareado com o mesmo nome | parear de novo revoga o registro antigo da mesma instalação (mesmo token do Firebase), ou do mesmo nome cujo token o Firebase já não alcança; o `hello` faz o mesmo, o que limpa os duplicados antigos; `POST /api/desktop/link/forget` revoga o próprio aparelho; a lista com **Remover** fica no Avançado |
| "toca meu celular" e "faz meu celular tocar" negados | o Spotify lia "toca meu celular" como música; a ordem "celular … tocar" não estava no atalho nem no aterramento da ferramenta, que recusava a chamada do modelo | atalhos com as formas comuns e aterramento em qualquer ordem; "meu celular" nunca é busca de música |
| Spotify fechado recusava | só o PC era aberto, e só quando não havia celular pedido | abre no aparelho de onde o usuário fala (`app.open` Spotify no celular), lê os aparelhos do Spotify por até ~12 s e repete a primeira ordem uma vez |
| "próxima música" fechou o Spotify | a música era tocada sozinha (`uris` com um item): pular encerrava a fila e o app do Spotify fechava o player | a música toca no contexto do álbum (`offset`) ou com outras do artista; as teclas de mídia já eram as certas (87, 88, 85) e ganharam teste |
| "volume do celular em 30" não mudava | sem atalho (o aparelho no meio da frase), e o Android 17 ignora em silêncio a mudança de volume de um app em segundo plano, enquanto o app relia o volume e dizia o atual como se tivesse mudado | atalho e números por extenso; o app confere o volume depois de mudar e, se não mudou, repete com a tela transparente `FrontActivity` aberta por um instante; se ainda assim não mudar, é falha dita |
| "estado do celular" não autorizado | "estado" não estava no aterramento de `system.status`, então a chamada do modelo era recusada ("Só executo o que você pediu…") | "estado" no aterramento e atalho para estado/bateria do aparelho nomeado |
| "copia no celular" não concluído | sem atalho, e o motivo da falha de um texto era escondido ("erro desconhecido") | atalho "copia no celular …"; o app tenta em segundo plano e, se o aparelho recusar, com a `FrontActivity`; o fato diz o motivo fixo do app, nunca o texto |

- **Espera pelo celular.** O servidor espera 15 s pelo resultado de um celular (8 s para o PC): o Firebase acorda o app antes de ele buscar a ação.
- **FrontActivity.** Tela transparente, não exportada, fora dos recentes, que vive menos de um segundo para fazer o que o Android só deixa um app visível fazer. Abre com "Exibir sobre outros apps", como o `app.open`. Sem essa permissão, a ação falha dizendo para ligar.

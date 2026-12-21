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

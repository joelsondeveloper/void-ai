# Login sem senha com passkeys (WebAuthn)

Especificação de 24/12/2026, **aprovada no mesmo dia** com as quatro recomendações da seção 13. Fase 1 (servidor) na 0.4.34; fase 2 (tela, Painel e PC) na 0.4.43, **testada pelo dono em 24/12/2026**: cadastro, entrada e cancelamento com o Windows Hello no navegador, e entrada no app de PC 0.4.45 com a mesma passkey. Fase 3: a parte do site na 0.4.46; falta a do app. Objetivo: a mesma tela de login em todos os aparelhos, com a digital no celular, o Windows Hello no PC e a senha atual como reserva em qualquer lugar.

Regras da missão, que valem para todas as fases:

- A biometria nunca chega ao VOID. O servidor recebe só a asserção do WebAuthn, isto é, uma assinatura.
- Nenhum reconhecimento facial próprio por webcam.
- Cadastrar uma passkey exige estar logado com a senha.
- O Painel lista os aparelhos com passkey, com "Remover".
- Limite de tentativas e registro de acessos.
- Só soluções grátis, uma branch e uma PR por fase, a próxima versão livre na hora do merge, e o merge travado pelo sha conferido.

## 1. Resumo

| Pergunta | Resposta |
| --- | --- |
| Biblioteca | `@simplewebauthn/server` no servidor e `@simplewebauthn/browser` na página (MIT, grátis, Node 22 ou mais novo, que é o nosso). |
| App Android | A WebView atende o WebAuthn pelo Credential Manager com uma configuração do `androidx.webkit` (que já temos) e um `assetlinks.json` no site. Não precisa de ponte em JavaScript. |
| App de PC | A janela já abre a página real do VOID, então o login não deve exigir código novo no Rust. A WebView2 deste PC reconhece o Windows Hello; falta testar o cadastro e a entrada completos. |
| Perda do aparelho | Entrar com a senha em outro aparelho, remover a passkey e encerrar as sessões. Se a senha também se perder, a raiz é a conta da Vercel, onde se troca o hash. |

Três limites que mudam o que se espera:

- **Rosto no celular: provavelmente não.** Quem decide é o Android, e só a biometria mais forte (Classe 3) pode ser oferecida pelas APIs FIDO2 [6]. Segundo relatos de usuários e desenvolvedores, o rosto dos Galaxy não chega a essa classe. O esperado é a digital ou o bloqueio de tela. O teste no aparelho confirma.
- **Rosto neste PC: não.** O Windows lista só a câmera comum ("Integrated Camera"), sem câmera infravermelha nem leitor de digital. Aqui o Windows Hello será o PIN.
- **Uma passkey não é sempre um aparelho.** A do Windows Hello fica só no PC. A do Google fica na conta Google e aparece em todos os aparelhos ligados a ela [4]. O Painel vai mostrar essa diferença.

## 2. Como é hoje

- Um usuário, com a senha guardada só como hash scrypt em `VOID_AUTH_PASSWORD_HASH`.
- A sessão é um cookie assinado de 30 dias (`__Host-void_session`). O servidor não guarda a lista de sessões, só as encerradas.
- O limite é por endereço: da quinta tentativa em diante há espera de 30 s, que dobra até 1 h.
- **Não existe registro de acessos, nem um jeito de encerrar a sessão de outro aparelho** sem trocar a senha ou o segredo.

O último ponto importa aqui: remover a passkey de um celular perdido não adianta se a sessão dele continuar valendo por 30 dias. Por isso a lista de sessões entra nesta missão.

## 3. Biblioteca

Versões consultadas no npm em 24/12/2026.

| Opção | Avaliação |
| --- | --- |
| **`@simplewebauthn/server` 14.2.1** | **Escolhida.** MIT, mantida (última versão em 15/12/2026), exige Node 22 ou mais novo. Quatro funções: gerar opções e conferir a resposta, para cadastro e para entrada. Aceita lista de origens, de que o Android precisa. Traz 10 dependências diretas. |
| `fido2-lib` 4.0.2 | Faz o mesmo, com pacote cerca de cinco vezes maior e sem vantagem para nós. |
| `@passwordless-id/webauthn` 2.5.0 | Menor. Não a avaliei a fundo, porque a primeira já cobre tudo. |
| Better Auth, Auth.js | Trazem um sistema inteiro de usuários e sessões. Trocariam o login que já temos, para um usuário só. |
| Escrever à mão | Conferir CBOR, COSE e assinaturas é o tipo de código que não se deve escrever para um login. |

O que a biblioteca **não** faz e fica com o VOID [1]: guardar o desafio, garantir que ele valha uma vez só, limitar tentativas e guardar as chaves públicas.

Configuração:

- `userVerification: "required"` nas opções e `requireUserVerification: true` na conferência. Sem digital, rosto ou PIN, não entra.
- `residentKey: "required"`: a entrada não pede nome de usuário.
- `authenticatorAttachment: "platform"` no cadastro: a passkey fica no próprio aparelho ou no gerenciador dele, não em chave USB.
- `attestationType: "none"`: o servidor não pede marca nem modelo do aparelho.
- Algoritmos fixos, ES256 e RS256 (o Windows Hello usa o segundo). O padrão da biblioteca muda com a versão do Node.
- Versões fixas no `package.json`.

## 4. Domínio e origem

Uma passkey pertence a um domínio (RP ID). O nosso será `void-ai-roan.vercel.app`, inteiro.

- **Trocar de domínio exige recadastrar todas as passkeys.** Elas pertencem ao endereço, e nenhuma acompanha a mudança. O dono decidiu manter `void-ai-roan.vercel.app`, sem plano de troca. Se um dia trocar: mudar `VOID_PASSKEY_HOST`, entrar com a senha no endereço novo e cadastrar de novo cada aparelho.
- O domínio fica fixo em uma variável, `VOID_PASSKEY_HOST`, que não é segredo. Sem ela, a função fica desligada e o login por senha segue igual. O servidor não deduz o domínio do cabeçalho do pedido.
- **Previews da Vercel usam só senha.** Cada um tem outro endereço e outro banco.
- **No computador local**, funciona em `http://localhost:3030`. Em `http://127.0.0.1:3030` o navegador recusa (`SecurityError`, conferido no Edge).

O servidor aceita exatamente duas origens:

| De onde | Origem recebida |
| --- | --- |
| Navegadores e app de PC | `https://void-ai-roan.vercel.app` |
| App Android | `android:apk-key-hash:6mBRV_-mDB0G0YU33WJR8qGRt-88gdZNEgEC6f-KRCI` |

A segunda é o resumo do certificado que assina o APK. A documentação do Android diz que é esse o formato enviado pela WebView [2]. A fase 3 confere no aparelho.

## 5. App Android

### 5.1 Caminho escolhido: a WebView com o Credential Manager

A `VoidActivity` já abre a página real do VOID em uma WebView. Falta:

1. **Ligar o suporte**, só se a WebView do aparelho o tiver:

   ```kotlin
   if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
       WebSettingsCompat.setWebAuthenticationSupport(page.settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP)
   }
   ```

   A função existe desde o `androidx.webkit` 1.12.0 [3]; o projeto usa a 1.17.1.
2. **Acrescentar** `androidx.credentials:credentials` e `credentials-play-services-auth`. São gratuitas.
3. **Publicar `/.well-known/assetlinks.json`** no site. Feito na 0.4.46 (antes respondia 404). O arquivo liga o domínio ao app `com.voidai.link` e ao certificado do APK, com as relações `handle_all_urls` e `get_login_creds`. Tem de responder 200, em JSON e sem redirecionamento [5].

A página chama o mesmo `navigator.credentials` do navegador, e o Android mostra a tela dele. Nada passa por ponte nossa.

### 5.2 O que muda ou pode atrapalhar

- **Sem sugestão automática no campo:** a WebView não aceita `mediation: "conditional"` [2]. A tela usa um botão em todos os aparelhos.
- **Versão do Android:** passkeys pedem Android 9 ou mais novo [3], e o app aceita a partir do 8. No 8, fica a senha.
- **O cookie precisa ir para o disco.** Hoje o app grava quando a página pede `/api/auth/session` depois de entrar. A entrada por passkey segue o mesmo caminho.
- **A `ListenActivity` e a bolinha** usam o cookie da `VoidActivity`, então passam a funcionar depois da entrada por passkey, sem mudança.
- **A bolinha pode aparecer sobre a tela de biometria**, porque a `VoidActivity` perde a frente nesse momento. O Android pode recusar toques cobertos por outra janela. Entra no roteiro de teste.
- **Uma API pode existir na WebView e derrubar a página.** Já aconteceu com `SpeechRecognition.available()`. Por isso a página só consulta o WebAuthn no app depois que o app avisar que ligou o suporte. O aviso é a palavra `passkeys` depois da versão no user agent: `VoidApp/0.4.50 passkeys`. O app só a escreve se a WebView tiver `WEB_AUTHENTICATION` e o suporte estiver ligado.
- **Lista de paridade:** `navigator.credentials` entra em `src/web/parity.ts` (PR 71), senão o teste de paridade falha.

### 5.3 A assinatura do APK

O APK do seu celular é assinado com a chave de depuração **deste PC**. Se ela se perder, ou se o app for compilado em outro computador, o certificado muda, você precisa reinstalar e parear de novo, e o `assetlinks.json` precisa do valor novo. Enquanto isso, a senha continua funcionando.

Decidido: seguir com ela e **guardar duas cópias do arquivo**, uma em `C:\dev\segredos` e outra fora do PC, nunca no Git (o `.gitignore` já recusa `*.keystore`). O arquivo é `%USERPROFILE%\.android\debug.keystore`. Quem o tiver pode assinar um app que o Android aceita como o VOID, então as cópias são segredo. Em outro computador, basta pôr a cópia no mesmo lugar antes de compilar.

**O `assetlinks.json` está preso ao certificado da chave de depuração atual** (SHA-256 `EA:60:51:57…8A:44:22`). Se a chave mudar, por perda, por outro computador ou por uma chave de publicação, as passkeys param de funcionar no app até isto ser feito:

1. Ler o certificado novo: `keytool -list -v -keystore <arquivo>`, linha SHA-256.
2. Trocar o valor em `web/public/.well-known/assetlinks.json` e em `androidCertificate` (`src/web/passkeys.ts`). Um teste falha se os dois forem diferentes.
3. Publicar o site **antes** de instalar o APK novo. O Android pode levar um tempo para reler o arquivo.
4. Desinstalar o app antigo, instalar o novo e parear de novo.

As passkeys já cadastradas não se perdem, porque pertencem ao domínio. A senha, o navegador do celular e o PC continuam funcionando durante a troca. Se os dois certificados precisarem valer por um período, o arquivo aceita uma lista; o servidor hoje aceita um só.

### 5.4 Plano B

Se a WebView do aparelho falhar, o app chama o Credential Manager em Kotlin e devolve a resposta à página pela ponte `addWebMessageListener` restrita à origem (`PageBridge.kt`, PR 71). O servidor não muda, porque a origem recebida é a mesma.

## 6. App de PC

A janela principal abre `https://void-ai-roan.vercel.app` como página de topo, então a origem é a normal da web e o domínio confere.

O que foi conferido neste PC em 24/12/2026, com uma página de teste e sem abrir nenhum diálogo:

| Teste | Resultado |
| --- | --- |
| WebView2 159.0.4402.78, com os mesmos argumentos do app | o WebAuthn existe, e `isUserVerifyingPlatformAuthenticatorAvailable()` responde `true` |
| Edge 159, na mesma máquina | a mesma resposta |
| Cadastro e entrada no Edge com autenticador virtual | funcionaram; serve para os testes automáticos |

**O que não foi testado:** o cadastro e a entrada reais, com o diálogo do Windows Hello, e nada foi testado dentro do próprio `VOID.exe`. O teste usou outro programa como hospedeiro. Isso pede você na frente do PC e fica na fase 2.

Riscos conhecidos:

- **Há um relato aberto de Windows Hello que não funciona na WebView2** (WebView2Feedback nº 5663), sem nenhuma resposta até hoje. O sintoma principal dele, a verificação responder `false`, não acontece aqui. Um usuário do Tauri relata que funciona no Windows 11 (tauri nº 7926).
- **A criação automática de passkey (`mediation: "conditional"` no cadastro) derruba a página na WebView2** (WebView2Feedback nº 5851). O VOID não vai usar esse modo em lugar nenhum.
- **O Windows 11 pode pedir permissão por app** em Configurações → Privacidade e segurança → Acesso a chaves de acesso [7]. Se for negada, a tela explica onde ligar.
- **A janela pode estar escondida na bandeja quando a sessão vence**, e a tela de login aparece sem ninguém ver. Por isso o Windows Hello só é pedido depois de um clique, nunca ao carregar a página.
- **As permissões do app** negam todo tipo desconhecido. Pela leitura do código, o WebAuthn não passa por ali; o teste real confirma.
- **O teste automático dentro do app** precisa de `http://localhost`, porque `127.0.0.1` não serve de domínio para passkeys. Hoje o app só aceita `127.0.0.1` nos testes. É a única mudança no Rust prevista, só para teste, e fica com a sessão do PC.

A reserva no Edge, que o app já abre quando a escuta falha, é outro navegador e tem outra sessão. A passkey do Windows Hello é do Windows, então deve servir aos dois.

**Plano B:** entrar com a senha no app, uma vez a cada 30 dias. Código nativo em Rust sobre a API do Windows só se você quiser depois: é bastante código para evitar uma senha por mês.

## 7. A tela de login

Uma só, a de hoje, com um botão a mais:

- **"Entrar com a digital"** no Android, **"Entrar com o Windows Hello"** no Windows e **"Entrar com passkey"** no resto.
- O campo de senha continua logo abaixo, sempre visível.
- O botão aparece em destaque onde uma passkey já foi usada. Onde nunca foi, a senha vem primeiro e o botão fica discreto.
- O diálogo do sistema só abre depois de um toque.
- Se você cancelar ou der erro, a tela mostra uma frase curta e o cursor vai para a senha. Cancelar não conta como tentativa.
- Sem suporte no aparelho, o botão não aparece.

Em um PC de terceiros, o navegador pode oferecer "usar o celular", com um QR code. Isso vem do próprio navegador, e o VOID não precisa fazer nada.

## 8. Servidor

### 8.1 Rotas

| Rota | Quem pode | O que faz |
| --- | --- | --- |
| `POST /api/auth/passkey/options` | aberta | cria o desafio de entrada; não diz se existe passkey |
| `POST /api/auth/passkey/login` | aberta | confere a asserção e cria a sessão |
| `POST /api/auth/passkeys/options` | sessão **e senha no pedido** | confere a senha e cria o desafio de cadastro |
| `POST /api/auth/passkeys` | a mesma sessão que pediu o desafio | confere e guarda a passkey |
| `GET /api/auth/passkeys` | sessão | lista |
| `DELETE /api/auth/passkeys/:id` | sessão | remove e encerra as sessões abertas por ela |
| `GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id`, `POST /api/auth/sessions/end-others` | sessão | lista e encerra sessões |
| `GET /api/auth/log` | sessão | últimos acessos |

**A senha é pedida de novo no cadastro**, mesmo com a sessão aberta. Assim, quem pegar o seu celular desbloqueado, ou uma sessão antiga, não cadastra uma passkey própria. Remover não pede senha, porque numa emergência precisa ser rápido, e a senha continua servindo para entrar.

Todas as escritas mantêm a exigência de `Origin` do próprio site.

### 8.2 Banco (Postgres e SQLite)

Migração nova. O próximo número livre hoje é `010`; confirmar na hora do merge.

| Tabela | Guarda |
| --- | --- |
| `web_auth_passkeys` | id da credencial, chave pública, contador, transportes, nome, se é sincronizada, versão da senha, criada em, usada em |
| `web_auth_challenges` | resumo do desafio, finalidade, sessão, validade |
| `web_auth_sessions` | id da sessão, método, passkey usada, aparelho, criada em, vista em, validade |
| `web_auth_log` | quando, evento, método, passkey, aparelho, resumo do endereço |

A chave pública não permite entrar. Um vazamento do banco não dá acesso.

### 8.3 Regras

- **Desafio:** 32 bytes aleatórios, vale 5 minutos e uma vez só. É apagado antes da conferência, dando certo ou não.
- **Contador:** se vier menor ou igual ao guardado, sendo este maior que zero, a entrada é recusada e registrada. É sinal de chave copiada.
- **Sessão:** o cookie continua assinado, com 30 dias, e passa a ter uma linha no banco. O servidor já faz uma consulta por pedido, então o custo é o mesmo. Os cookies atuais continuam valendo até vencer; "Encerrar as outras" também os derruba, por uma data de corte.
- **Trocar a senha desliga todas as passkeys.** Hoje a troca encerra as sessões. Se as passkeys continuassem, alguém que descobriu a senha antiga e cadastrou uma passkey seguiria entrando. Depois da troca, você cadastra de novo em cada aparelho.

### 8.4 Limite de tentativas

- Senha: igual a hoje. A senha errada no cadastro responde 403, e não 401, que a página entende como sessão encerrada.
- Passkey: contador separado por endereço, com a mesma regra. Errar um não bloqueia o outro.
- Pedir desafios: no máximo 30 por endereço a cada 10 minutos, para ninguém encher o banco.
- Senha pedida no cadastro: usa o mesmo contador da senha de entrada.

### 8.5 Registro de acessos

Eventos: entrou, falhou, bloqueado, saiu, passkey cadastrada, passkey removida, sessão encerrada. Cada linha tem data, método, um nome curto do aparelho ("App do VOID no Android", "Edge no Windows") e um resumo do endereço feito com o segredo do servidor, que não permite recuperar o IP a partir do banco.

Nunca entram a senha, a asserção, o desafio nem o cookie. Enquanto um endereço está bloqueado, só o primeiro bloqueio é gravado. As linhas somem depois de 90 dias, na limpeza diária que já existe.

## 9. Painel → Segurança

Uma aba nova:

- **Aparelhos com passkey:** nome (editável no cadastro), "só neste aparelho" ou "sincronizada na conta do Google", criada em, último uso e **Remover**.
- **Cadastrar este aparelho:** pede a senha e abre o diálogo do sistema. Se o aparelho já tem passkey, avisa em vez de duplicar.
- **Sessões abertas:** aparelho, método e último uso, com **Encerrar** e **Encerrar todas as outras**.
- **Acessos recentes:** os últimos 50.

Ao remover, o VOID deixa de aceitar a passkey na hora. Ela pode continuar aparecendo no gerenciador do Google ou do Windows. A página avisa o gerenciador quando ele aceita esse aviso, mas sem garantia.

O pareamento do Void Link é outra coisa: remover a passkey não despareia o celular. A aba leva à lista de aparelhos pareados.

## 10. Se você perder o aparelho

| Situação | O que fazer |
| --- | --- |
| **Perdi o celular** | No PC, entrar com o Windows Hello ou a senha. Painel → Segurança: remover a passkey do celular e "Encerrar todas as outras". Revogar o celular no Void Link. No Google, usar o Localizador para marcar como perdido ou apagar. |
| **Perdi o PC** | O mesmo, pelo celular. A passkey do Windows Hello não tem cópia e se perde com o PC [4]. |
| **Celular novo** | Se a passkey estava no Gerenciador de Senhas do Google, ela pode voltar com a conta, confirmando com o PIN do gerenciador ou o bloqueio de tela do aparelho antigo. Senão, entrar com a senha e cadastrar. |
| **Perdi todos** | Entrar com a senha em qualquer navegador, remover tudo, cadastrar de novo. |
| **Esqueci a senha, mas tenho a passkey** | Entrar com ela. Gerar outro hash com `npm run auth:hash`, trocar `VOID_AUTH_PASSWORD_HASH` na Vercel e publicar de novo. As passkeys são desligadas e precisam de novo cadastro. |
| **Perdi os aparelhos e a senha** | O mesmo procedimento, entrando na Vercel por outro computador. |

**A raiz de tudo é a conta da Vercel.** Quem entra nela troca a senha do VOID, e sem ela não há recuperação. Por isso não proponho código por e-mail, SMS nem códigos de reserva: seriam mais uma porta para o mesmo lugar.

Antes da fase 2, duas coisas dependem de você:

1. Guardar a senha do VOID em um lugar que não seja só o celular.
2. Guardar fora do celular os códigos de recuperação da conta que você usa para entrar na Vercel.

## 11. Riscos aceitos

- **Quem controla a sua conta Google pode ter acesso à passkey sincronizada.** Vale a verificação em duas etapas nela.
- **Quem sabe o PIN do Windows ou o bloqueio do celular entra no VOID** nesse aparelho. É assim com qualquer passkey.
- **A senha continua sendo uma porta.** As passkeys dão conforto e resistem a páginas falsas, mas não tornam a senha mais forte. Ela precisa seguir longa.

## 12. Fases

Uma branch, uma PR e uma versão por fase. Para mesclar: CI verde, preview verde, `/api/health` respondendo, a `main` igual à conferida e o merge travado pelo sha. O worktree é `C:\dev\void-passkeys`.

**Fase 1: servidor.** Biblioteca, migração, rotas, sessões no banco, limites e registro. Sem mudança visível e desligado sem `VOID_PASSKEY_HOST`. Testes nos dois bancos: desafio repetido ou vencido, origem e domínio errados, sem verificação do usuário, contador que volta, passkey removida, cadastro sem senha, troca de senha e cookie antigo.

**Fase 2: tela, Painel e PC.** Botão na tela de login, aba Segurança e `docs/auth.md`. Testes de navegador com autenticador virtual, e o botão entra na comparação entre a web e o app de PC (`web/browser/parity.mjs`, PR 68). Começa depois do merge da PR 68. **Parada:** você cadastra e entra no Edge e no app de PC, com o Windows Hello.

**Fase 3: Android.** O `assetlinks.json` e a origem do app ficam com esta missão. As mudanças na `VoidActivity` e no Gradle ficam com a sessão do Android, depois do merge da PR 71. **Parada:** você instala o APK, cadastra, entra com a digital, fecha o app e confere a bolinha.

**Fase 4: ensaio de perda.** Você simula a perda do celular seguindo a seção 10, com o aparelho na mão. O que falhar é corrigido, e o roteiro vai para `docs/auth.md`.

Se o teste do PC falhar na fase 2, ela segue com a senha no app de PC e a passkey no navegador, e eu trago o motivo antes de propor código nativo.

### Coordenação

| Sessão | Situação em 24/12/2026 |
| --- | --- |
| Android | Respondeu. Só a `VoidActivity` mostra o login, e não há outra tela planejada. Prefere fazer a parte dela depois da PR 71. |
| PC | Respondeu, a partir do código, sem testar o WebAuthn. A janela principal continua sendo a página real nas próximas fases; as outras janelas são locais e sem login. Não mexe na tela de login nem na API. Mescla antes as PRs 68 e 69, que esperam o seu OK. Se algo for preciso no Rust, prefere fazer ela. |

## 13. Decisões do dono (24/12/2026)

1. **Trocar a senha desliga todas as passkeys:** sim (seção 8.3).
2. **Lista de sessões com "Encerrar todas as outras":** sim (seção 9).
3. **Domínio:** continua `void-ai-roan.vercel.app`. Trocar exige recadastrar as passkeys (seção 4).
4. **Assinatura do APK:** continua a chave atual, com duas cópias fora do Git (seção 5.3).

## Fontes

1. SimpleWebAuthn: [servidor](https://simplewebauthn.dev/docs/packages/server), [navegador](https://simplewebauthn.dev/docs/packages/browser), [passkeys](https://simplewebauthn.dev/docs/advanced/passkeys), [mudanças](https://github.com/MasterKale/SimpleWebAuthn/blob/master/CHANGELOG.md)
2. Android: [autenticar com a WebView](https://developer.android.com/identity/sign-in/credential-manager-webview)
3. Android: [arquitetura de passkeys](https://developer.android.com/identity/passkeys/architecture) e [WebSettingsCompat](https://developer.android.com/reference/androidx/webkit/WebSettingsCompat)
4. Google: [passkeys no Chrome](https://support.google.com/chrome/answer/13168025), [aparelho perdido](https://support.google.com/accounts/answer/6160491) e [sincronização](https://blog.google/technology/safety-security/google-password-manager-passkeys-update-september-2024/)
5. Android: [pré-requisitos do Credential Manager](https://developer.android.com/identity/credential-manager/prerequisites)
6. Android: [classes de biometria](https://source.android.com/docs/security/features/biometric/measure)
7. Microsoft: [passkeys no Windows](https://learn.microsoft.com/en-us/windows/security/identity-protection/passkeys/) e [Windows Hello](https://support.microsoft.com/en-us/windows/configure-windows-hello-dae28983-8242-bb2a-d3d1-87c9d265a5f0)
8. Relatos: [WebView2Feedback nº 5663](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5663), [WebView2Feedback nº 5851](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5851) e [tauri nº 7926](https://github.com/tauri-apps/tauri/issues/7926)

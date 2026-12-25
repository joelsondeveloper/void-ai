# Login e cabeçalhos de segurança

O VOID tem um único usuário. Na hospedagem o login é obrigatório; no computador local fica desligado, a menos que `VOID_AUTH=on`.

## Configurar

1. `npm run auth:hash` pergunta a senha duas vezes sem mostrá-la (mínimo de 10 caracteres) e imprime só o hash. Esse é o valor de `VOID_AUTH_PASSWORD_HASH`.
2. `VOID_SESSION_SECRET` é um texto aleatório de pelo menos 32 caracteres. Um jeito de gerar:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

3. Localmente, ponha as duas no `.env` com `VOID_AUTH=on`. Na Vercel, nas variáveis do projeto.

A senha não fica guardada em lugar nenhum: só o hash (`scrypt`, N=2^15, sal de 16 bytes). Trocar o hash encerra todas as sessões; trocar o segredo também.

Se o login é exigido e falta uma das variáveis, ou ela está malformada, a API responde 503 (`auth_not_configured`) a tudo menos `/api/health` e o cron.

## Sessão

- Cookie `HttpOnly`, `Secure`, `SameSite=Strict`, assinado com HMAC-SHA256, válido por 30 dias. Na hospedagem o nome leva o prefixo `__Host-`.
- Cada sessão tem uma linha no banco (`web_auth_sessions`): quando entrou, como, de que aparelho e quando foi vista. Sem a linha, o cookie não vale nada.
- **Sair** apaga o cookie e a linha: uma cópia do cookie deixa de valer. As outras sessões (o celular, por exemplo) continuam.
- `GET /api/auth/sessions` lista, `DELETE /api/auth/sessions/:id` encerra uma, e `POST /api/auth/sessions/end-others` encerra todas menos a atual.
- Os cookies de antes da 0.4.34 valem até vencer e não aparecem na lista. "Encerrar as outras" também os derruba.
- Quando a sessão acaba com a página aberta, a tela de login volta sozinha.

## O que fica aberto

Todas as rotas `/api` exigem sessão, inclusive as que não existem. As exceções do login são `POST /api/auth/login`, `POST /api/auth/passkey/options` e `POST /api/auth/passkey/login`. Também ficam fora da sessão `GET /api/health`, `GET /api/cron/purge` (exige `CRON_SECRET`), a volta do Spotify e as rotas do Void Link e do reator, que têm o próprio token.

As escritas continuam exigindo o `Origin` do próprio site, login incluído. A página em si não tem dados: sem sessão ela mostra só o login.

## Força bruta

Cada tentativa é contada no banco antes de a senha ser conferida, então pedidos em paralelo não passam juntos. A partir da quinta, o endereço espera 30 s, e a espera dobra a cada nova tentativa, até 1 h. Durante a espera a resposta é 429 com `Retry-After`, mesmo para a senha certa. Um acerto zera a contagem; um dia sem tentativas também.

O endereço é guardado como um resumo (SHA-256). Na hospedagem vem dos cabeçalhos que a Vercel escreve (`x-real-ip`); um bloco IPv6 `/64` conta como um só. Com `VOID_HOSTED=1` fora da Vercel, o proxy da frente precisa sobrescrever esse cabeçalho.

O limite é por endereço. Um atacante com muitos endereços tem mais tentativas: a defesa contra isso é uma senha longa.

## Passkeys

A digital no celular e o Windows Hello no PC, com a senha como reserva. O desenho está em [research/passkeys.md](research/passkeys.md). O app do Android ainda não as oferece: o site está pronto, e falta a parte do app (fase 3).

- **Na tela de login:** o botão "Entrar com o Windows Hello" (ou "com a digital", ou "com passkey"). Ele vem em destaque onde uma passkey já foi usada, e a senha está sempre ali. O sistema só pergunta depois do clique.
- **Painel → Segurança:** cadastrar este aparelho, remover, ver e encerrar sessões, e os acessos recentes.
- **O Windows recusou na hora?** Confira o PIN do Windows Hello e Configurações → Privacidade e segurança → Acesso a chaves de acesso.

- **Ligar:** `VOID_PASSKEY_HOST` com o endereço do VOID, sem `https://` (`localhost` no computador local). Sem ela, ou com um valor inválido, fica só a senha. Não é segredo.
- **Trocar de endereço exige recadastrar tudo:** uma passkey pertence ao domínio. As prévias da Vercel têm outro endereço e usam só a senha.
- **O que chega ao servidor** é uma assinatura sobre um desafio de uso único, que vale 5 minutos. A digital, o rosto e o PIN não saem do aparelho. No banco fica a chave pública, que não permite entrar.
- **Cadastrar** exige a sessão aberta e a senha de novo. **Remover** encerra na hora as sessões abertas por aquela passkey.
- **App do Android:** `/.well-known/assetlinks.json` liga este domínio ao APK pelo certificado que o assina, e o servidor aceita só esse certificado (`androidCertificate`, em `src/web/passkeys.ts`). O botão só aparece quando o app avisa que ligou as passkeys. Assinar o APK com outra chave exige trocar os dois valores.
- **Trocar a senha desliga todas as passkeys.** Cada aparelho é cadastrado de novo.
- **Força bruta:** a passkey tem contagem própria por endereço, com a mesma espera da senha. Errar uma não bloqueia a outra. Cada endereço pede no máximo 30 desafios a cada 10 minutos.

## Registro de acessos

`GET /api/auth/log` devolve os últimos 50: entradas, recusas, o começo de um bloqueio, saídas, passkeys cadastradas ou removidas e sessões encerradas. Cada linha tem a data, o método e o aparelho em palavras fixas ("Edge no Windows"). O endereço fica como um resumo feito com `VOID_SESSION_SECRET`. A senha, o desafio, a assinatura e o cookie nunca são gravados. As linhas somem depois de 90 dias.

## Cabeçalhos

- Páginas (`web/proxy.ts`): `Content-Security-Policy` com um nonce por pedido, sem `unsafe-inline` nem `unsafe-eval` em produção (o modo de desenvolvimento os aceita para o React e os estilos), `frame-ancestors 'none'`.
- Páginas e arquivos (`web/next.config.mjs`): `Referrer-Policy: no-referrer`, `Permissions-Policy` com o microfone só para a própria origem, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`, `Strict-Transport-Security`.
- API: `default-src 'none'; frame-ancestors 'none'`. A prévia de componentes mantém a própria política isolada.

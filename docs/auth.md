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
- **Sair** apaga o cookie e anota a sessão como encerrada no banco: uma cópia do cookie deixa de valer. As outras sessões (o celular, por exemplo) continuam.
- Quando a sessão acaba com a página aberta, a tela de login volta sozinha.

## O que fica aberto

Todas as rotas `/api` exigem sessão, inclusive as que não existem, com três exceções: `POST /api/auth/login`, `GET /api/health` e `GET /api/cron/purge`, que exige `CRON_SECRET`.

As escritas continuam exigindo o `Origin` do próprio site, login incluído. A página em si não tem dados: sem sessão ela mostra só o login.

## Força bruta

Cada tentativa é contada no banco antes de a senha ser conferida, então pedidos em paralelo não passam juntos. A partir da quinta, o endereço espera 30 s, e a espera dobra a cada nova tentativa, até 1 h. Durante a espera a resposta é 429 com `Retry-After`, mesmo para a senha certa. Um acerto zera a contagem; um dia sem tentativas também.

O endereço é guardado como um resumo (SHA-256). Na hospedagem vem dos cabeçalhos que a Vercel escreve (`x-real-ip`); um bloco IPv6 `/64` conta como um só. Com `VOID_HOSTED=1` fora da Vercel, o proxy da frente precisa sobrescrever esse cabeçalho.

O limite é por endereço. Um atacante com muitos endereços tem mais tentativas: a defesa contra isso é uma senha longa.

## Cabeçalhos

- Páginas (`web/proxy.ts`): `Content-Security-Policy` com um nonce por pedido, sem `unsafe-inline` nem `unsafe-eval` em produção (o modo de desenvolvimento os aceita para o React e os estilos), `frame-ancestors 'none'`.
- Páginas e arquivos (`web/next.config.mjs`): `Referrer-Policy: no-referrer`, `Permissions-Policy` com o microfone só para a própria origem, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`, `Strict-Transport-Security`.
- API: `default-src 'none'; frame-ancestors 'none'`. A prévia de componentes mantém a própria política isolada.

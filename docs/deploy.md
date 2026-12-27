# Deploy na Vercel com Postgres da Neon

## Arquitetura

| | Produção | Preview | Local |
| --- | --- | --- | --- |
| Onde roda | Vercel (Hobby), região `gru1` | idem | `npm run start:web` |
| Banco | Neon, banco principal | branch ou banco próprio da Neon | SQLite em `.data/` |
| Modelos | pagos (Luna e DeepSeek) com cotas, free de reserva | só free | MOCK, ou LIVE com `--live` |
| ElevenLabs | ligada, se configurada | sempre desligada | conforme o `.env` |
| Login | obrigatório | obrigatório, o mesmo | desligado, salvo `VOID_AUTH=on` |

O projeto na Vercel usa a **raiz do repositório** (`vercel.json`): o Next está em `web/`, o código em `src/`, a saída em `web/.next`. A API é uma função Node (22.x, Fluid compute, até 300 s). Detalhes em [serverless.md](serverless.md), [storage.md](storage.md) e [auth.md](auth.md).

## Variáveis

Só os valores vão para a Vercel (Settings → Environment Variables). Marque as secretas como *Sensitive*.

| Variável | Production | Preview | Para quê |
| --- | --- | --- | --- |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | integração Neon | integração Neon (branch próprio) | banco |
| `OPENROUTER_API_KEY` | sim | sim | modelos |
| `TAVILY_API_KEY` | sim | sim | pesquisa |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `VOID_ELEVENLABS_TTS=1` | sim | não precisa | voz |
| `VOID_AUTH_PASSWORD_HASH`, `VOID_SESSION_SECRET` | sim | sim | login ([auth.md](auth.md)) |
| `CRON_SECRET` | sim | não precisa | limpeza diária |
| `VOID_PASSKEY_HOST` | opcional | não | endereço do VOID, sem `https://`; liga as passkeys ([auth.md](auth.md#passkeys)). Não é segredo |
| `VOID_PAID_SESSION_USD`, `VOID_PAID_WEEK_USD`, `VOID_MONTHLY_CREDIT_USD` | opcional | não | tetos dos modelos pagos (padrões: 0,60 por janela de 5 h, 2,25 por semana, 10 por mês). O que for salvo em Painel → Uso vale no lugar dos dois primeiros. `VOID_SESSION_SHARE` não é mais lida |
| `VOID_VOICE_DAILY_CHARS`, `VOID_VOICE_RESPONSE_CHARS`, `VOID_VOICE_MINUTE_REQUESTS` | opcional | não | cotas de voz |

`VERCEL_ENV` vem da própria Vercel (deixe ligada a opção de expor as variáveis de sistema). Sem ela, um deploy é tratado como preview.

Ficam no padrão e não precisam existir: `VOID_LIVE` (a hospedagem é LIVE), `VOID_AUTH` (obrigatório), `VOID_TURN_LIMIT_SECONDS` (240).

## Primeiro deploy

1. Em [vercel.com](https://vercel.com), entre com a conta do GitHub (plano Hobby) e instale o app da Vercel no repositório.
2. **Add New → Project**, importe `void-ai`. Deixe *Root Directory* na raiz e não mude os comandos: o `vercel.json` já os define.
3. Antes do primeiro build, em **Storage** (Marketplace), adicione a **Neon**, plano Free, e conecte ao projeto para *Production* e *Preview*. Escolha a região **São Paulo (`sa-east-1`)**. Se ela não aparecer, escolha uma região dos EUA e troque `regions` no `vercel.json` para a vizinha (`iad1`): a função e o banco precisam ficar perto.
4. Na conexão, ligue a criação de **branch de banco por preview** (*Deployments Configuration → Preview*). O branch é uma cópia da produção, protegida pelo mesmo login. Para um preview vazio, crie um banco Neon separado e aponte as variáveis de *Preview* para ele.
5. No seu computador, gere o hash da senha e os dois segredos. Rode cada um e cole o resultado direto na Vercel:

   ```powershell
   npm run auth:hash
   ```

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

   O segundo comando roda duas vezes: um valor para `VOID_SESSION_SECRET`, outro para `CRON_SECRET`.
6. Cadastre as variáveis da tabela e faça o deploy.

Faça o **primeiro deploy de produção antes de qualquer preview**: é ele que marca o banco principal como o de produção.

## Como um deploy acontece

- Cada push na `main` gera um deploy de produção; cada PR, um preview.
- O build roda `npm run vercel-build`: primeiro as migrações (`scripts/db-migrate.ts`, na conexão direta), depois o Next. A versão nova só recebe pedidos depois disso. Se a migração falhar, o build falha e a versão anterior continua no ar.
- Migrações são sempre aditivas, para a versão anterior continuar funcionando durante e depois do build.
- O banco guarda a qual ambiente pertence. Um preview apontado para o banco de produção **falha no build** (e o contrário também). Se isso acontecer por engano num banco novo, corrija as variáveis; se o banco certo ficou com a marca errada, apague a linha: `DELETE FROM void_environment;` no editor SQL da Neon.
- O preview não gasta crédito pago: modelos pagos e ElevenLabs são desligados pelo código. Pesquisa (Tavily) e modelos free usam as cotas gratuitas das mesmas chaves.
- Preview **sem** `OPENROUTER_API_KEY`: responde com frases fixas (`src/web/rehearsal.ts`), sem modelo e sem mandar ações ao PC. "Me conta uma história" fala uns 40 s; "abre o YouTube" vira uma ação simulada. Serve para testar a voz.
- Os previews ficam atrás da proteção de deploy da própria Vercel, além do login do VOID.

## Conferir: smoke

Contra o endereço de produção. Pede a senha e o `CRON_SECRET` sem mostrá-los:

```powershell
npm run smoke:production -- https://SEU-PROJETO.vercel.app
```

Faz login, um turno de texto, uma pesquisa com fontes, grava, lembra e esquece uma memória em sessões novas, abre o workspace, chama a voz, confere o painel Uso e o cron, e no fim apaga as sessões, memórias e pesquisas que criou. Usa os modelos pagos e alguns caracteres da ElevenLabs.

Para medir o banco "frio", deixe o site parado por mais de 5 minutos antes: o roteiro mostra o tempo da primeira resposta e o da seguinte.

## Rollback

- **Código:** em *Deployments*, abra o último deploy bom e use **Instant Rollback** (no Hobby, volta ao deploy de produção anterior). Depois reverta o commit na `main`, senão o próximo push traz o problema de volta.
- **Banco:** o rollback do código não desfaz migrações, e não precisa: são aditivas. Para perda de dados, a Neon permite restaurar um ponto recente (no plano Free, uma janela curta).
- **Variáveis:** mudar uma variável só vale a partir do próximo deploy (*Redeploy*).

## Limites do plano gratuito

| Limite | Efeito no VOID |
| --- | --- |
| 300 s por pedido | o turno para em 240 s, com resposta parcial que diz que é parcial; planos longos pausam e podem ser retomados |
| Cron uma vez por dia | pesquisas vencidas também são apagadas quando a lista é lida |
| A Neon suspende o banco parado | o primeiro pedido depois de um tempo parado demora mais |
| Cota de computação e armazenamento da Neon | estourada, o banco para até o mês virar: acompanhe no painel da Neon |
| Cotas de função e tráfego da Vercel | estouradas, o projeto é pausado; uso pessoal fica bem abaixo |
| Neon grátis: limite de branches (a integração cria um branch `preview/…` por deploy de preview) | atingido, o preview falha com "Resource provisioning failed" em cerca de 1 s; apague os branches `preview/` antigos no console da Neon |
| Hobby é para uso pessoal, não comercial | |

### Void Link: conta de uso

O Void Link (PC) não mantém conexão aberta com a Vercel: uma função com requisição em voo cobra *Provisioned Memory* (2 GB fixos no Hobby) mesmo parada, e 24 h por dia isso daria 1.440 GB-h contra os 360 GB-h incluídos. A projeção pausaria em cerca de 7,5 dias, e a pausa do Hobby não volta sozinha. Consultar o banco o tempo todo também manteria a Neon acordada (180 CU-h contra 100).

Por isso o Link escuta um canal do **Ably** (plano grátis) e só chama a Vercel quando recebe um sinal `wake` sem conteúdo, e para renovar o token a cada ~6 h. Não há busca periódica: cada consulta acorda a Neon por 5 min, e uma ação perdida expira em 30 s de qualquer jeito. Custo: ~1 invocação por ação, perto de 0% das cotas. Se o Ably cair, o Link consulta a API a cada 3 s, com recuo quando ocioso e nada com o Windows bloqueado (~36% das invocações e ~75% da Neon com 10 h/dia de uso): é reserva, não o modo normal. A conta completa e a comparação com o Pusher estão em [research/desktop-agent.md](research/desktop-agent.md).

| Variável | Onde | Para quê |
| --- | --- | --- |
| `ABLY_API_KEY` | Vercel (Sensitive; Production e Preview) e `.env` local | publicar o sinal e assinar o token temporário do Link. Permissões da chave: só `publish` e `subscribe`. Sem ela, o Link fica no modo consulta |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | Vercel (Sensitive; só Production) e `.env` local | o app da Spotify no nível Personal. Redirect URIs cadastrados: `https://<produção>/api/spotify/callback` e `http://127.0.0.1:<porta>/api/spotify/callback`. Recurso pessoal ([research/desktop-agent.md](research/desktop-agent.md#3-spotify)) |
| `VOID_SPOTIFY_TOKEN_KEY` | Vercel (Sensitive; só Production) e `.env` local | 32 bytes em base64 que cifram o refresh token no banco. Trocar a chave desconecta o Spotify (é só conectar de novo) |
| `FIREBASE_SERVICE_ACCOUNT` | Vercel (Sensitive; só Production) e `.env` local | o JSON da conta de serviço do Firebase, em base64, só com o papel "Firebase Cloud Messaging API Admin". O servidor assina com ela o pedido ao FCM que acorda o app do celular (mensagem só de dados, sem conteúdo). O FCM é grátis. Sem ela, um celular pareado não é acordado e o VOID diz isso. O `google-services.json` do app fica fora do Git |

## Política de conteúdo (CSP)

As páginas saem com uma CSP por pedido (`web/proxy.ts`): só rodam scripts e estilos com o nonce daquele pedido, e tudo o mais vem da própria origem. Duas diretivas entraram na 0.4.16, aprovadas para a Fase 2 da voz ([voice.md](voice.md)):

| Diretiva | Por quê | Impacto na segurança |
| --- | --- | --- |
| `'wasm-unsafe-eval'` no `script-src` | o VAD Silero roda no aparelho com o onnxruntime-web, que é WebAssembly; sem ela o navegador recusa compilar o módulo (`CompileError`) | libera só a compilação de WebAssembly. `eval` e `new Function` continuam bloqueados. O `.wasm` vem da própria origem (`connect-src 'self'`): um invasor que já rodasse script na página poderia também compilar WebAssembly, mas isso pouco soma ao que ele já faria com JavaScript |
| `worker-src 'self' blob:` | deixa explícito de onde vêm workers | aperta a regra: antes, sem a diretiva, os workers caíam no `'strict-dynamic'`, que aceita qualquer origem iniciada por script confiável |

O AudioWorklet da captura (`/worklets/pcm-tap.js`) segue o `script-src`. O teste `web/browser/voice-pcm.test.mjs` fixa os dois estados: WebAssembly compila e um worker de `blob:` roda. O runtime do onnxruntime-web (`web/public/models/ort/`) é copiado do `node_modules` no build (`scripts/vendor-ort.mjs`) e não fica no Git; `scripts/check-vercel-output.mjs` confere que ele e o modelo vão na saída estática.

## Se algo cair

| Sintoma | Onde olhar |
| --- | --- |
| Tela de login diz "Login sem configuração" | falta `VOID_AUTH_PASSWORD_HASH` ou `VOID_SESSION_SECRET`; cadastre e refaça o deploy |
| "Não consegui falar com o servidor" | `https://SEU-PROJETO.vercel.app/api/health`; depois *Logs* na Vercel |
| `/api/health` responde 503 | o banco: painel da Neon (suspenso, cota, indisponível) |
| Preview falha em cerca de 1 s com "Resource provisioning failed", sem log de build | limite de branches da Neon (plano grátis, um branch por deploy de preview): apague os branches `preview/` antigos no console da Neon e refaça o deploy (visto em 14/12/2026, PR 29) |
| O chat responde "O servidor não conseguiu concluir a solicitação" | procure `VOID web: o turno falhou:` nos logs da função: a linha traz a causa (desde a 0.4.7) |
| Sem reserva quando o modelo pago falha | os modelos grátis mudam sem aviso. Procure `VOID web: o turno falhou:` nos logs. `DEGRADED function` é o provedor que derrubou o modelo; `free_price_unverified` é o modelo que saiu do catálogo grátis. Desde a 0.4.10 o VOID pula esses modelos e tenta a próxima reserva; a lista fica em `src/models/modelSelection.ts` e a medição em [model-roles-eval.md](model-roles-eval.md#reservas-gratuitas-19-de-dezembro-de-2026) |
| As três reservas grátis são da NVIDIA (Super VL, Lightning e Ultra) | uma queda geral da NVIDIA no OpenRouter deixa o VOID só com o modelo pago: sem cota ou com o pago fora, a conversa para de responder, a memória não grava e as telas não abrem. Não há reserva de outro fornecedor que tenha passado na medição de 19/12/2026; refaça `npm run eval:roles` com os modelos grátis do dia e troque a lista em `src/models/modelSelection.ts` |
| Build falha em "Este banco é o de…" | preview e produção com o mesmo banco: veja *Como um deploy acontece* |
| Respostas só com modelos free | painel **Uso**: cota de sessão ou semana esgotada, ou saldo da chave no OpenRouter |
| Voz muda para a do sistema | cota diária de voz, saldo da ElevenLabs ou variáveis de voz |
| Muitas tentativas de login | espere o tempo indicado (até 1 h) |
| Senha esquecida | gere outro hash com `npm run auth:hash`, troque a variável e refaça o deploy |

Para tirar o VOID do ar na hora: *Settings → Pause Project*. O modo local continua funcionando, com os próprios dados em SQLite.

## O que não vai junto

A produção começa vazia. Conversas, memória, pesquisas e histórico de uso do computador ficam no SQLite local; não há migração de dados entre os dois.

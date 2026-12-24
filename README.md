# VOID

**One intelligence. Multiple minds.**

VOID é um assistente pessoal de um único usuário. Um orquestrador conversa por texto e voz, lembra o que importa entre sessões, pesquisa na web citando as fontes e delega a especialistas (desenvolvimento, pesquisa, interfaces). A interface web tem um modo **Focus**, com um núcleo de partículas que reage ao estado e à voz, e um **Workspace** com conversa, execuções, memória, pesquisas e uso.

Hoje ele roda **localmente**, com um banco SQLite no seu computador. O deploy em produção está em preparação.

## Rodar localmente

Requisitos: Node.js 22.14 ou superior (o CI usa o Node 22) e, para o microfone, Chrome ou Edge.

```powershell
npm.cmd ci
```

```powershell
npm.cmd run dev:web
```

Abra [http://127.0.0.1:3030](http://127.0.0.1:3030). Esse é o modo **MOCK**: respostas simuladas, sem chave, sem rede e sem custo.

Para o modo **LIVE**, copie `.env.example` para `.env`, preencha ao menos `OPENROUTER_API_KEY` e rode:

```powershell
npm.cmd run dev:web:live
```

No LIVE, a conversa, a pesquisa, a memória, o resumo de sessão, o especialista dev e a criação de interfaces usam modelos pagos econômicos dentro de cotas em dólar, com um modelo gratuito de reserva ([medições](docs/model-roles-eval.md)); `VOID_PAID=off` mantém tudo em modelos gratuitos.

Build de produção local: `npm.cmd run build:web` e depois `npm.cmd run start:web` (ou `start:web:live`). No terminal, sem navegador: `npm.cmd run chat:void` (MOCK) ou `chat:void:live`.

## Variáveis de ambiente

[`.env.example`](.env.example) lista todas, só com os nomes. As principais:

| Variável | Para quê |
| --- | --- |
| `OPENROUTER_API_KEY` | modelos do modo LIVE |
| `TAVILY_API_KEY` ou `BRAVE_API_KEY` | busca na web (sem elas, o pesquisador só lê URLs que você mandar) |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `VOID_ELEVENLABS_TTS` | voz externa; pode consumir créditos. Sem elas, vale a voz do sistema |
| `VOID_PAID`, `VOID_PAID_SESSION_USD`, `VOID_PAID_WEEK_USD` | modelos pagos e os tetos de cada janela de 5 h e da semana (o Painel → Uso muda os tetos sem deploy) |
| `VOID_WEB_DB`, `VOID_WEB_PORT` | arquivo do banco e porta |
| `DATABASE_URL` | usa Postgres no lugar do SQLite ([docs/storage.md](docs/storage.md)) |
| `CRON_SECRET`, `VOID_TURN_LIMIT_SECONDS` | hospedagem serverless ([docs/serverless.md](docs/serverless.md)) |
| `VOID_AUTH`, `VOID_AUTH_PASSWORD_HASH`, `VOID_SESSION_SECRET` | login: obrigatório na hospedagem, opcional no local ([docs/auth.md](docs/auth.md)) |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `VOID_SPOTIFY_TOKEN_KEY` | Spotify por voz, **recurso pessoal** (veja abaixo) |
| `FIREBASE_SERVICE_ACCOUNT` | acordar o Void Link do celular pelo Firebase ([docs/research/android-link.md](docs/research/android-link.md)) |

### Spotify (recurso pessoal)

Com as três variáveis do Spotify, o VOID toca, pausa, pula, muda o volume e troca de aparelho por voz. A chave "Spotify (uso pessoal)" fica em Painel de controle → Avançado. É um recurso do projeto pessoal do dono: a [Developer Policy da Spotify](https://developer.spotify.com/policy), seção III, proíbe "Do not create an agent or assistant (including any AI agent or AI assistant)" que controle o Spotify por voz. Numa versão comercial ou para outras pessoas, o padrão vira desligado ou o recurso é removido. Detalhes em [docs/research/desktop-agent.md](docs/research/desktop-agent.md#3-spotify).

## Deploy

O VOID roda na Vercel (plano Hobby) com Postgres da Neon, com login obrigatório; o modo local continua em SQLite. Cada push na `main` publica a produção, com as migrações aplicadas no build; cada PR gera um preview sem gasto pago. Passo a passo, variáveis, rollback e limites em [docs/deploy.md](docs/deploy.md).

```powershell
npm.cmd run smoke:production -- https://SEU-PROJETO.vercel.app
```

## Seus dados

Conversas, memória, pesquisas e uso ficam em **texto em claro** no SQLite em `.data/`, na raiz do projeto. O servidor local escuta só em loopback e, salvo `VOID_AUTH=on`, não tem login: não o exponha na rede. Na hospedagem os dados ficam no Postgres da Neon. Nunca comite `.env` nem o banco.

## Verificações

```powershell
npm.cmd test
```

```powershell
npm.cmd run typecheck
```

```powershell
npm.cmd run typecheck:web
```

```powershell
npm.cmd run lint
```

```powershell
npm.cmd run build:web
```

```powershell
npm.cmd run test:web:browser
```

Os testes automáticos usam o provedor MOCK. Os comandos `eval:*` e `benchmark:*` chamam modelos de verdade; com `VOID_EVAL_PAID=1`, gastam crédito.

## Documentação

[Índice em `docs/`](docs/README.md) · [CHANGELOG](CHANGELOG.md)

## Licença

[LICENSE](LICENSE)

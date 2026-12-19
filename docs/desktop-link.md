# Void Link (Windows)

O programa que roda no PC e executa as ações de desktop do VOID. Especificação e decisões em [research/desktop-agent.md](research/desktop-agent.md); conta de uso em [deploy.md](deploy.md#void-link-conta-de-uso).

## Como funciona

1. "Void, pareia o PC" → o VOID diz um código de 6 dígitos (uso único, 5 min). O servidor guarda só o hash.
2. `npm run link -- pair` no PC → endereço do VOID, nome do PC e código. O Link recebe um token de dispositivo e o guarda em `%USERPROFILE%\.void-link\device.json`. O servidor guarda só o SHA-256 do token.
3. `npm run link` → o Link pede ao VOID um token temporário do Ably (6 h, permissão só de assinar o próprio canal) e escuta. Quando nasce uma ação, o VOID publica um sinal `wake` sem conteúdo. O Link busca a ação em `/api/desktop/link/next`, valida de novo contra o catálogo, executa e devolve o resultado.
4. Sem push (sem `ABLY_API_KEY` no servidor, token recusado ou conexão caída), o Link passa para consulta a cada 3 s. O intervalo vai a 30 s com o PC ocioso há 5 min, e nada roda com o Windows bloqueado. A cada 2 min ele tenta o push de novo. O terminal mostra o modo (`push` / `consulta`), e `GET /api/desktop/devices` também.

## Comandos

| Comando | O que faz |
| --- | --- |
| `npm run link -- pair` | pareia este PC |
| `npm run link` | roda com o executor real do Windows |
| `npm run link -- --dry-run` | roda dizendo o que faria, sem tocar no sistema |
| `npm run link -- forget` | apaga o token local (revogue também: `DELETE /api/desktop/devices/:id`) |
| tecla `p` / `q` | pausa ou retoma / sai |

Por voz ou texto: "pareia o PC", "pausar Link", "retomar Link", "abre o bloco de notas", "abre o youtube", "abre github.com/…".

## Segurança (seção 5 da especificação)

- **Só catálogo, dos dois lados.** O mesmo `src/desktop/catalog.ts` valida na API, antes de enfileirar, e no Link, antes de executar. Na 0.4.x da etapa 1 o catálogo tem `web.open` (só http/https, sem credenciais nem `file:`) e `app.open` (nome do Menu Iniciar).
- **Execução sem shell.** `spawn`/`execFile` com lista de argumentos. Apps abrem por `explorer.exe shell:AppsFolder\<AppID>` a partir de `Get-StartApps`. O PowerShell só roda scripts fixos via `-EncodedCommand`.
- **Origem do pedido.** Os comandos diretos vêm da mensagem do usuário. As ferramentas do modelo (`pc_web_open`, `pc_app_open`) recusam se o alvo não aparece nas palavras do usuário neste turno, ou se entrou texto de pesquisa ou nota guardada no turno.
- **Fila de 30 s.** Uma ação não buscada nesse tempo expira e nunca roda.
- **Pausa** por voz (todas as máquinas) e no próprio Link (tecla `p`). O Link recusa rodar como administrador.
- **Limites.** 20 ações e 120 requisições por minuto por dispositivo. O pareamento tem espera crescente por endereço, e o código é descartado após 5 erros.
- **Registro** em `desktop_log`: pedido, executado, falhou, expirado, recusado, pausa e pareamento. Nunca conteúdo de área de transferência nem prints. Leitura em `GET /api/desktop/log`.

## API

| Rota | Autenticação | Para quê |
| --- | --- | --- |
| `POST /api/desktop/pairing` | sessão | gera um código |
| `GET /api/desktop/devices`, `DELETE /api/desktop/devices/:id` | sessão | lista (com modo e último contato) e revoga |
| `GET /api/desktop/log` | sessão | últimas 100 linhas do registro |
| `POST /api/desktop/link/pair` | código | troca o código pelo token do dispositivo |
| `POST /api/desktop/link/{hello,token,next,result}` | `Authorization: Bearer <token do dispositivo>` | apresentação, token do push, próxima ação, resultado |

As rotas do Link não exigem `Origin` nem cookie: são de um programa, não de uma página, e só o token as abre.

## Testes

`tests/Desktop.test.ts` cobre catálogo, comandos, regra de origem, pareamento, fila, limites, pausa, token do push, rotas, o Link com executor simulado de ponta a ponta, o fallback e a resolução de apps com uma lista falsa. A loja roda em SQLite e Postgres. Nada toca o sistema real, chama modelo pago ou alcança o Ably.

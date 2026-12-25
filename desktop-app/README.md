# VOID no PC

App do Windows em Tauri: a página de produção numa janela, um ícone na bandeja e a escuta que continua com a janela fechada. Decisões e medições: [docs/research/desktop-app.md](../docs/research/desktop-app.md).

| Arquivo | O que faz |
|---|---|
| `src-tauri/src/main.rs` | Janela, bandeja, modo bandeja, troca para o Edge |
| `src-tauri/src/rules.rs` | O que pode carregar, o que a página pode usar e o estado da voz. Com testes |
| `src-tauri/src/bridge.js` | `window.voidDesktop`, a ponte com `web/app/desktop-shell.ts` |
| `src-tauri/capabilities/void-page.json` | O único comando que a página do VOID pode chamar: `report` |
| `src-tauri/src/link.rs` | O processo do Void Link: início, reinício, token e importação do pareamento do terminal |
| `src-tauri/src/link_rules.rs` | O estado do Link, o ponto no ícone e as esperas. Com testes |
| `src-tauri/src/windows.rs` | Gerenciador de Credenciais e Job Object |
| `ui/` e `capabilities/status-window.json` | A janela **Ver status**, página local do app, e os três comandos dela |
| `src-tauri/src/mini.rs` e `mini_core.rs` | O mini-VOID: a janela nativa, e o desenho com as regras de lugar. O desenho tem testes |
| `src-tauri/src/update.rs` | A atualização: procurar, esperar o silêncio, instalar |
| `installer.mjs` | Instalar, iniciar com o Windows, atualizar e remover, com uma chave descartável. Roda no CI |
| `manifest.mjs` | O `latest.json`, com a assinatura conferida antes de publicar |
| `mini.mjs` | O mini-VOID no app real, com mouse de verdade e medição de CPU e memória. Roda no CI |
| `tray-audio.mjs` | A voz e os sons na bandeja, numa conversa simulada no app real. Roda no CI |
| `smoke.mjs` | O app empacotado contra um VOID de mentira. Roda no CI |

**Fechar a janela.** Com a escuta ligada, o VOID vai para a bandeja e continua ouvindo, sem partículas. Com a escuta desligada, a janela é destruída e devolve a memória.

**Mini-VOID.** Aparece ao abrir o app, a menos que **Mostrar bolinha flutuante** (Configurações → Aparência) esteja desligada. O clique no ícone da bandeja, ou `VOID.exe --mini`, mostra e esconde. É uma janela do Windows desenhada pelo app, com a mesma forma de `web/app/particle-core.ts`. A página manda o estado e o volume por `report`.

**Voz que falha.** Se o reconhecimento desta WebView quebrar, o app abre o VOID numa janela do Edge e avisa. "Tentar a voz no app de novo", na bandeja, volta para o app.

**Void Link.** O app leva `link\node.exe` (oficial, com a assinatura conferida no CI) e `link\link.mjs`, gerado por `npm run build:link` a partir de `desktop/`. Sem a pasta `link` ao lado do `VOID.exe`, a janela funciona e o ícone fica vermelho.

**Instalado.** O instalador põe o app em `%LOCALAPPDATA%\VOID`, só para este usuário e sem administrador. Só o app instalado inicia com o Windows (`VOID.exe --tray`, sem janela; desliga no menu da bandeja) e se atualiza. Uma cópia extraída de um artefato não faz nenhum dos dois.

**Atualização.** Olha `latest.json` na Release `desktop-latest` ao abrir e a cada 6 horas. Instala sozinho depois de 30 segundos com as janelas fechadas e o VOID dormindo ou desligado, termina a ação do Link que estiver rodando e volta na bandeja. **Atualizar agora**, no menu, não espera. Uma versão que não instalou só é tentada de novo por esse menu.

## Publicar

Criar a Release `vX.Y.Z` basta. Se o app mudou desde a última, **App de PC na Release** (`desktop-release.yml`) gera, assina e anexa o instalador e atualiza o `latest.json`.

A chave é feita uma vez, por `update-key.ps1`: a privada vai para o segredo `VOID_UPDATE_KEY` do GitHub, e a pública entra em `tauri.conf.json`. Sem ela, nada é publicado e o app não procura atualizações. **Perder a chave** obriga a reinstalar à mão.

## Build

Sai do GitHub Actions (workflow **App de PC**, artefato `void-desktop`: a pasta com `VOID.exe` e `link`), porque o build de release do Rust pede mais memória do que o PC tem livre. Para compilar em outro lugar: `npm ci` e `npm run build`, que também gera o instalador.

## Testar com um servidor local

`VOID_DESKTOP_URL=http://127.0.0.1:<porta>/` troca a produção por um servidor deste PC. Qualquer outro endereço é ignorado. `VOID_LINK_DRY_RUN=1` faz o Link só dizer o que faria, e `VOID_LINK_HOME` aponta para outra pasta de pareamento.
